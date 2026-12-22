#!/usr/bin/env python3
"""Rehearse the documented in-place upgrade from the pinned stable release to the built images.

The baseline is installed by its own quick start and seeded by its own browser qualification. Its
own scripts take the backup and stop it. The candidate bundle then starts on the same project and
volumes, worker first, as the upgrade runbook says
(docs/self-hosting/production-deployment.md, "Upgrade"). The candidate's browser qualification must
find the same server, administrator, library and content behind the same certificate authority.
Last, the pre-upgrade backup is restored into the baseline release, the documented way back.

The baseline bundle comes from its GitHub release. Its provenance attestation is verified before any
of its scripts run. Its qualification tools come from the release tag's source, so each release
drives its own UI. The browser's persistedState digests are therefore a cross-release contract. The
candidate is packaged from the built romd-*:test images through a disposable loopback registry, as in
the packaged rehearsal. Requires a native Linux amd64 Docker Engine, Node, and the GitHub CLI with a
token that can read public releases. Network access fetches the baseline tag if the checkout lacks it.
"""
import argparse
import hashlib
import importlib.util
import inspect
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tarfile
import tempfile
from types import SimpleNamespace

import qualify as qa
from preflight import valid_tag
from rehearsal import Commands, LoopbackRegistry, candidate_images, isolated_environment, native_engine
from container_lifecycle import ContainerLifecycle
from upgrade_baseline import read_baseline

ROOT = Path(__file__).resolve().parents[2]
REPO = 'MoonlarkStudios/romd'
SIGNER = REPO + '/.github/workflows/release.yml'
CHECKS = ('worker-first-upgrade', 'authenticated-content-preservation', 'pre-upgrade-backup-restore-to-baseline')
ERRORS = (ValueError, RuntimeError, OSError, KeyError, TypeError, IndexError, AttributeError,
          subprocess.SubprocessError, json.JSONDecodeError, tarfile.TarError)


def gh(*arguments, timeout=300):
    """The GitHub CLI, with the caller's token; nothing from a downloaded release runs while it is set."""
    result = subprocess.run(['gh', *map(str, arguments)], capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        print(result.stderr.strip()[-2000:], file=sys.stderr)
        raise RuntimeError(f'gh {" ".join(map(str, arguments[:2]))} failed (exit {result.returncode})')
    return result.stdout.strip()


def require_published_baseline(tag, *, stable_only):
    metadata = json.loads(gh('release', 'view', tag, '--repo', REPO,
                             '--json', 'tagName,isDraft,isImmutable,isPrerelease'))
    if metadata['tagName'] != tag or metadata['isDraft'] or not metadata['isImmutable']:
        raise ValueError(f'{tag} must be an immutable published release')
    if stable_only and metadata['isPrerelease']:
        raise ValueError(f'{tag} must be a full stable release')


def baseline_source(root, tag, destination, expected_revision=None):
    """Extract the baseline's qualification tools and their own runtime pin."""
    def resolve():
        return subprocess.run(['git', 'rev-parse', '--verify', '--quiet', f'refs/tags/{tag}^{{commit}}'],
                              cwd=root, capture_output=True, text=True)
    if resolve().returncode:
        subprocess.run(['git', 'fetch', '--quiet', '--no-tags', '--depth', '1', 'origin',
                        f'refs/tags/{tag}:refs/tags/{tag}'], cwd=root, check=True, timeout=300)
    revision = resolve().stdout.strip()
    if not re.fullmatch('[0-9a-f]{40}', revision):
        raise ValueError(f'release tag {tag} does not name a commit')
    if expected_revision is not None and revision != expected_revision:
        raise ValueError(f'release tag {tag} resolves to {revision}, expected pinned commit {expected_revision}')
    # The browser rehearsal imports its verifier from the web workspace.
    # Earlier releases may have no such directory. Never supply a newer
    # runtime pin to the baseline or to its rollback check.
    paths = ['scripts']
    player_tools = 'web/tools/emulatorjs'
    if subprocess.check_output(['git', 'ls-tree', '-d', '--name-only', revision, '--', player_tools],
                               cwd=root, text=True).strip() == player_tools:
        paths.append(player_tools)
    with subprocess.Popen(['git', 'archive', '--format=tar', revision, *paths], cwd=root,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as archive:
        with tarfile.open(fileobj=archive.stdout, mode='r|') as source:
            source.extractall(destination, filter='data')
    if archive.returncode:
        raise ValueError(f'release tag {tag} source could not be read')
    return revision


def load_qualifier(source, name):
    """A release's qualify.py bound to that release's own helper modules; this checkout's stay loaded."""
    def under(module, directory):
        location = getattr(module, '__file__', None)
        return location is not None and Path(location).resolve().is_relative_to(directory)

    scripts, source = (ROOT / 'scripts').resolve(), Path(source).resolve()
    current = {key: module for key, module in sys.modules.items() if key != '__main__' and under(module, scripts)}
    for key in current:
        del sys.modules[key]
    saved_path = sys.path[:]
    path = source / 'scripts/release/qualify.py'
    sys.path.insert(0, str(path.parent))
    try:
        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    finally:
        sys.path[:] = saved_path
        for key in [key for key, module in sys.modules.items() if under(module, source)]:
            del sys.modules[key]
        sys.modules.update(current)
    return module


def install_browser(source, env, log):
    """The baseline's locked browser qualification dependencies, without the caller's tokens."""
    tools = source / 'scripts/release/browser'
    for stage, command in (('baseline-browser-dependencies', ['npm', 'ci', '--ignore-scripts', '--prefix', tools]),
                           ('baseline-browser', [tools / 'node_modules/.bin/playwright', 'install', 'chromium'])):
        result = subprocess.run([str(part) for part in command], env=env, capture_output=True, timeout=900)
        log.append(dict(stage=stage, exitCode=result.returncode))
        if result.returncode:
            print((result.stdout + result.stderr).decode(errors='replace')[-2000:], file=sys.stderr)
            raise RuntimeError(f'{stage} failed')


def download(work, revision, tag):
    """Verify and extract the baseline bundle using only the current checkout's qualifier."""
    directory = work / f'download-{tag}'
    directory.mkdir(mode=0o700)
    base = f'romd-{tag}-deployment.tar.gz'
    attestation = f'romd-{tag}-attestations.jsonl'
    gh('release', 'download', tag, '--repo', REPO, '--dir', directory,
       '--pattern', base, '--pattern', base + '.sha256', '--pattern', attestation)
    bundle = directory / base
    gh('attestation', 'verify', bundle, '--repo', REPO, '--signer-workflow', SIGNER,
       '--source-ref', f'refs/tags/{tag}', '--source-digest', revision, '--deny-self-hosted-runners',
       '--bundle', directory / attestation)
    image_list = directory / 'attested-images.env'
    with tarfile.open(bundle, 'r:gz') as archive:
        member = archive.getmember(f'{qa.bundle_root(tag)}/images.env')
        if not member.isfile() or member.size > 16_384:
            raise ValueError(f'{tag} has an invalid image map')
        image_list.write_bytes(archive.extractfile(member).read())
    install = work / f'install-{tag}'
    manifest = qa.verify_bundle(bundle, directory / (base + '.sha256'), image_list, install, revision, tag)
    return install, manifest


def stage_candidate(command, registry, work, revision, tag, pins):
    """The built images as a candidate bundle, verified and extracted by this checkout's qualifier."""
    images = candidate_images(command, revision, tag)
    registry.start()
    references = registry.push(images)
    references['ROMD_POSTGRES_IMAGE'] = pins['postgres']
    qa.rehearsal_images(references)
    image_file = work / 'candidate-images.env'
    image_file.write_text(''.join(f'{key}={value}\n' for key, value in references.items()))
    bundle = work / 'candidate-bundle.tar.gz'
    command([ROOT / 'scripts/deployment/bundle.sh', image_file, bundle, revision, tag], 'package-candidate')
    manifest = qa.verify_bundle(bundle, Path(f'{bundle}.sha256'), image_file, work / 'install-candidate',
                                revision, tag)
    return images, SimpleNamespace(qa=qa, root=work / 'install-candidate', manifest=manifest,
                                   ingress=pins['ingress'], tag=tag)


def browse(runner, stage, tag):
    """Run a release's browser qualification; releases before tag checks take no tag."""
    if 'release_tag' in inspect.signature(runner.browser).parameters:
        runner.browser(stage, 'none', tag)
    else:
        runner.browser(stage, 'none')


def drill(work, evidence, baseline, candidate, receipt, lifecycle=ContainerLifecycle):
    """Upgrade an installation of `baseline` to `candidate`, then restore the pre-upgrade backup."""
    fields = ('sha256', 'sourceCommit', 'releaseTag', 'images')
    receipt.update(baseline={key: baseline.manifest[key] for key in fields},
                   candidate={key: candidate.manifest[key] for key in fields},
                   commands=[])
    old_qa, new_qa = baseline.qa, candidate.qa
    env = old_qa.deployment_environment(work, baseline.root, baseline.ingress)
    project = env['COMPOSE_PROJECT_NAME']
    upgrade_env = dict(env, COMPOSE_FILE=f'{candidate.root}/compose.yaml', ROMD_NGINX_IMAGE=candidate.ingress)
    rollback_env = dict(env, COMPOSE_PROJECT_NAME=project + '-restore')
    old = old_qa.Runner(work, evidence, baseline.root, env)
    upgraded = new_qa.Runner(work, evidence, candidate.root, upgrade_env)
    rolled_back = old_qa.Runner(work, evidence, baseline.root, rollback_env)
    gate = lifecycle(env, (project, rollback_env['COMPOSE_PROJECT_NAME']), baseline.ingress,
                     evidence / 'lifecycle.json')
    cleanups = [(runner.env['COMPOSE_PROJECT_NAME'],
                 lambda current=runner: current.compose('stop', stage='cleanup-stop'),
                 lambda current=runner: current.compose('down', '--volumes', '--remove-orphans', stage='cleanup-project'))
                for runner in (rolled_back, upgraded)]
    for runner in (old, upgraded, rolled_back):
        runner.commands = receipt['commands']
        runner.control_authority()
    with gate.monitor(cleanups):
        source = old_qa.RecoverySequence(old.run, baseline.root / 'scripts/deployment/compose.sh', gate, env,
                                         first_start=lambda: old_qa.quick_start(old, env))
        old.compose('pull', stage='pull-baseline-images')
        source.start()
        old.inspect_images(baseline.manifest['images'])
        authority = old.ingress_file('ca.crt', 'baseline-certificate-authority')
        old.trust('baseline', authority)
        browse(old, 'browser-initial', baseline.tag)

        # Runbook: validate the new bundle and pull its images before interrupting the installation,
        # back up with the running release's scripts, then start the new release worker first.
        upgraded.run([candidate.root / 'scripts/deployment/validate.sh'], 'candidate-bundle-validation')
        upgraded.compose('pull', stage='pull-candidate-images')
        backup = source.backup_and_stop(baseline.root / 'scripts/backup/backup.sh', work / 'backups')
        target = new_qa.RecoverySequence(upgraded.run, candidate.root / 'scripts/deployment/compose.sh', gate,
                                         upgrade_env)
        target.start(phase='restart')
        upgraded.inspect_images(candidate.manifest['images'])
        upgraded.run([candidate.root / 'scripts/deployment/verify.sh'], 'upgraded-http-verification')
        upgraded.trust('upgraded', authority)
        upgraded.persisted_state = old.persisted_state
        browse(upgraded, 'browser-after-upgrade', candidate.tag)

        with gate.stopping(project):
            upgraded.compose('down', stage='remove-upgraded-stack-before-rollback')
        rollback = old_qa.RecoverySequence(rolled_back.run, baseline.root / 'scripts/deployment/compose.sh', gate,
                                           rollback_env)
        rollback.restore(baseline.root / 'scripts/backup/restore.sh', backup, rollback_env)
        rolled_back.inspect_images(baseline.manifest['images'])
        rolled_back.run([baseline.root / 'scripts/deployment/verify.sh'], 'rollback-http-verification')
        rolled_back.trust('rollback', authority)
        rolled_back.persisted_state = old.persisted_state
        browse(rolled_back, 'browser-after-rollback', baseline.tag)
    receipt.update(persistedState=old.persisted_state,
                   certificateAuthoritySha256=hashlib.sha256(authority.encode()).hexdigest(),
                   checks=list(CHECKS))


def upgrade(output, revision, tag, requested=None):
    if not re.fullmatch('[0-9a-f]{40}', revision) or not valid_tag(tag):
        raise ValueError('Upgrade rehearsal requires a full revision and strict version')
    output.mkdir(parents=True, mode=0o700, exist_ok=False)
    receipt = dict(schemaVersion=1, result='failed', evidenceType='disposable-upgrade-rehearsal',
                   sourceCommit=revision, releaseTag=tag, platform='linux/amd64')
    pins = json.loads((ROOT / 'scripts/deployment/base-images.json').read_text())
    tool = json.loads((ROOT / 'scripts/release/rehearsal.json').read_text())
    if tool.get('schemaVersion') != 1 or not re.fullmatch(r'registry:[0-9.]+@sha256:[0-9a-f]{64}', tool.get('registry', '')):
        raise ValueError('Rehearsal registry tool must be an immutable official image')
    setup = []
    command = None
    with tempfile.TemporaryDirectory(prefix='romd-upgrade-') as temporary:
        work = Path(temporary)
        command = Commands(work, output, isolated_environment(work))
        registry = LoopbackRegistry(command.run, tool['registry'], secrets.token_hex(8))
        images = None
        try:
            native_engine(command.run, 'Upgrade rehearsal')
            baseline_tag, expected_revision = (requested, None) if requested else read_baseline(ROOT)
            if not valid_tag(baseline_tag):
                raise ValueError('Upgrade baseline requires a strict release tag')
            require_published_baseline(baseline_tag, stable_only=requested is None)
            receipt['baselineTag'] = baseline_tag
            source = work / 'baseline-source'
            baseline_revision = baseline_source(ROOT, baseline_tag, source, expected_revision)
            install, manifest = download(work, baseline_revision, baseline_tag)
            # Use the same isolated Docker configuration for all runtime stages. Redirect gh away
            # from persisted login state as well as dropping tokens from the process environment.
            runtime_env = {key: value for key, value in command.env.items()
                           if key not in ('REGISTRY_HTTP_SECRET', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN')}
            runtime_env['GH_CONFIG_DIR'] = str(work / 'github')
            os.environ.clear()
            os.environ.update(runtime_env)
            install_browser(source, runtime_env, setup)
            old_qa = load_qualifier(source, 'romd_upgrade_baseline')
            ingress = json.loads((source / 'scripts/deployment/base-images.json').read_text())['ingress']
            baseline = SimpleNamespace(qa=old_qa, root=install, manifest=manifest, ingress=ingress, tag=baseline_tag)
            images, candidate = stage_candidate(command.run, registry, work, revision, tag, pins)
            receipt.update(imageIds=images, dependencies=pins)
            drill(work, output, baseline, candidate, receipt)
            receipt['result'] = 'passed'
        except ERRORS as error:
            receipt['failure'] = str(error) if type(error) in (ValueError, RuntimeError) else type(error).__name__
        finally:
            cleanup_errors = registry.cleanup(receipt)
            try:
                if images and candidate_images(command.run, revision, tag) != images:
                    raise ValueError('Built candidate images changed during the upgrade rehearsal')
            except ERRORS as error:
                cleanup_errors.append(dict(stage='candidate-images', error=type(error).__name__))
            if cleanup_errors:
                receipt.update(result='failed', cleanupFailures=cleanup_errors)
            else:
                receipt['registryCleanup'] = 'passed'
    receipt['setup'] = setup
    receipt['registryCommands'] = command.records if command else []
    (output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--revision', help='Candidate source commit (default: HEAD)')
    parser.add_argument('--tag', help='Candidate image version label (default: the CI rehearsal version)')
    parser.add_argument('--baseline', help='Audit another immutable published release instead of the pinned stable baseline')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    revision = args.revision or subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    tag = args.tag or 'v0.0.0-rehearsal.r' + revision[:12]
    receipt = upgrade(args.output.resolve(), revision, tag, args.baseline)
    print(f'Upgrade rehearsal from {receipt.get("baselineTag", "the pinned release")}: {receipt["result"]}'
          + (f' ({receipt["failure"]})' if receipt.get('failure') else '') + f'; evidence: {args.output}')
    return 0 if receipt['result'] == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
