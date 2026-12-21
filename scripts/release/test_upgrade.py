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
            self.commands = []
            self.persisted_state = None

        def run(self, command, stage, **kwargs):
            self.commands.append(dict(stage=stage, exitCode=0))
            log.append((name, 'run', stage, self.env['COMPOSE_PROJECT_NAME']))
            return ''

        def compose(self, *arguments, stage, env=None):
            self.commands.append(dict(stage=stage, exitCode=0))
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

    def run_drill(self, receipt=None):
        receipt = {} if receipt is None else receipt
        with tempfile.TemporaryDirectory() as temporary:
            upgrade.drill(Path(temporary), Path(temporary) / 'evidence', self.baseline, self.candidate, receipt,
                          lifecycle=self.gate)
        return receipt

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
        self.assertEqual(['pull-baseline-images', 'candidate-bundle-validation', 'pull-candidate-images',
                          'upgraded-http-verification', 'remove-upgraded-stack-before-rollback',
                          'rollback-http-verification'], [command['stage'] for command in result['commands']])

    def test_failed_rehearsal_retains_bundle_identities_and_commands_in_order(self):
        receipt = {}
        run = self.candidate.qa.Runner.run

        def fail_verification(runner, command, stage, **kwargs):
            if stage == 'upgraded-http-verification':
                runner.commands.append(dict(stage=stage, exitCode=1))
                raise RuntimeError('upgraded-http-verification failed')
            return run(runner, command, stage, **kwargs)

        with patch.object(self.candidate.qa.Runner, 'run', fail_verification):
            with self.assertRaisesRegex(RuntimeError, 'upgraded-http-verification failed'):
                self.run_drill(receipt)

        self.assertEqual(['v1.0.0', 'v1.1.0'], [receipt[key]['releaseTag'] for key in ('baseline', 'candidate')])
        self.assertEqual([('pull-baseline-images', 0), ('candidate-bundle-validation', 0), ('pull-candidate-images', 0),
                          ('upgraded-http-verification', 1)],
                         [(command['stage'], command['exitCode']) for command in receipt['commands']])
        self.assertNotIn('checks', receipt)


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

            tools = root / 'web/tools/emulatorjs'
            tools.mkdir(parents=True)
            (tools / 'pin.json').write_text('{"version":"baseline"}')
            (tools / 'release.mjs').write_text('export const version = "baseline";')
            (root / 'web/unrelated').write_text('unrelated')
            subprocess.run([*git, 'add', 'web'], check=True)
            subprocess.run([*git, 'commit', '-qm', 'player baseline'], check=True)
            subprocess.run([*git, 'tag', 'v1.1.0'], check=True)
            (tools / 'pin.json').write_text('{"version":"newer"}')
            (tools / 'release.mjs').write_text('export const version = "newer";')
            extracted = Path(temporary) / 'player-baseline'
            upgrade.baseline_source(root, 'v1.1.0', extracted)
            archived = extracted / 'web/tools/emulatorjs'
            self.assertEqual('{"version":"baseline"}', (archived / 'pin.json').read_text())
            self.assertEqual('export const version = "baseline";', (archived / 'release.mjs').read_text())
            self.assertFalse((extracted / 'web/unrelated').exists())
            self.assertFalse((destination / 'web').exists())


class BaselineSelectionTests(unittest.TestCase):
    def test_only_an_exact_immutable_published_release_can_be_the_baseline(self):
        release = dict(isDraft=False, isImmutable=True, isPrerelease=False, tagName='v1.0.0')
        with patch.object(upgrade, 'gh', return_value=json.dumps(release)) as gh:
            upgrade.require_published_baseline('v1.0.0', stable_only=True)
            self.assertEqual(('release', 'view', 'v1.0.0', '--repo', upgrade.REPO), gh.call_args.args[:5])
        for override in (dict(isDraft=True), dict(isImmutable=False), dict(tagName='v2.0.0')):
            with self.subTest(override=override), patch.object(upgrade, 'gh', return_value=json.dumps(release | override)):
                with self.assertRaisesRegex(ValueError, 'immutable published release'):
                    upgrade.require_published_baseline('v1.0.0', stable_only=True)

    def test_a_published_prerelease_is_allowed_for_an_explicit_audit(self):
        metadata = dict(tagName='v0.9.0-rc.1', isDraft=False, isImmutable=True, isPrerelease=True)
        with patch.object(upgrade, 'gh', return_value=json.dumps(metadata)):
            with self.assertRaisesRegex(ValueError, 'full stable release'):
                upgrade.require_published_baseline('v0.9.0-rc.1', stable_only=True)
            upgrade.require_published_baseline('v0.9.0-rc.1', stable_only=False)

    def test_bundle_attestation_checks_the_exact_source_before_reading_the_archive(self):
        revision = 'b' * 40
        with tempfile.TemporaryDirectory() as temporary, patch.object(upgrade, 'gh', side_effect=[
                '', RuntimeError('unverified bundle')]) as gh:
            with self.assertRaisesRegex(RuntimeError, 'unverified bundle'):
                upgrade.download(Path(temporary), revision, 'v1.0.0')
            arguments = gh.call_args.args
            self.assertEqual(('attestation', 'verify'), arguments[:2])
            self.assertEqual(revision, arguments[arguments.index('--source-digest') + 1])
            self.assertEqual('refs/tags/v1.0.0', arguments[arguments.index('--source-ref') + 1])
            self.assertIn('--deny-self-hosted-runners', arguments)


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

    def test_verification_and_credential_removal_precede_baseline_code(self):
        events = []

        def source(root, tag, destination, expected_revision):
            self.assertEqual(('v1.0.0', 'b' * 40), (tag, expected_revision))
            pins = destination / 'scripts/deployment/base-images.json'
            pins.parent.mkdir(parents=True)
            pins.write_text('{"ingress":"baseline-ingress"}')
            return expected_revision

        def download(work, revision, tag):
            self.assertEqual('private', os.environ['GH_TOKEN'])
            events.append('verified')
            return work / 'baseline', {}

        def install(source, env, log):
            self.assertNotIn('GH_TOKEN', env)
            events.append('browser')

        def load(source, name):
            for key in ('GH_TOKEN', 'GITHUB_TOKEN', 'DOCKER_AUTH_CONFIG', 'DOCKER_CONTEXT'):
                self.assertNotIn(key, os.environ)
            self.assertEqual(source.parent / 'github', Path(os.environ['GH_CONFIG_DIR']))
            self.assertEqual(source.parent / 'docker', Path(os.environ['DOCKER_CONFIG']))
            events.append('imported')

        def stage(command, registry, work, revision, tag, pins):
            self.assertNotIn('GH_TOKEN', os.environ)
            events.append('candidate')
            raise RuntimeError('stop after staging')

        with tempfile.TemporaryDirectory() as temporary, \
                patch.dict(os.environ, GH_TOKEN='private', GITHUB_TOKEN='private', GH_CONFIG_DIR='/operator/gh',
                           DOCKER_AUTH_CONFIG='private', DOCKER_CONTEXT='operator'), \
                patch.object(upgrade, 'native_engine', lambda *arguments: {}), \
                patch.object(upgrade, 'read_baseline', return_value=('v1.0.0', 'b' * 40)), \
                patch.object(upgrade, 'require_published_baseline') as require_baseline, \
                patch.object(upgrade, 'baseline_source', source), \
                patch.object(upgrade, 'install_browser', install), \
                patch.object(upgrade, 'load_qualifier', load), \
                patch.object(upgrade, 'download', download), \
                patch.object(upgrade, 'stage_candidate', stage):
            receipt = upgrade.upgrade(Path(temporary) / 'evidence', 'a' * 40, 'v0.0.0-rehearsal.raaaaaaaaaaaa')
        require_baseline.assert_called_once_with('v1.0.0', stable_only=True)
        self.assertEqual('stop after staging', receipt['failure'])
        self.assertEqual('v1.0.0', receipt['baselineTag'])
        self.assertEqual(['verified', 'browser', 'imported', 'candidate'], events)

    def test_failed_verification_stops_before_any_baseline_code(self):
        with tempfile.TemporaryDirectory() as temporary, \
                patch.object(upgrade, 'native_engine'), patch.object(upgrade, 'require_published_baseline'), \
                patch.object(upgrade, 'baseline_source', return_value='b' * 40), \
                patch.object(upgrade, 'download', side_effect=RuntimeError('unverified bundle')), \
                patch.object(upgrade, 'load_qualifier') as load, patch.object(upgrade, 'install_browser') as browser:
            receipt = upgrade.upgrade(Path(temporary) / 'evidence', 'a' * 40, 'v0.0.0-rehearsal.raaaaaaaaaaaa')
        self.assertEqual('unverified bundle', receipt['failure'])
        load.assert_not_called()
        browser.assert_not_called()


if __name__ == '__main__':
    unittest.main()
