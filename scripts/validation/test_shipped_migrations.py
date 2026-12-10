import contextlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

import shipped_migrations as gate

GLOBAL_JSON = '{"sdk": {"version": "10.0.404", "rollForward": "disable"}}\n'


def render(migrations, product_version='10.0.13'):
    """A script in the shape `dotnet ef migrations script` writes, for (id, sql) pairs."""
    parts = ['﻿DO $EF$\nBEGIN\n    CREATE SCHEMA romd;\nEND $EF$;\n',
             'CREATE TABLE IF NOT EXISTS romd."__EFMigrationsHistory" (\n'
             f'    "ProductVersion" character varying(32) NOT NULL\n);\n']
    for migration, sql in migrations:
        parts.append(f'\nSTART TRANSACTION;\n{sql}\n\n'
                     'INSERT INTO romd."__EFMigrationsHistory" ("MigrationId", "ProductVersion")\n'
                     f"VALUES ('{migration}', '{product_version}');\n\nCOMMIT;\n")
    return ''.join(parts)


class FakeCli:
    """Reads a tree's migrations.json instead of building it; records each preparation."""

    def __init__(self):
        self.prepared = []

    def prepare(self, tree, release_source):
        self.prepared.append((Path(tree), release_source))

    @staticmethod
    def load(tree):
        return json.loads((Path(tree) / 'migrations.json').read_text())

    def migrations(self, tree):
        return [migration for migration, _ in self.load(tree)]

    def script(self, tree, target):
        # A different EF patch version in the working tree must not count as a finding.
        version = '10.0.13' if self.prepared[-1][1] else '10.0.14'
        return render([(m, sql) for m, sql in self.load(tree) if m <= target], version)


SHIPPED = [('20260101000000_First', 'CREATE TABLE romd."First" ();'),
           ('20260201000000_Second', 'CREATE FUNCTION romd.second() RETURNS int\nLANGUAGE sql AS $$ SELECT 2 $$;')]


class ShippedMigrationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        subprocess.run(['git', 'init', '--quiet', str(self.root)], check=True)
        (self.root / 'global.json').write_text(GLOBAL_JSON)
        self.cli = FakeCli()

    def git(self, *arguments):
        subprocess.run(['git', '-C', str(self.root), '-c', 'user.name=Test', '-c', 'user.email=test@example.test',
                        *arguments], check=True)

    def write(self, migrations):
        (self.root / 'migrations.json').write_text(json.dumps(migrations))

    def pin(self, tag, revision=None):
        if revision is None:
            revision = subprocess.check_output(['git', '-C', str(self.root), 'rev-parse', 'HEAD'], text=True).strip()
        path = self.root / 'scripts/release/upgrade-baseline.json'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(dict(releaseTag=tag, sourceCommit=revision)))

    def release(self, migrations=SHIPPED, tag='v1.0.0', pin=True):
        self.write(migrations)
        self.git('add', '.')
        self.git('commit', '-qm', tag)
        self.git('tag', tag)
        if pin:
            self.pin(tag)

    def run_gate(self, *arguments):
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = gate.main(self.root, list(arguments), self.cli)
        return code, stdout.getvalue() + stderr.getvalue()

    def test_segments_ignore_the_ef_preamble_product_version_and_line_endings(self):
        release = gate.segments(render(SHIPPED, '10.0.13'))
        current = gate.segments(render(SHIPPED, '11.0.0').replace(')\nVALUES (', ') VALUES (').replace('\n', '\r\n'))
        self.assertEqual(release, current)
        self.assertEqual([migration for migration, _ in SHIPPED], list(release))
        self.assertNotIn('__EFMigrationsHistory', ''.join(release.values()))
        self.assertIn('CREATE TABLE romd."First"', release['20260101000000_First'])

    def test_appended_migrations_after_an_unchanged_release_pass(self):
        self.release()
        self.write([*SHIPPED, ('20260301000000_Third', 'ALTER TABLE romd."First" ADD "Value" int;')])
        code, message = self.run_gate()
        self.assertEqual(0, code, message)
        self.assertIn('2 migration(s) from release v1.0.0 generate identical SQL; 1 later migration(s)', message)
        self.assertEqual([True, False], [release_source for _, release_source in self.cli.prepared])
        self.assertEqual(self.root, self.cli.prepared[1][0])
        self.assertNotEqual(self.root, self.cli.prepared[0][0])

    def test_changed_shipped_sql_fails_with_a_diff(self):
        self.release()
        self.write([SHIPPED[0], (SHIPPED[1][0], SHIPPED[1][1].replace('SELECT 2', 'SELECT 3'))])
        code, message = self.run_gate()
        self.assertEqual(1, code)
        self.assertIn('20260201000000_Second: generates different SQL than v1.0.0.', message)
        self.assertIn('-LANGUAGE sql AS $$ SELECT 2 $$;', message)
        self.assertIn('+LANGUAGE sql AS $$ SELECT 3 $$;', message)
        self.assertIn('Remediation: shipped migrations are immutable.', message)

    def test_whitespace_inside_shipped_sql_is_a_change(self):
        self.release()
        self.write([SHIPPED[0], (SHIPPED[1][0], SHIPPED[1][1].replace('\n', '\n\n'))])
        code, message = self.run_gate()
        self.assertEqual(1, code)
        self.assertIn('20260201000000_Second: generates different SQL', message)

    def test_deleted_or_renamed_shipped_migration_fails(self):
        self.release()
        self.write([SHIPPED[0], ('20260201000000_Renamed', SHIPPED[1][1])])
        code, message = self.run_gate()
        self.assertEqual(1, code)
        self.assertIn('20260201000000_Second: shipped in v1.0.0 but deleted or renamed.', message)
        self.assertIn('20260201000000_Renamed: sorts before 20260201000000_Second', message)

    def test_migration_inserted_before_the_last_shipped_one_fails(self):
        self.release()
        self.write([SHIPPED[0], ('20260115000000_Inserted', 'SELECT 1;'), SHIPPED[1]])
        code, message = self.run_gate()
        self.assertEqual(1, code)
        self.assertIn('20260115000000_Inserted: sorts before 20260201000000_Second, the last migration v1.0.0 '
                      'shipped, so an upgraded database would run it out of order.', message)

    def test_newer_tags_do_not_change_the_pinned_baseline(self):
        self.release(SHIPPED, tag='v1.0.0')
        draft = ('20260301000000_Draft', 'SELECT 3;')
        self.release([*SHIPPED, draft], tag='v1.1.0', pin=False)
        self.git('tag', 'v1.2.0-rc.1')
        self.write(SHIPPED)
        code, message = self.run_gate()
        self.assertEqual(0, code, message)
        self.assertIn('2 migration(s) from release v1.0.0', message)

    def test_tag_at_a_different_commit_is_refused_before_building(self):
        self.release()
        self.pin('v1.0.0', 'a' * 40)
        code, message = self.run_gate()
        self.assertEqual(2, code, message)
        self.assertIn('expected pinned commit', message)
        self.assertEqual([], self.cli.prepared)

    def test_explicit_tag_audits_a_release_outside_the_support_pin(self):
        self.release()
        self.release(SHIPPED, tag='v1.1.0-rc.1', pin=False)
        self.write([SHIPPED[0]])
        code, message = self.run_gate('--tag', 'v1.1.0-rc.1')
        self.assertEqual(1, code)
        self.assertIn('20260201000000_Second: shipped in v1.1.0-rc.1 but deleted or renamed.', message)

    def test_unrecognized_history_rows_fail_in_both_trees(self):
        self.release()
        script = self.cli.script

        def unexpected_sql(tree, target):
            sql = script(tree, target)
            return sql.replace('"MigrationId",', 'migration_id,') if self.cli.prepared[-1][1] == release else sql

        self.cli.script = unexpected_sql
        for release in (True, False):
            with self.subTest(release=release):
                code, message = self.run_gate()
                self.assertEqual(2, code, message)
                source = 'release' if release else 'current'
                self.assertIn(f'Could not account for every {source} migration', message)

    def test_duplicate_history_rows_fail(self):
        with self.assertRaisesRegex(ValueError, 'duplicate history rows'):
            gate.segments(render([SHIPPED[0], SHIPPED[0]]))

    def test_release_built_with_a_different_sdk_pin_uses_the_current_pin(self):
        (self.root / 'global.json').write_text('{"sdk": {"version": "10.0.100"}}\n')
        self.release()
        (self.root / 'global.json').write_text(GLOBAL_JSON)
        self.write(SHIPPED)
        built = []
        prepare = self.cli.prepare
        self.cli.prepare = lambda tree, release_source: (
            built.append((Path(tree) / 'global.json').read_text()), prepare(tree, release_source))
        code, message = self.run_gate()
        self.assertEqual(0, code, message)
        self.assertEqual(GLOBAL_JSON, built[0])
        self.assertIn('building v1.0.0 with the current global.json SDK pin', message)

    def test_release_that_shipped_no_migrations_has_nothing_to_compare(self):
        self.release([])
        self.write(SHIPPED)
        code, message = self.run_gate()
        self.assertEqual(0, code, message)
        self.assertIn('release v1.0.0 shipped no migrations', message)

    def test_checkout_without_the_pinned_release_tag_is_refused(self):
        self.release()
        self.pin('v1.1.0')
        code, message = self.run_gate()
        self.assertEqual(2, code)
        self.assertIn('release tag v1.1.0 does not exist', message)

    def test_unknown_explicit_tag_is_refused(self):
        self.release()
        code, message = self.run_gate('--tag', 'v9.9.9')
        self.assertEqual(2, code)
        self.assertIn('release tag v9.9.9 does not exist', message)


class SdkHostTests(unittest.TestCase):
    def test_host_owning_the_pinned_sdk_is_selected(self):
        with tempfile.TemporaryDirectory() as temporary:
            root, home = Path(temporary) / 'repo', Path(temporary) / 'dotnet-root'
            root.mkdir()
            (home / 'sdk').mkdir(parents=True)
            (home / 'dotnet').write_text('')
            (root / 'global.json').write_text(GLOBAL_JSON)
            listed = subprocess.CompletedProcess([], 0, f'9.0.100 [/elsewhere/sdk]\n10.0.404 [{home / "sdk"}]\n', '')
            with mock.patch.object(gate.subprocess, 'run', return_value=listed):
                host, environment = gate.sdk_host(root)
        self.assertEqual(str(home / 'dotnet'), host)
        self.assertEqual(str(home), environment['DOTNET_ROOT'])

    def test_missing_pinned_sdk_is_refused(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'global.json').write_text(GLOBAL_JSON)
            listed = subprocess.CompletedProcess([], 0, '9.0.100 [/elsewhere/sdk]\n', '')
            with mock.patch.object(gate.subprocess, 'run', return_value=listed):
                with self.assertRaisesRegex(ValueError, 'SDK 10.0.404 pinned by global.json is not installed'):
                    gate.sdk_host(root)


class EfCliPrepareTests(unittest.TestCase):
    def builds(self, release_source):
        with mock.patch.object(gate, 'sdk_host', return_value=('dotnet', {})):
            cli = gate.EfCli(Path('.'))
        with mock.patch.object(cli, 'run') as run:
            cli.prepare(Path('tree'), release_source)
        return [call.args[1:] for call in run.call_args_list if call.args[1] == 'build']

    def test_release_source_restores_without_locked_mode(self):
        # The current SDK's implicit packages can be newer than the ones a release locked.
        (build,) = self.builds(release_source=True)
        self.assertIn('-p:RestoreLockedMode=false', build)

    def test_working_tree_keeps_the_configured_restore_mode(self):
        (build,) = self.builds(release_source=False)
        self.assertFalse([argument for argument in build if 'RestoreLockedMode' in argument])


if __name__ == '__main__':
    unittest.main()
