"""Run Ottercade against a fixture already published by the owning stack."""
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[2]
CONSOLE = ROOT / 'clients/romd_console'
STAGES = ('discovery', 'device authorization', 'device approval', 'device redemption', 'session refresh',
          'catalog search', 'title releases', 'release access', 'release manifest', 'download', 'fixture SHA-256')


def run_smoke(*, origin, address, port, ca_file, login, password, title, system_key, fixture_sha256):
    if not isinstance(fixture_sha256, str) or not re.fullmatch('[0-9a-f]{64}', fixture_sha256):
        raise ValueError('Ottercade smoke requires a fixture SHA-256')
    inputs = dict(origin=origin, connectAddress=address, connectPort=port, caFile=str(ca_file),
                  login=login, password=password, title=title, systemKey=system_key, sha256=fixture_sha256)
    try:
        result = subprocess.run(
            ['dart', '--packages=.dart_tool/package_config.json', 'tool/consumer_api_smoke.dart'],
            cwd=CONSOLE, input=json.dumps(inputs), text=True, capture_output=True, timeout=180, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RuntimeError(f'Ottercade smoke could not complete ({type(error).__name__})') from None
    if result.returncode:
        # Only echo fixed diagnostic stages. Arbitrary child output is private.
        for stage in STAGES:
            if result.stderr.strip() == f'Ottercade smoke failed during {stage}.':
                raise RuntimeError(f'Ottercade smoke failed during {stage}')
        raise RuntimeError(f'Ottercade smoke failed (exit {result.returncode})')
    if result.stdout.strip() != f'Ottercade smoke passed. Fixture SHA-256 {fixture_sha256}':
        raise RuntimeError('Ottercade smoke did not confirm the original fixture SHA-256')
    return fixture_sha256
