"""Prepare and verify the independently pinned Ottercade smoke client."""
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

from ottercade_smoke import run_smoke

PIN_FILE = Path(__file__).with_name('ottercade-client.json')


def read_pin():
    pin = json.loads(PIN_FILE.read_text())
    path = PurePosixPath(pin['clientPath'])
    if (not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', pin['repository'])
            or not re.fullmatch('[0-9a-f]{40}', pin['commit'])
            or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', pin['flutterVersion'])
            or path.is_absolute() or '..' in path.parts or '\\' in pin['clientPath']):
        raise ValueError('Invalid Ottercade client pin')
    return pin


def verify_client(client_dir, expected_commit):
    result = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=client_dir, text=True,
                            capture_output=True, check=False)
    if result.returncode or result.stdout.strip() != expected_commit:
        raise RuntimeError('Ottercade checkout does not match the pinned client commit')
    status = subprocess.run(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=client_dir, text=True,
                            capture_output=True, check=False)
    if status.returncode or status.stdout.strip():
        raise RuntimeError('Ottercade qualification requires a clean client checkout')


def checkout_path(pin):
    checkout = os.environ.get('OTTERCADE_PROBE_CHECKOUT')
    if not checkout:
        raise ValueError('Set OTTERCADE_PROBE_CHECKOUT to a dedicated client checkout path')
    root = Path(checkout).resolve()
    return root, root / pin['clientPath']


def run_pinned_smoke(**inputs):
    pin = read_pin()
    _, client_dir = checkout_path(pin)
    verify_client(client_dir, pin['commit'])
    return pin['commit'], run_smoke(client_dir=client_dir, **inputs)


def prepare():
    pin = read_pin()
    root, client_dir = checkout_path(pin)
    root.mkdir(parents=True, exist_ok=False)
    subprocess.run(['git', 'init', '--quiet'], cwd=root, check=True)
    subprocess.run(['git', 'fetch', '--quiet', '--depth=1', '--no-tags',
                    'https://github.com/' + pin['repository'] + '.git', pin['commit']], cwd=root, check=True)
    subprocess.run(['git', 'checkout', '--quiet', '--detach', 'FETCH_HEAD'], cwd=root, check=True)
    actual = json.loads(subprocess.check_output(['flutter', '--version', '--machine'], cwd=client_dir, text=True))
    if actual.get('frameworkVersion') != pin['flutterVersion']:
        raise RuntimeError('Flutter version does not match the Ottercade probe pin')
    subprocess.run(['flutter', 'pub', 'get', '--enforce-lockfile'], cwd=client_dir, check=True)
    verify_client(client_dir, pin['commit'])


if __name__ == '__main__':
    try:
        prepare()
    except (OSError, ValueError, RuntimeError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(f'Ottercade client setup failed: {error}')
