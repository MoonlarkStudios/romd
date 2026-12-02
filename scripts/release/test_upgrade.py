"""Upgrade rehearsal orchestration and isolation; the native runtime proof belongs to CI."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import upgrade
from rehearsal import Commands

PROJECT = 'romd-qualify-0123456789ab'
STATE = {'contentSha256': 'seeded'}
AUTHORITY = '-----BEGIN CERTIFICATE----- generated'


def fake_release(name, log, *, tagged_browser):
    """A release's qualify module, recording what the drill asks of it."""
    class Runner:
        def __init__(self, work, evidence, bundle, env):
            self.bundle, self.env = bundle, env
            self.commands = [dict(stage=name)]
            self.persisted_state = None

        def run(self, command, stage, **kwargs):
            log.append((name, 'run', stage, self.env['COMPOSE_PROJECT_NAME']))
            return ''

        def compose(self, *arguments, stage, env=None):
            selected = env or self.env
            log.append((name, 'compose', stage, selected['COMPOSE_PROJECT_NAME'], selected['COMPOSE_FILE'],
                        selected['ROMD_NGINX_IMAGE']))
            return ''

        def inspect_images(self, images, env=None):
            log.append((name, 'images', images['ROMD_WORKER_IMAGE']))

        def ingress_file(self, file, stage, env=None):
            return AUTHORITY

        def control_authority(self):
            pass

        def trust(self, phase, authority, env=None):
            log.append((name, 'trust', phase, authority))

        def browse(self, stage, inject_fault, tag):
            log.append((name, 'browser', stage, tag, self.persisted_state))
            if self.persisted_state is None:
                self.persisted_state = dict(STATE)

    if tagged_browser:
        Runner.browser = lambda self, stage, inject_fault, release_tag: self.browse(stage, inject_fault, release_tag)
    else:
        Runner.browser = lambda self, stage, inject_fault: self.browse(stage, inject_fault, None)

    class RecoverySequence:
        def __init__(self, run, compose, gate, source_env, *, wait_timeout=300, first_start=None):
            self.compose_path, self.source, self.first_start = Path(compose), source_env, first_start

        def start(self, *, env=None, phase='initial'):
            log.append((name, 'start', phase, self.source['COMPOSE_PROJECT_NAME'], self.compose_path))
            if phase == 'initial':
                self.first_start()

        def backup_and_stop(self, script, root):
            log.append((name, 'backup', Path(script), self.source['COMPOSE_PROJECT_NAME']))
            return Path(root) / 'backup-set'

        def restore(self, script, backup, env):
            log.append((name, 'restore', Path(script), Path(backup), env['COMPOSE_PROJECT_NAME']))

    def deployment_environment(work, bundle, nginx_image):
        return {'COMPOSE_PROJECT_NAME': PROJECT, 'COMPOSE_FILE': f'{bundle}/compose.yaml',
                'ROMD_NGINX_IMAGE': nginx_image}

    def quick_start(runner, env):
        log.append((name, 'quick-start', env['COMPOSE_PROJECT_NAME']))

    return SimpleNamespace(Runner=Runner, RecoverySequence=RecoverySequence,
                           deployment_environment=deployment_environment, quick_start=quick_start)


def release(module, root, tag, ingress):
    manifest = {'sha256': 'f' * 64, 'sourceCommit': tag, 'releaseTag': tag,
                'images': {'ROMD_WORKER_IMAGE': f'{tag}-worker'}}
    return SimpleNamespace(qa=module, root=Path(root), manifest=manifest, ingress=ingress, tag=tag)


class DrillTests(unittest.TestCase):
    def setUp(self):
        self.log = []
        log = self.log

        class Gate:
            def __init__(self, env, projects, image, evidence):
                log.append(('gate', projects, image))

            @contextmanager
            def monitor(self, cleanups):
                log.append(('gate', 'cleanups', [project for project, _, _ in cleanups]))
                yield self

            @contextmanager
            def stopping(self, project, services=None):
                yield

        self.gate = Gate
        self.baseline = release(fake_release('old', self.log, tagged_browser=False), '/old', 'v1.0.0', 'nginx-old')
        self.candidate = release(fake_release('new', self.log, tagged_browser=True), '/new', 'v1.1.0', 'nginx-new')

    def run_drill(self):
        with tempfile.TemporaryDirectory() as temporary:
            return upgrade.drill(Path(temporary), Path(temporary) / 'evidence', self.baseline, self.candidate,
                                 lifecycle=self.gate)

    def index(self, *event):
        matches = [number for number, entry in enumerate(self.log) if entry[:len(event)] == event]
        self.assertEqual(1, len(matches), f'{event} in {self.log}')
        return matches[0]

    def test_documented_upgrade_order_runs_each_release_with_its_own_tools(self):
        result = self.run_drill()
        order = [self.index('old', 'quick-start'), self.index('old', 'browser', 'browser-initial'),
                 self.index('new', 'run', 'candidate-bundle-validation'),
                 self.index('new', 'compose', 'pull-candidate-images'), self.index('old', 'backup'),
                 self.index('new', 'start', 'restart'), self.index('new', 'browser', 'browser-after-upgrade'),
                 self.index('new', 'compose', 'remove-upgraded-stack-before-rollback'),
                 self.index('old', 'restore'), self.index('old', 'browser', 'browser-after-rollback')]
        self.assertEqual(sorted(order), order)
        self.assertEqual(list(upgrade.CHECKS), result['checks'])
        self.assertEqual(['v1.0.0', 'v1.1.0'], [result[key]['releaseTag'] for key in ('baseline', 'candidate')])

    def test_candidate_starts_worker_first_on_the_baseline_project_and_volumes(self):
        self.run_drill()
        start = self.log[self.index('new', 'start', 'restart')]
        self.assertEqual(PROJECT, start[3])
        self.assertEqual(Path('/new/scripts/deployment/compose.sh'), start[4])
        pull = self.log[self.index('new', 'compose', 'pull-candidate-images')]
        self.assertEqual((PROJECT, '/new/compose.yaml', 'nginx-new'), pull[3:])
        self.assertEqual((Path('/old/scripts/backup/backup.sh'), PROJECT), self.log[self.index('old', 'backup')][2:])

    def test_rollback_restores_the_pre_upgrade_backup_into_the_baseline(self):
        self.run_drill()
        restore = self.log[self.index('old', 'restore')]
        self.assertEqual(Path('/old/scripts/backup/restore.sh'), restore[2])
        self.assertEqual('backup-set', restore[3].name)
        self.assertEqual(PROJECT + '-restore', restore[4])
        self.assertIn(('gate', 'cleanups', [PROJECT + '-restore', PROJECT]), self.log)

    def test_upgraded_and_restored_installations_must_match_the_seeded_state_and_authority(self):
        result = self.run_drill()
        browsers = {entry[2]: entry[3:] for entry in self.log if entry[1] == 'browser'}
        self.assertEqual((None, None), browsers['browser-initial'])
        self.assertEqual(('v1.1.0', STATE), browsers['browser-after-upgrade'])
        self.assertEqual((None, STATE), browsers['browser-after-rollback'])
        self.assertEqual({AUTHORITY}, {entry[3] for entry in self.log if entry[1] == 'trust'})
        self.assertEqual(STATE, result['persistedState'])
        self.assertEqual([{'stage': 'old'}, {'stage': 'new'}, {'stage': 'old'}], result['commands'])


QUALIFY = '''
import sys
from pathlib import Path
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'deployment'))
import recovery
import sibling
MARK = (recovery.MARK, sibling.MARK)
'''


class IsolationTests(unittest.TestCase):
    def test_release_qualifier_uses_its_own_helpers_and_leaves_this_checkout_loaded(self):
        import qualify
        import recovery
        path = sys.path[:]
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary)
            for name, text in (('release/qualify.py', QUALIFY), ('deployment/recovery.py', "MARK = 'old recovery'\n"),
                               ('release/sibling.py', "MARK = 'old sibling'\n")):
                (source / 'scripts' / name).parent.mkdir(parents=True, exist_ok=True)
                (source / 'scripts' / name).write_text(text)
            loaded = upgrade.load_qualifier(source, 'romd_test_release')
        self.assertEqual(('old recovery', 'old sibling'), loaded.MARK)
        self.assertIs(recovery, sys.modules['recovery'])
        self.assertIs(qualify, sys.modules['qualify'])
        self.assertNotIn('sibling', sys.modules)
        self.assertNotIn('romd_test_release', sys.modules)
        self.assertEqual(path, sys.path)

    def test_baseline_source_is_the_tag_scripts_not_the_working_tree(self):
        with tempfile.TemporaryDirectory() as temporary:
            root, destination = Path(temporary) / 'repo', Path(temporary) / 'source'
            subprocess.run(['git', 'init', '--quiet', str(root)], check=True)
            (root / 'scripts').mkdir()
            (root / 'scripts/tool.py').write_text('released\n')
            (root / 'README').write_text('released\n')
            git = ['git', '-C', str(root), '-c', 'user.name=Test', '-c', 'user.email=test@example.test']
            subprocess.run([*git, 'add', '.'], check=True)
            subprocess.run([*git, 'commit', '-qm', 'release'], check=True)
            subprocess.run([*git, 'tag', '-a', '-m', 'v1.0.0', 'v1.0.0'], check=True)
            released = subprocess.check_output([*git, 'rev-parse', 'HEAD'], text=True).strip()
            (root / 'scripts/tool.py').write_text('current\n')
            subprocess.run([*git, 'commit', '-qam', 'current'], check=True)
            revision = upgrade.baseline_source(root, 'v1.0.0', destination)
            self.assertEqual(released, revision)
            self.assertEqual('released\n', (destination / 'scripts/tool.py').read_text())
            self.assertFalse((destination / 'README').exists())


class BaselineSelectionTests(unittest.TestCase):
    def test_only_an_immutable_published_release_can_be_the_baseline(self):
        for metadata, accepted in ((dict(isDraft=False, isImmutable=True), True),
                                   (dict(isDraft=True, isImmutable=True), False),
                                   (dict(isDraft=False, isImmutable=False), False)):
            calls = []
            def gh(*arguments, **kwargs):
                calls.append(arguments)
                return json.dumps(dict(metadata, tagName='v1.0.0'))
            with self.subTest(metadata=metadata), patch.object(upgrade, 'gh', gh):
                if accepted:
                    self.assertEqual('v1.0.0', upgrade.published_baseline())
                else:
                    with self.assertRaisesRegex(ValueError, 'immutable published release'):
                        upgrade.published_baseline()
                self.assertEqual(('release', 'view', '--repo', upgrade.REPO), calls[0][:4])

    def test_a_requested_baseline_is_viewed_by_tag(self):
        calls = []
        def gh(*arguments, **kwargs):
            calls.append(arguments)
            return json.dumps(dict(tagName='v0.9.0-rc.1', isDraft=False, isImmutable=True))
        with patch.object(upgrade, 'gh', gh):
            self.assertEqual('v0.9.0-rc.1', upgrade.published_baseline('v0.9.0-rc.1'))
        self.assertEqual(('release', 'view', 'v0.9.0-rc.1'), calls[0][:3])


class TokenIsolationTests(unittest.TestCase):
    def test_non_native_engine_fails_before_any_download(self):
        stages = []
        def command(instance, argv, stage, **kwargs):
            stages.append(stage)
            self.assertNotIn('GH_TOKEN', instance.env)
            return json.dumps(dict(Os='linux', Arch='arm64', Components=[dict(Name='Engine')]))
        def gh(*arguments, **kwargs):
            raise AssertionError('no release may be read before the engine check')
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, GH_TOKEN='private'), \
                patch.object(Commands, 'run', command), patch.object(upgrade, 'gh', gh):
            output = Path(temporary) / 'evidence'
            receipt = upgrade.upgrade(output, 'a' * 40, 'v0.0.0-rehearsal.raaaaaaaaaaaa')
            self.assertEqual(receipt, json.loads((output / 'receipt.json').read_text()))
        self.assertEqual('failed', receipt['result'])
        self.assertIn('requires a native Linux amd64 Docker Engine', receipt['failure'])
        self.assertEqual(['native-docker'], stages)
        self.assertEqual('passed', receipt['registryCleanup'])

    def test_tokens_are_gone_before_the_candidate_or_any_baseline_script_runs(self):
        seen = {}
        def stage(command, registry, work, revision, tag, pins):
            seen.update(token=os.environ.get('GH_TOKEN'), github=os.environ.get('GITHUB_TOKEN'),
                        docker=os.environ.get('DOCKER_CONFIG'), work=str(work))
            raise RuntimeError('stop after staging')
        with tempfile.TemporaryDirectory() as temporary, \
                patch.dict(os.environ, GH_TOKEN='private', GITHUB_TOKEN='private'), \
                patch.object(upgrade, 'native_engine', lambda *arguments: {}), \
                patch.object(upgrade, 'published_baseline', lambda requested: 'v1.0.0'), \
                patch.object(upgrade, 'baseline_source', lambda *arguments: 'b' * 40), \
                patch.object(upgrade, 'install_browser', lambda *arguments: None), \
                patch.object(upgrade, 'load_qualifier', lambda *arguments: None), \
                patch.object(upgrade, 'download', lambda *arguments: None), \
                patch.object(upgrade, 'stage_candidate', stage):
            receipt = upgrade.upgrade(Path(temporary) / 'evidence', 'a' * 40, 'v0.0.0-rehearsal.raaaaaaaaaaaa')
        self.assertEqual('stop after staging', receipt['failure'])
        self.assertEqual('v1.0.0', receipt['baselineTag'])
        self.assertIsNone(seen['token'])
        self.assertIsNone(seen['github'])
        self.assertEqual(str(Path(seen['work']) / 'docker'), seen['docker'])


if __name__ == '__main__':
    unittest.main()
