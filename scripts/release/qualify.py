#!/usr/bin/env python3
"""Qualify a downloaded, immutable Linux amd64 deployment on a disposable runner.

This runner never reads a checkout's .env, rebuilds images, or promotes a release.
The browser tooling stays on the qualification runner, outside the install bundle.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import socket
import ssl
import subprocess
import sys
import tarfile
import tempfile
import time


IMAGE_KEYS = {f'ROMD_{name}_IMAGE' for name in ('ADMIN', 'CONSUMER', 'WORKER', 'PLAYER', 'POSTGRES')}
DIGEST_REF = re.compile(r'[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}')
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'deployment'))
import compose_images
from container_lifecycle import ContainerLifecycle
from recovery import QUICK_START, RecoverySequence
from ottercade_smoke import run_smoke

MAX_EXPANDED_BYTES = 32 * 1024 * 1024


def canonical_digest(reference):
    name, digest = reference.rsplit('@', 1)
    if ':' in name.rsplit('/', 1)[-1]:
        name = name.rsplit(':', 1)[0]
    first = name.split('/', 1)[0]
    if '.' not in first and ':' not in first and first != 'localhost':
        name = 'docker.io/' + name
    if name.startswith('docker.io/') and name.count('/') == 1:
        name = 'docker.io/library/' + name.split('/', 1)[1]
    return name + '@' + digest


def image_map(path):
    entries = {}
    for line in Path(path).read_text().splitlines():
        if not line or line.startswith('#'):
            continue
        key, separator, value = line.partition('=')
        if not separator or key not in IMAGE_KEYS or key in entries or not DIGEST_REF.fullmatch(value):
            raise ValueError('Image map must contain each required key once, with an immutable digest reference')
        entries[key] = value
    if set(entries) != IMAGE_KEYS:
        raise ValueError('Image map must contain all five release images')
    return entries


def member_path(name):
    path = PurePosixPath(name)
    if path.is_absolute() or '..' in path.parts or '\\' in name:
        raise ValueError('Unsafe archive member path')
    return path.as_posix().removeprefix('./')


def bundle_root(tag):
    """The bundle's single top-level directory, so extraction never spills into the caller's directory."""
    return f'romd-{tag}'


def bundle_member(name, tag):
    """Return a member's path inside the release directory, or '' for the directory itself."""
    path, root = member_path(name), bundle_root(tag)
    if path == root:
        return ''
    if not path.startswith(root + '/'):
        raise ValueError(f'Every bundle member must be inside {root}/')
    return path.removeprefix(root + '/')


def verify_bundle(bundle, checksum, expected_images, destination, revision, tag):
    """Verify before extraction; refuse links, duplicate paths, extra files and mixed releases."""
    checksum_fields = Path(checksum).read_text().strip().split()
    if (len(checksum_fields) != 2 or not re.fullmatch('[0-9a-f]{64}', checksum_fields[0])
            or checksum_fields[1].removeprefix('*') != Path(bundle).name):
        raise ValueError('Checksum must name exactly the downloaded bundle')
    with Path(bundle).open('rb') as source:
        digest = hashlib.file_digest(source, 'sha256').hexdigest()
    if digest != checksum_fields[0]:
        raise ValueError('Downloaded bundle checksum mismatch')
    expected = image_map(expected_images)
    files = {}
    total = 0
    with tarfile.open(bundle, 'r:gz') as archive:
        for index, member in enumerate(archive):
            if index >= 1024:
                raise ValueError('Deployment bundle contains too many archive members')
            name = bundle_member(member.name, tag)
            if member.isdir():
                continue
            if not member.isfile() or name in files or name in ('', '.'):
                raise ValueError('Archive contains a link, special file or duplicate path')
            total += member.size
            if len(files) >= 512 or total > MAX_EXPANDED_BYTES:
                raise ValueError('Deployment bundle exceeds qualification size limits')
            files[name] = (member, archive.extractfile(member).read())
        if 'manifest.json' not in files:
            raise ValueError('Deployment manifest is required')
        manifest = json.loads(files['manifest.json'][1])
        if not isinstance(manifest, dict):
            raise ValueError('Deployment manifest must be an object')
        if (manifest.get('schemaVersion') != 1 or manifest.get('sourceCommit') != revision
                or manifest.get('releaseTag') != tag or manifest.get('platform') != 'linux/amd64'):
            raise ValueError('Manifest revision, tag, schema or supported platform mismatch')
        hashes = {name: hashlib.sha256(data).hexdigest()
                  for name, (_, data) in files.items() if name != 'manifest.json'}
        if manifest.get('files') != hashes or manifest.get('images') != expected:
            raise ValueError('Manifest file inventory, hashes or published image map mismatch')
        required = {'compose.yaml', 'images.env', '.env.example', 'scripts/deployment/compose.sh',
                    'scripts/deployment/validate.sh', 'scripts/deployment/verify.sh',
                    'scripts/backup/backup.sh', 'scripts/backup/restore.sh',
                    'deploy/ingress/templates/default.conf.template', 'deploy/examples/https/compose.yaml'}
        if not required <= set(files):
            raise ValueError('Deployment bundle lacks required installation/recovery files')
        if any(name.startswith(('.git/', '.agents/', '.codex/', '.github/', 'src/'))
               or name in ('.env', '.git') for name in files):
            raise ValueError('Deployment bundle includes source or installation secrets')
        compose = files['compose.yaml'][1].decode()
        try:
            defaults = compose_images.images_in(compose)
        except ValueError as error:
            raise ValueError(f'Bundled compose.yaml: {error}') from None
        if defaults != expected:
            raise ValueError('Bundled compose.yaml image defaults differ from published digests')
        destination.mkdir(mode=0o700)
        for name, (member, data) in files.items():
            target = destination / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            target.chmod(0o755 if member.mode & 0o111 else 0o644)
        # These are public bundle assets bind-mounted into non-root containers.
        # Keep the containing workspace private while making included directories
        # traversable even when the qualifier's caller uses umask 077.
        for directory in destination.rglob('*'):
            if directory.is_dir():
                directory.chmod(0o755)
    if image_map(destination / 'images.env') != expected:
        raise ValueError('Bundle image map differs from published digests')
    # Only the image references may differ between two bundles of one source: the payload leaves
    # out images.env and describes compose.yaml with its references restored to variables.
    payload = {name: value for name, value in manifest['files'].items() if name != 'images.env'}
    payload['compose.yaml'] = hashlib.sha256(compose_images.normalize(compose).encode()).hexdigest()
    return {'sha256': digest, 'sourceCommit': revision, 'releaseTag': tag,
            'platform': 'linux/amd64', 'images': expected, 'fileCount': len(files), 'files': manifest['files'],
            'payload': payload}


def verify_publisher(bundle, state_path, expected_images, revision, tag):
    state = json.loads(Path(state_path).read_text())
    with Path(bundle).open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    if (state.get('sourceCommit') != revision or state.get('releaseTag') != tag
            or state.get('bundleSha256') != digest or state.get('images') != image_map(expected_images)):
        raise ValueError('Downloaded bundle differs from the independent publisher subject map')


def clean_environment():
    # Do not inherit operator Compose overrides, .env selection, profiles, or secrets.
    return {key: value for key, value in os.environ.items()
            if not key.startswith(('ROMD_', 'COMPOSE_', 'IGDB_', 'CLOUDFLARE_'))}


HOST = 'romd.example.test'
# The default installation: one host name, a published port per surface.
PORTS = {'consumer': 7663, 'admin': 7664, 'player': 7665}


def served_certificate(address, port, host, authority):
    """The DER certificate a surface serves, after verifying its chain to `authority` and its host name."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    # No system roots: this client trusts the one authority it is given, as a device would after installing it.
    context.load_verify_locations(cadata=authority)
    with socket.create_connection((address, port), timeout=15) as connection:
        with context.wrap_socket(connection, server_hostname=host) as secured:
            return secured.getpeercert(binary_form=True)


def deployment_environment(work, bundle, nginx_image):
    """The installation the quick start produces: a host name, the first administrator, nothing else.

    ROMD generates its own secrets and certificate, and Compose derives the three origins.
    Only the loopback bind address is chosen here, to stay isolated; Docker assigns the private networks.
    """
    env = clean_environment()
    env.update(ROMD_HOST=HOST, ROMD_DEFAULT_ADMIN_EMAIL='browser-qualification@example.test',
               ROMD_DEFAULT_ADMIN_PASSWORD='Q-' + secrets.token_hex(20) + '!aA9',
               ROMD_NGINX_IMAGE=nginx_image, ROMD_ENV_FILE=str(work / 'empty.env'),
               ROMD_BIND=f'127.{secrets.randbelow(200) + 20}.{secrets.randbelow(254) + 1}.{secrets.randbelow(254) + 1}',
               COMPOSE_PROJECT_NAME='romd-qualify-' + secrets.token_hex(6),
               COMPOSE_FILE=f'{bundle}/compose.yaml')
    (work / 'empty.env').touch(mode=0o600)
    return env


def quick_start(runner, env):
    """Start a new installation exactly as the quick start says: `.env` in the release directory,
    then `docker compose` with nothing else. The settings reach Compose only through that file,
    and the images only through the digests written into the bundle's compose.yaml."""
    settings = {key: value for key, value in env.items()
                if key == 'COMPOSE_PROJECT_NAME' or (key.startswith('ROMD_') and key != 'ROMD_ENV_FILE')}
    if any("'" in value or '\n' in value for value in settings.values()):
        raise ValueError('Installation setting cannot be written to .env')
    path = runner.bundle / '.env'
    path.write_text(''.join(f"{key}='{value}'\n" for key, value in sorted(settings.items())))
    path.chmod(0o600)
    runner.run(['docker', 'compose', *QUICK_START], 'quick-start', env=clean_environment())


class Runner:
    def __init__(self, work, evidence, bundle, env):
        self.work, self.evidence, self.bundle, self.env = work, evidence, bundle, env
        self.commands = []
        self.persisted_state = None

    def run(self, command, stage, timeout=600, env=None, input_bytes=None, binary_result=False):
        # Keep arbitrary subprocess output (which can include connection strings) private.
        # Evidence retains exact redacted argv and output digests, never raw logs.
        started = time.monotonic()
        record = {'stage': stage, 'command': [str(part).replace(str(self.work), '${WORK}').replace(str(HERE), '${QUALIFICATION_TOOLS}')
                                            for part in command], 'cwd': '${BUNDLE_ROOT}',
                  'environment': 'disposable-release/linux-amd64'}
        self.commands.append(record)
        try:
            result = subprocess.run([str(part) for part in command], cwd=self.bundle, env=env or self.env,
                                    capture_output=True, timeout=timeout, check=False, input=input_bytes)
            record.update(exitCode=result.returncode, seconds=round(time.monotonic() - started, 3),
                          stdoutSha256=hashlib.sha256(result.stdout).hexdigest(),
                          stderrSha256=hashlib.sha256(result.stderr).hexdigest())
            if result.returncode:
                raise RuntimeError(f'{stage} failed (exit {result.returncode}); sanitized evidence retained')
            return result.stdout if binary_result else result.stdout.decode()
        except (OSError, subprocess.TimeoutExpired) as error:
            record.update(error=type(error).__name__, seconds=round(time.monotonic() - started, 3))
            raise RuntimeError(f'{stage} could not complete; sanitized evidence retained') from None

    def compose(self, *args, stage, env=None):
        return self.run([self.bundle / 'scripts/deployment/compose.sh', *args], stage, env=env)

    def inspect_images(self, images, env=None):
        running = {}
        for key, reference in images.items():
            service = {'ADMIN': 'romd-admin', 'CONSUMER': 'romd-consumer', 'WORKER': 'romd-worker',
                       'PLAYER': 'romd-player', 'POSTGRES': 'postgres'}[key[5:-6]]
            image = json.loads(self.run(['docker', 'image', 'inspect', reference], f'image-{service}', env=env))[0]
            if ((image['Os'], image['Architecture']) != ('linux', 'amd64')
                    or canonical_digest(reference) not in [canonical_digest(value) for value in image.get('RepoDigests', [])]):
                raise RuntimeError('Pulled image architecture or repository digest mismatch')
            container = self.compose('ps', '-q', service, stage=f'container-id-{service}', env=env).strip()
            actual = json.loads(self.run(['docker', 'inspect', container], f'container-image-{service}', env=env))[0]
            if actual['Image'] != image['Id'] or actual['Config']['Image'] != reference:
                raise RuntimeError('Running container does not use the published image digest')
            running[service] = {'reference': reference, 'imageId': image['Id'], 'platform': 'linux/amd64'}
        return running

    def ingress_file(self, name, stage, env=None):
        text = self.compose('exec', '-T', 'ingress', 'cat', f'/etc/romd/tls/{name}', stage=stage, env=env)
        if '-----BEGIN CERTIFICATE-----' not in text:
            raise RuntimeError('The ingress holds no generated certificate')
        return text

    def control_authority(self):
        """An unrelated authority with the generated authority's own subject: the wrong-issuer control."""
        self.run(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
                  '-keyout', self.work / 'control-authority.key', '-out', self.work / 'control-authority.crt',
                  '-days', '1', '-subj', f'/CN=ROMD local authority ({HOST})',
                  '-addext', 'basicConstraints=critical,CA:TRUE'], 'control-authority')
        self.unrelated_authority = (self.work / 'control-authority.crt').read_text()

    def trust(self, phase, authority, env=None):
        """Connect to every surface as a device that trusts only `authority`.

        The handshake verifies the chain and the host name, so a certificate that does not chain to
        that authority fails here. The browser is then pinned to exactly the certificate these
        handshakes verified, never to whatever the ingress happens to hold.
        """
        address = (env or self.env)['ROMD_BIND']
        record = {'stage': f'trusted-tls-{phase}', 'host': HOST, 'ports': sorted(PORTS.values())}
        self.commands.append(record)
        try:
            served = {served_certificate(address, port, HOST, authority) for port in PORTS.values()}
        except ssl.SSLCertVerificationError:
            record['result'] = 'untrusted'
            raise RuntimeError(f'{phase}: the served certificate does not chain to the authority devices trust') from None
        if len(served) != 1:
            raise RuntimeError(f'{phase}: the surfaces serve different certificates')
        certificate = served.pop()
        try:
            served_certificate(address, PORTS['consumer'], HOST, self.unrelated_authority)
        except ssl.SSLCertVerificationError:
            record.update(result='trusted', wrongIssuerRejected=True, certificateSha256=hashlib.sha256(certificate).hexdigest())
        else:
            raise RuntimeError(f'{phase}: TLS verification accepted an unrelated authority')
        public_key = self.run(['openssl', 'x509', '-pubkey', '-noout'], f'certificate-public-key-{phase}',
                              input_bytes=ssl.DER_cert_to_PEM_cert(certificate).encode())
        # DER bytes need a binary subprocess boundary, not text decoding.
        spki = self.run(['openssl', 'pkey', '-pubin', '-outform', 'DER'], f'certificate-spki-{phase}',
                        input_bytes=public_key.encode(), binary_result=True)
        self.certificate_spki = base64.b64encode(hashlib.sha256(spki).digest()).decode()

    def browser(self, stage, inject_fault, release_tag):
        config = self.work / 'browser-input.json'
        config.write_text(json.dumps({'adminOrigin': f'https://{HOST}:{PORTS["admin"]}',
                                     'consumerOrigin': f'https://{HOST}:{PORTS["consumer"]}',
                                     'playerOrigin': f'https://{HOST}:{PORTS["player"]}',
                                     'email': self.env['ROMD_DEFAULT_ADMIN_EMAIL'],
                                     'password': self.env['ROMD_DEFAULT_ADMIN_PASSWORD'],
                                     'hostAddress': self.env['ROMD_BIND'],
                                     'certificateSpki': self.certificate_spki,
                                     'allowProvision': stage == 'browser-initial',
                                     'expectedReleaseTag': release_tag,
                                     'expectedState': self.persisted_state,
                                     'evidenceDir': str(self.evidence / stage),
                                     'injectFault': inject_fault}))
        config.chmod(0o600)
        self.run(['node', HERE / 'browser/run.mjs', '--config', config], stage, timeout=1200)
        browser = json.loads((self.evidence / stage / 'browser-diagnostics.json').read_text())
        state = browser.get('persistedState')
        keys = ('serverInstanceSha256', 'adminUserSha256', 'librarySha256', 'titleSha256',
                'releaseSha256', 'contentSha256')
        if (browser.get('result') != 'passed' or not isinstance(state, dict)
                or any(not re.fullmatch('[0-9a-f]{64}', state.get(key, '')) for key in keys)):
            raise RuntimeError('Browser did not prove persistent identity and synthetic content')
        if self.persisted_state is not None and state != self.persisted_state:
            raise RuntimeError('Restart/restore changed persistent qualification identity')
        self.persisted_state = state
        return browser.get('fixture')

    def ottercade(self, fixture, authority, revision, consumer_image):
        if (not isinstance(fixture, dict) or not isinstance(fixture.get('title'), str)
                or not isinstance(fixture.get('systemKey'), str)):
            raise RuntimeError('Browser qualification did not identify the synthetic fixture')
        client_revision = self.run(['git', '-C', HERE, 'rev-parse', 'HEAD'], 'ottercade-client-revision').strip()
        if client_revision != revision:
            raise RuntimeError('Ottercade checkout does not match the release revision')
        client_status = self.run(['git', '-C', HERE.parent.parent, 'status', '--porcelain', '--untracked-files=all',
                                  '--', 'clients/romd_console'], 'ottercade-client-status')
        if client_status.strip():
            raise RuntimeError('Ottercade release qualification requires a clean client checkout')
        ca_file = self.work / 'ottercade-ca.pem'
        ca_file.write_text(authority)
        digest = run_smoke(origin=f'https://{HOST}:{PORTS["consumer"]}', address=self.env['ROMD_BIND'],
                           port=PORTS['consumer'], ca_file=ca_file, login=self.env['ROMD_DEFAULT_ADMIN_EMAIL'],
                           password=self.env['ROMD_DEFAULT_ADMIN_PASSWORD'], title=fixture['title'],
                           system_key=fixture['systemKey'], fixture_sha256=self.persisted_state['contentSha256'])
        return dict(result='passed', sourceCommit=revision, clientCommit=client_revision,
                    consumerImage=consumer_image, fixtureSha256=digest)


def rehearsal_images(references):
    """Allow exactly one disposable loopback registry and the reviewed database."""
    if set(references) != IMAGE_KEYS:
        raise ValueError('Rehearsal requires all five release images')
    registry = set()
    for key, reference in references.items():
        if key != 'ROMD_POSTGRES_IMAGE':
            role = key[5:-6].lower()
            if not re.fullmatch(r'127\.0\.0\.1:[0-9]+/romd-rehearsal-[0-9a-f]+/romd-'
                                + re.escape(role) + r'@sha256:[0-9a-f]{64}', reference):
                raise ValueError('Rehearsal images must belong to a disposable loopback registry')
            registry.add(reference.split('/')[0])
    pins = json.loads((HERE.parent / 'deployment/base-images.json').read_text())
    if len(registry) != 1 or references.get('ROMD_POSTGRES_IMAGE') != pins['postgres']:
        raise ValueError('Rehearsal requires one disposable registry and the reviewed official dependency pins')


def qualify(args, evidence):
    rehearsal = getattr(args, 'rehearsal', False)
    report = {'schemaVersion': 1, 'result': 'failed',
              'evidenceType': 'disposable-rehearsal' if rehearsal else 'disposable-release',
              'injectedFault': args.inject_fault, 'commands': []}
    try:
        verify_publisher(args.bundle, args.publisher_state, args.expected_images, args.expected_revision, args.expected_tag)
        if rehearsal:
            references = image_map(args.expected_images)
            rehearsal_images(references)
            pins = json.loads((HERE.parent / 'deployment/base-images.json').read_text())
            if references['ROMD_POSTGRES_IMAGE'] != pins['postgres'] or args.nginx_image != pins['ingress']:
                raise ValueError('Rehearsal must use the reviewed official dependency pins')
        with tempfile.TemporaryDirectory(prefix='romd-packaged-qualification-') as temporary:
            work = Path(temporary)
            bundle = work / 'bundle'
            report['bundle'] = verify_bundle(args.bundle, args.checksum, args.expected_images, bundle,
                                             args.expected_revision, args.expected_tag)
            if args.verify_only:
                report.update(result='verified-bundle-only', evidenceType='local')
                return report
            runner = Runner(work, evidence, bundle, clean_environment())
            report['commands'] = runner.commands
            env = runner.env = deployment_environment(work, bundle, args.nginx_image)
            server = json.loads(runner.run(['docker', 'version', '--format', '{{json .Server}}'], 'docker-version'))
            if (server.get('Os'), server.get('Arch')) != ('linux', 'amd64'):
                raise RuntimeError('Qualification requires a native Linux amd64 Docker daemon')
            report['docker'] = {key: server.get(key) for key in ('Version', 'Os', 'Arch')}
            runner.control_authority()
            restore_env = dict(env, COMPOSE_PROJECT_NAME=env['COMPOSE_PROJECT_NAME'] + '-restore')
            gate = ContainerLifecycle(env, (env['COMPOSE_PROJECT_NAME'], restore_env['COMPOSE_PROJECT_NAME']),
                                      args.nginx_image, evidence / 'lifecycle.json')
            cleanups = []
            for selected, role in ((restore_env, 'restored'), (env, 'disposable')):
                cleanups.append((selected['COMPOSE_PROJECT_NAME'],
                    lambda current=selected, name=role: runner.compose('stop', stage='cleanup-' + name + '-stop', env=current),
                    lambda current=selected, name=role: runner.compose('down', '--volumes', '--remove-orphans',
                        stage='cleanup-' + name + '-project', env=current)))
            with gate.monitor(cleanups):
                recovery = RecoverySequence(runner.run, bundle / 'scripts/deployment/compose.sh', gate, env,
                                            first_start=lambda: quick_start(runner, env))
                runner.run([bundle / 'scripts/deployment/validate.sh'], 'bundle-compose-validation')
                runner.compose('pull', stage='pull-published-digests')
                recovery.start()
                report['runningImages'] = runner.inspect_images(report['bundle']['images'])
                runner.run([bundle / 'scripts/deployment/verify.sh'], 'packaged-http-verification')
                # What a person installs on their devices, copied once from the first start.
                trusted_authority = runner.ingress_file('ca.crt', 'generated-authority')
                runner.trust('initial', trusted_authority)
                fixture = runner.browser('browser-initial', args.inject_fault, args.expected_tag)
                if not rehearsal and args.inject_fault == 'none':
                    report['ottercade'] = runner.ottercade(
                        fixture, trusted_authority, args.expected_revision,
                        report['runningImages']['romd-consumer']['reference'])
                recovery.restart()
                runner.trust('after-restart', trusted_authority)
                runner.browser('browser-after-restart', 'none', args.expected_tag)
                backup_set = recovery.backup_and_stop(bundle / 'scripts/backup/backup.sh', work / 'backups')
                # Stop the source before exposing its restored identity, and free its ingress socket/network.
                with gate.stopping(env['COMPOSE_PROJECT_NAME']):
                    gate.diagnostics(env['COMPOSE_PROJECT_NAME'])
                    runner.compose('down', stage='remove-source-before-restore')
                recovery.restore(bundle / 'scripts/backup/restore.sh', backup_set, restore_env)
                report['restoredRunningImages'] = runner.inspect_images(report['bundle']['images'], env=restore_env)
                runner.run([bundle / 'scripts/deployment/verify.sh'], 'restored-http-verification', env=restore_env)
                # A restore into fresh volumes must still be trusted by devices that only know the original authority.
                runner.trust('after-restore', trusted_authority, env=restore_env)
                runner.browser('browser-after-restore', 'none', args.expected_tag)
                report['certificateAuthoritySha256'] = hashlib.sha256(trusted_authority.encode()).hexdigest()
            report['result'] = 'passed'
    except (ValueError, RuntimeError, KeyError, OSError, IndexError, TypeError, AttributeError,
            subprocess.SubprocessError, json.JSONDecodeError, tarfile.TarError) as error:
        # Messages from our own fixed diagnostics contain no subprocess/browser payloads.
        report['failure'] = str(error) if type(error) in (ValueError, RuntimeError) else type(error).__name__
    if 'gate' in locals() and gate.receipt is not None:
        report['lifecycle'] = {key: gate.receipt[key] for key in ('result', 'complete', 'errors', 'cleanupErrors')}
    return report


def argument_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('bundle', 'checksum', 'expected-images', 'publisher-state', 'evidence-dir'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--expected-revision', required=True)
    parser.add_argument('--expected-tag', required=True)
    parser.add_argument('--nginx-image', help='Reviewed immutable ingress image reference')
    parser.add_argument('--inject-fault', choices=('none', 'portal-asset', 'player-startup'), default='none')
    parser.add_argument('--verify-only', action='store_true', help='Verify archive; this does not qualify an installation')
    parser.add_argument('--rehearsal', action='store_true', help='Disposable loopback images; never public release evidence')
    return parser


def validate_arguments(parser, args):
    if not re.fullmatch('[0-9a-f]{40}', args.expected_revision):
        parser.error('--expected-revision must be a full Git SHA-1')
    if not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?', args.expected_tag):
        parser.error('--expected-tag must be a release version tag')
    if not args.verify_only and not DIGEST_REF.fullmatch(args.nginx_image or ''):
        parser.error('--nginx-image must be digest-pinned')


def main():
    parser = argument_parser()
    args = parser.parse_args()
    validate_arguments(parser, args)
    # Browser commands run from the extracted bundle, not the caller's cwd.
    args.evidence_dir = args.evidence_dir.resolve()
    args.evidence_dir.mkdir(parents=True, exist_ok=False, mode=0o700)
    report = qualify(args, args.evidence_dir)
    (args.evidence_dir / 'qualification.json').write_text(json.dumps(report, indent=2) + '\n')
    print(f'Packaged qualification: {report["result"]}; evidence: {args.evidence_dir}')
    return 0 if report['result'] in ('passed', 'verified-bundle-only') else 1


if __name__ == '__main__':
    raise SystemExit(main())
