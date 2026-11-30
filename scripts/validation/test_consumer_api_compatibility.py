import contextlib
import copy
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import consumer_api_compatibility as gate

# Stands in for oasdiff: reports one breaking change when the committed document lost /stable.
FAKE_OASDIFF = '''
import json, sys
published, committed = (json.load(open(name)) for name in sys.argv[2:4])
assert set(published['paths']) == {'/stable'}, 'published document must be scoped to stable operations'
lost = '/stable' not in committed['paths']
print(json.dumps([{'operation': 'GET', 'path': '/stable', 'text': 'API path removed', 'id': 'fake'}] if lost else []))
'''


class ConsumerApiCompatibilityTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        subprocess.run(['git', 'init', '--quiet', str(self.root)], check=True)
        self.schema = self.root / gate.SCHEMA_PATH
        self.schema.parent.mkdir(parents=True)

    def git(self, *arguments):
        subprocess.run(['git', '-C', str(self.root), '-c', 'user.name=Test', '-c', 'user.email=test@example.test',
                        *arguments], check=True)

    def release(self, document, tag='v1.0.0'):
        self.schema.write_text(json.dumps(document))
        self.git('add', '.')
        self.git('commit', '--allow-empty', '-qm', tag)
        self.git('tag', tag)

    def run_gate(self, oasdiff=FAKE_OASDIFF):
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = gate.main(self.root, [sys.executable, '-c', oasdiff], [])
        return code, stdout.getvalue() + stderr.getvalue()

    def commit(self, edit):
        document = gate.smoke_document()
        edit(document)
        self.schema.write_text(json.dumps(document))

    def test_checkout_without_a_release_tag_is_refused(self):
        self.schema.write_text(json.dumps(gate.smoke_document()))
        self.git('add', '.')
        self.git('commit', '-qm', 'untagged')
        code, message = self.run_gate()
        self.assertEqual(2, code)
        self.assertIn('no release tag is reachable', message)

    def test_release_without_stable_operations_has_nothing_to_compare(self):
        document = gate.smoke_document()
        del document['paths']['/stable']
        self.release(document)
        code, message = self.run_gate('raise SystemExit(99)')  # oasdiff would exit 99 if it ran.
        self.assertEqual(0, code)
        self.assertIn('v1.0.0 published no stable operations', message)

    def test_compatible_snapshot_passes_against_the_most_recent_release(self):
        self.release(gate.smoke_document(), 'v1.0.0')
        self.release(gate.smoke_document(), 'v1.1.0')
        self.commit(lambda document: document['paths'].pop('/experimental'))
        code, message = self.run_gate()
        self.assertEqual(0, code)
        self.assertIn('1 stable operation(s) from release v1.1.0', message)

    def test_breaking_change_fails_with_the_report_and_remediation(self):
        self.release(gate.smoke_document())
        self.commit(lambda document: document['paths'].pop('/stable'))
        code, message = self.run_gate()
        self.assertEqual(1, code)
        self.assertIn('GET /stable: API path removed [fake]', message)
        self.assertIn('Remediation:', message)

    def test_returning_a_stable_operation_to_experimental_fails_unless_it_was_deprecated(self):
        def demote(document):
            document['paths']['/stable']['get'][gate.TIER] = 'experimental'

        self.release(gate.smoke_document())
        self.commit(demote)
        code, message = self.run_gate()
        self.assertEqual(1, code)
        self.assertIn('GET /stable returned to experimental', message)

        deprecated = gate.smoke_document()
        deprecated['paths']['/stable']['get']['deprecated'] = True
        self.release(deprecated, 'v1.1.0')
        self.commit(demote)
        self.assertEqual(0, self.run_gate()[0])

    def test_failing_oasdiff_is_an_error_and_never_a_finding(self):
        self.release(gate.smoke_document())
        for script in ('raise SystemExit(1)', 'print("not json")'):
            with self.subTest(script=script):
                code, message = self.run_gate(script)
                self.assertEqual(2, code)
                self.assertIn('oasdiff failed', message)

    def test_missing_oasdiff_is_refused_with_the_install_route(self):
        stderr = io.StringIO()
        with mock.patch.object(gate.shutil, 'which', return_value=None), contextlib.redirect_stderr(stderr):
            code = gate.main(self.root, None, [])
        self.assertEqual(2, code)
        self.assertIn('mise install', stderr.getvalue())

    def test_scope_keeps_only_stable_operations_and_shared_path_members(self):
        document = gate.smoke_document()
        document['paths']['/stable']['post'] = {gate.TIER: 'experimental', 'responses': {}}
        document['paths']['/stable']['parameters'] = []
        scoped = gate.scoped(document, gate.stable_operations(document))
        self.assertEqual({'/stable': {'get', 'parameters'}}, {path: set(item) for path, item in scoped['paths'].items()})
        self.assertEqual(document['components'], scoped['components'])

    def test_only_deprecated_optional_members_are_dropped(self):
        item = copy.deepcopy(gate.smoke_document()['components']['schemas']['Item'])
        item['properties']['id']['deprecated'] = True
        item['properties']['note']['deprecated'] = True
        self.assertEqual({'id', 'state'}, set(gate.without_deprecated_optional_members({'schema': item})
                                              ['schema']['properties']))


if __name__ == '__main__':
    unittest.main()
