import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

from change_scope import ALWAYS_JOBS, SCOPES, changed_paths, plan, required_scopes, verify_gate

BOTH = {'chd', 'packaged'}
ALL = set(SCOPES)


class ChangeScopeTests(unittest.TestCase):
    def test_unrelated_pull_request_paths_run_no_scoped_work(self):
        unrelated = ['README.md', 'docs/features/disc-compression.md', 'web/packages/romd-admin-app/src/App.tsx',
                     'src/Romd.Infrastructure/Import/PathValidator.cs',
                     'tests/Romd.Application.Tests/Libraries/LibraryTests.cs', 'web/pnpm-lock.yaml']
        self.assertEqual(set(), required_scopes('pull_request', unrelated))
        for event in ('push', 'workflow_call', 'workflow_dispatch', 'schedule', ''):
            self.assertEqual(ALL, required_scopes(event, unrelated))
        self.assertEqual(ALL, required_scopes('pull_request', []))

    def test_frontend_changes_select_only_required_jobs(self):
        paths = ['web/packages/romd-consumer-app/src/features/Sound.tsx',
                 'web/packages/romd-player-app/src/sound.test.ts',
                 'web/packages/romd-player-protocol/src/index.ts', 'docs/architecture/browser-player.md']
        selection = plan('pull_request', paths)
        self.assertEqual(set(ALWAYS_JOBS), {job for job, selected in selection['jobs'].items() if selected})
        self.assertEqual([], selection['drills'])
        self.assertEqual(['romd-consumer-app', 'romd-player-app', 'romd-player-protocol'], selection['webPackages'])
        for path in ('web/packages/romd-admin-app/src/routes.tsx', 'web/pnpm-lock.yaml',
                     'web/packages/romd-consumer-app/package.json', 'src/Romd.Consumer.Host/Program.cs',
                     'web/schemas/consumer-v1.json', 'web/new-area/file.ts', 'web/../bad', 'unknown'):
            self.assertTrue(plan('pull_request', paths + [path])['jobs']['backend'], path)
        for event, changed in (('pull_request', []), ('push', paths), ('workflow_call', paths)):
            selection = plan(event, changed)
            self.assertTrue(all(selection['jobs'].values()))
            self.assertIsNone(selection['webPackages'])
            self.assertEqual(['packaged', 'chd'], selection['drills'])

    def test_build_inputs_keep_their_publication_and_contract_coverage(self):
        source = 'web/packages/romd-consumer-app/src/App.tsx'
        ui = plan('pull_request', [source])
        self.assertFalse(ui['contracts'] or ui['publication'])
        badge = 'web/packages/romd-consumer-app/src/components/ChdBadge.tsx'
        self.assertEqual(ui, plan('pull_request', [badge]))
        self.assertEqual(['chd'], plan('pull_request', [badge, 'src/Romd.Media/DiscReader.cs'])['drills'])
        for path in ('web/packages/romd-consumer-app/index.html', 'web/packages/romd-admin-app/public/icon.svg',
                     'web/packages/romd-player-app/vite.config.ts', 'web/packages/romd-player-app/src/main.ts',
                     'web/packages/romd-consumer-app/src/main.tsx'):
            publish = plan('pull_request', [source, path])
            self.assertTrue(publish['publication'] and publish['jobs']['production-compose'])
            self.assertIsNone(publish['webPackages'])
            self.assertFalse(publish['contracts'] or publish['jobs']['backend'])
        for path in ('web/schemas/consumer-v1.json', 'web/packages/romd-consumer-api-client/src/generated/api.ts',
                     'web/package.json', 'src/Romd.Consumer.Host/Program.cs', 'Dockerfile'):
            broad = plan('pull_request', [source, path])
            self.assertTrue(broad['contracts'] and broad['publication'] and broad['jobs']['backend'], path)

    def test_dolphin_publication_checks_cover_runtime_inputs_but_keep_ui_only_prs_lightweight(self):
        source = 'web/packages/romd-player-app/src/'
        self.assertFalse(plan('pull_request', [source + 'sound.ts'])['publication'])
        for name in ('dolphin.ts', 'dolphinRuntime.ts', 'bridge.ts', 'config.ts'):
            self.assertTrue(plan('pull_request', [source + name])['publication'], name)
        for path in ('web/tools/emulatorjs/pin.json', 'web/tools/emulatorjs/acquire.mjs',
                     'web/packages/romd-player-app/dolphinPackage.ts', 'deploy/player/write-defaults.mjs'):
            selected = plan('pull_request', [path])
            self.assertTrue(selected['publication'], path)
            self.assertIn('packaged', selected['drills'], path)
        for event in ('push', 'workflow_call'):
            self.assertTrue(plan(event, [source + 'sound.ts'])['publication'])

    def test_gate_rejects_web_test_coverage_inconsistent_with_the_plan(self):
        frontend = plan('pull_request', ['web/packages/romd-consumer-app/src/App.tsx'])
        publication = plan('pull_request', ['web/packages/romd-consumer-app/index.html'])
        broad = plan('pull_request', ['src/Romd.Consumer.Host/Program.cs'])
        cases = ((frontend, None), (frontend, []), (frontend, ['romd-missing']),
                 (publication, frontend['webPackages']), (broad, frontend['webPackages']))
        for selection, packages in cases:
            with self.subTest(selection=selection, packages=packages):
                needs = {job: {'result': 'success' if selected else 'skipped'}
                         for job, selected in selection['jobs'].items()}
                needs['source-checks']['outputs'] = {'plan': json.dumps(selection | {'webPackages': packages})}
                with self.assertRaisesRegex(ValueError, 'Invalid CI web package|Full CI web test coverage'):
                    verify_gate(needs, 'pull_request')

    def test_required_gate_checks_every_planned_result(self):
        selection = plan('pull_request', ['web/packages/romd-consumer-app/src/App.tsx'])
        needs = {job: {'result': 'success' if selected else 'skipped'}
                 for job, selected in selection['jobs'].items()}
        needs['source-checks']['outputs'] = {'plan': json.dumps(selection)}
        verify_gate(needs, 'pull_request')
        for job, result in (('web', 'skipped'), ('web', 'failure'), ('backend', 'cancelled'),
                            ('source-checks', 'failure'), ('backend', 'success')):
            with self.assertRaises(ValueError):
                verify_gate(needs | {job: needs[job] | {'result': result}}, 'pull_request')
        for bad in ({}, {'jobs': {}, 'drills': []}, selection | {'drills': ['chd']}):
            with self.assertRaises((ValueError, KeyError)):
                verify_gate(needs | {'source-checks': {'outputs': {'plan': json.dumps(bad)}}}, 'pull_request')
        with self.assertRaises(ValueError):
            verify_gate(needs, 'push')
        with self.assertRaises(ValueError):
            verify_gate(needs | {'unplanned': {'result': 'success'}}, 'pull_request')

    def test_gate_rejects_inconsistent_contract_and_job_selection(self):
        broad = plan('pull_request', ['src/Romd.Consumer.Host/Program.cs'])
        frontend = plan('pull_request', ['web/packages/romd-consumer-app/src/App.tsx'])
        for selection in (broad | {'contracts': False}, frontend | {'contracts': True},
                          frontend | {'jobs': frontend['jobs'] | {'native': True}}):
            with self.subTest(selection=selection):
                needs = {job: {'result': 'success' if selected else 'skipped'}
                         for job, selected in selection['jobs'].items()}
                needs['source-checks']['outputs'] = {'plan': json.dumps(selection)}
                with self.assertRaisesRegex(ValueError, 'Invalid CI job selection'):
                    verify_gate(needs, 'pull_request')

    def test_source_advisory_changes_skip_only_the_pr_rehearsal(self):
        paths = ['scripts/security/' + name for name in (
            'advisory_exceptions.py', 'source-advisory-exceptions.json', 'source_advisories.py',
            'test_advisory_exceptions.py', 'test_javascript_advisories.py', 'test_source_advisories.py',
        )]
        self.assertEqual(set(), required_scopes('pull_request', paths))
        for event in ('push', 'workflow_call'):
            self.assertEqual(ALL, required_scopes(event, paths))
        for shared in ('policy.py', 'metadata.py', 'tools.json', 'go_vex.py', 'new_scanner.py'):
            with self.subTest(shared=shared):
                self.assertEqual({'packaged'}, required_scopes('pull_request', paths + ['scripts/security/' + shared]))

    def test_related_pull_request_paths_select_their_scope(self):
        cases = {'deploy/README.md': {'packaged'}, 'scripts/deployment/validate.py': {'packaged'},
                 'scripts/release/qualify.py': {'packaged'}, 'scripts/backup/backup.sh': {'packaged'},
                 'src/Romd.Persistence/Migrations/20261203000000_Schema.cs': {'packaged'},
                 'scripts/security/policy.py': {'packaged'},
                 'scripts/containers/runtime.py': {'packaged', 'native'},
                 'native/libchdr/upstream': {'chd', 'native'}, 'scripts/e2e/chd.py': {'chd'},
                 'src/Romd.Media/Cd/CdReader.cs': {'chd'}, 'tests/Romd.Media.Tests/Test.cs': {'chd'},
                 'src/Romd.Infrastructure/Storage/ChdEncoder.cs': {'chd'},
                 'tools/Moonlark.Native.Engineering/Program.cs': {'chd', 'native'},
                 'benchmarks/Moonlark.Libchdr.Benchmarks/Program.cs': {'chd', 'native'},
                 'build/Moonlark.Native.props': {'chd', 'native'}, 'scripts/native/build.sh': {'native'},
                 '.gitmodules': {'native'}, '.editorconfig': {'native'}, 'global.json': {'native'},
                 'Directory.Packages.props': {'native'},
                 'clients/romd_console/lib/main.dart': {'console'}, 'clients/romd_console/pubspec.lock': {'console'},
                 'brand/ottercade/mark.svg': {'console'}, 'reference-data/catalog/systems.json': {'console'},
                 'scripts/presentation/validate.mjs': {'console'},
                 'tools/Romd.ReferenceData.Tool/Program.cs': {'console'},
                 'Dockerfile': ALL, '.dockerignore': ALL, 'compose.yaml': ALL,
                 '.github/workflows/ci.yml': ALL, 'scripts/ci/change_scope.py': ALL,
                 'scripts/validation/checks.json': ALL,
                 'brand/../src/File.cs': ALL, '/docs/file.md': ALL}
        for path, expected in cases.items():
            with self.subTest(path=path):
                self.assertEqual(expected, required_scopes('pull_request', ['README.md', path]))
        self.assertEqual(BOTH | {'native'}, required_scopes('pull_request', ['deploy/README.md', 'native/libchdr/upstream']))

    def test_ingress_template_changes_run_the_chd_ticket_download_drill(self):
        for directory in ('ingress', 'examples/https', 'examples/cloudflare'):
            path = f'deploy/{directory}/templates/default.conf.template'
            with self.subTest(path=path):
                self.assertEqual(BOTH, required_scopes('pull_request', [path]))

    def test_every_input_of_the_shared_native_build_selects_the_native_job(self):
        workflow = (Path(__file__).resolve().parents[2] / '.github/workflows/ci.yml').read_text()
        inputs = re.search(r'git ls-files -s -- ([^)]+)\)', workflow)[1].split()
        self.assertIn('native', inputs)
        tracked = subprocess.check_output(['git', 'ls-files', '--', *inputs], text=True,
                                          cwd=Path(__file__).resolve().parents[2]).split('\n')
        for path in filter(None, tracked):
            with self.subTest(path=path):
                self.assertIn('native', required_scopes('pull_request', [path]))

    def test_lookalike_paths_do_not_select_the_console_or_native_jobs(self):
        for path in ('clients/romd_console_notes.md', 'docs/clients/romd_console/architecture.md',
                     'src/Romd.Native/File.cs', 'docs/native/notes.md', 'web/global.json', 'docs/brand/usage.md'):
            with self.subTest(path=path):
                self.assertEqual(set(), required_scopes('pull_request', [path]))

    def test_rename_out_of_a_scoped_path_and_bad_history_cannot_hide_relevant_changes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            def git(*args):
                return subprocess.check_output(['git', '-C', str(root), '-c', 'user.name=Test',
                    '-c', 'user.email=test@example.test', *args], text=True).strip()
            git('init', '-q')
            (root / 'native').mkdir()
            (root / 'native/old.c').write_text('same bytes')
            git('add', '.'); git('commit', '-qm', 'before')
            base = git('rev-parse', 'HEAD')
            (root / 'docs').mkdir()
            os.rename(root / 'native/old.c', root / 'docs/moved.md')
            git('add', '-A'); git('commit', '-qm', 'after')
            paths = changed_paths(root, base)
            self.assertEqual({'native/old.c', 'docs/moved.md'}, set(paths))
            self.assertEqual({'chd', 'native'}, required_scopes('pull_request', paths))
            for invalid in ('', 'HEAD', '--all', '0' * 40):
                with self.subTest(base=invalid), self.assertRaises((ValueError, subprocess.CalledProcessError)):
                    changed_paths(root, invalid)
