import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

from change_scope import SCOPES, changed_paths, required_scopes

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
