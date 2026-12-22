"""Check that recipients can fetch the exact source paired with the browser player."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile
from tempfile import TemporaryDirectory

PIN = Path(__file__).resolve().parents[2] / 'web/tools/emulatorjs/pin.json'
DOWNLOAD = 'https://github.com/MoonlarkStudios/dolphin-web/releases/download'


def source_pin():
    player = json.loads(PIN.read_bytes())['dolphin']
    version = player.get('version')
    if not isinstance(version, str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+-[0-9]+', version):
        raise ValueError('Invalid Dolphin player version')
    prefix = f'{DOWNLOAD}/v{version}/dolphin-web-{version}'
    size, digest = player.get('sourceBytes'), player.get('sourceSha256')
    if (player.get('archiveUrl') != prefix + '.tar.gz'
            or player.get('sourceUrl') != prefix + '-source.tar.gz'
            or type(size) is not int or not 0 < size <= 512 * 1024 * 1024
            or not isinstance(digest, str) or not re.fullmatch('[0-9a-f]{64}', digest)):
        raise ValueError('Missing or mismatched Dolphin source pin')
    return player['sourceUrl'], size, digest


def verify_archive(archive):
    _, size, expected = source_pin()
    with archive.open('rb') as stream:
        if archive.stat().st_size != size or hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
            raise ValueError('Published Dolphin source differs from the reviewed archive')
    # Only inspect authenticated bytes. The internal pin predates publication
    # and cannot include the digest of its own enclosing source archive.
    player = json.loads(PIN.read_bytes())['dolphin']
    name = f'dolphin-web-{player["version"]}-source/pin.json'
    with tarfile.open(archive, 'r:gz') as package:
        pins = [entry for entry in package if entry.name == name]
        if len(pins) != 1 or not pins[0].isfile() or not 0 < pins[0].size <= 65536:
            raise ValueError('Missing or ambiguous Dolphin source archive pin')
        with package.extractfile(pins[0]) as stream:
            embedded = json.load(stream)['dolphin']
        for field in ('version', 'archiveSha256', 'manifestSha256', 'sourceCommit'):
            if embedded.get(field) != player[field]:
                raise ValueError(f'Dolphin source does not match the player {field}')
    print(f'Verified Dolphin source {expected}')


def verify():
    url, size, _ = source_pin()
    # Use the public path, without the workflow token. Keep this archive out
    # of the deployment bundle and the directory uploaded as ROMD assets.
    with TemporaryDirectory() as temporary:
        archive = Path(temporary) / 'source.tar.gz'
        subprocess.run(['curl', '--disable', '--fail', '--silent', '--show-error', '--location',
                        '--proto', '=https', '--proto-redir', '=https', '--max-time', '300',
                        '--max-filesize', str(size), '--output', str(archive), url], check=True)
        verify_archive(archive)


if __name__ == '__main__':
    verify()
