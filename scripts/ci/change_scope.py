#!/usr/bin/env python3
"""Select the production drills and the area-specific jobs a pull request must run."""
import argparse
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess

ROOT = Path(__file__).resolve().parents[2]
OID = re.compile(r'[0-9a-f]{40}')
SCOPES = ('chd', 'packaged', 'console', 'native')
# Image builds, the Compose model and the CI machinery itself feed every scope.
SHARED = ('.github/workflows/', 'scripts/ci/', 'scripts/validation/')
SHARED_FILES = {'Dockerfile', '.dockerignore', 'compose.yaml'}
PACKAGED = ('deploy/', 'scripts/deployment/', 'scripts/release/', 'scripts/backup/', 'scripts/security/',
            'scripts/containers/', 'src/Romd.Persistence/Migrations/')
# The independently required advisory gate covers these source-only inputs.
# Shared policy and image/SBOM scanner inputs still select the packaged drill.
SOURCE_ADVISORY_ONLY = {
    'scripts/security/advisory_exceptions.py',
    'scripts/security/source-advisory-exceptions.json',
    'scripts/security/source_advisories.py',
    'scripts/security/test_advisory_exceptions.py',
    'scripts/security/test_javascript_advisories.py',
    'scripts/security/test_source_advisories.py',
}
CHD = ('native/', 'scripts/e2e/')
CHD_INGRESS_TEMPLATES = {
    'deploy/ingress/templates/default.conf.template',
    'deploy/examples/https/templates/default.conf.template',
    'deploy/examples/cloudflare/templates/default.conf.template',
}
CHD_PROJECTS = ('Romd.Media', 'Moonlark.')
# The console job also reads the shared brand kit and reference data, and runs their generators' checks.
CONSOLE = ('clients/romd_console/', 'brand/', 'reference-data/', 'scripts/presentation/',
           'tools/Romd.ReferenceData.Tool/')
# The native job builds libchdr and chdman in the image's build stages and tests the Moonlark projects.
NATIVE = ('native/', 'build/', 'scripts/native/', 'scripts/containers/')
NATIVE_FILES = {'.gitmodules', '.editorconfig', 'Directory.Packages.props', 'global.json'}
NATIVE_PROJECTS = 'Moonlark.'


def scopes(path):
    """The drills and area jobs one changed path requires on a pull request."""
    name = PurePosixPath(path)
    if name.is_absolute() or '..' in name.parts or not name.parts:
        return set(SCOPES)
    if path in SHARED_FILES or path.startswith(SHARED):
        return set(SCOPES)
    if path in SOURCE_ADVISORY_ONLY:
        return set()
    required = set()
    if path.startswith(PACKAGED):
        required.add('packaged')
    if (path.startswith(CHD) or path in CHD_INGRESS_TEMPLATES or 'chd' in path.lower()
            or any(part.startswith(CHD_PROJECTS) for part in name.parts)):
        required.add('chd')
    if path.startswith(CONSOLE):
        required.add('console')
    if (path.startswith(NATIVE) or path in NATIVE_FILES
            or any(part.startswith(NATIVE_PROJECTS) for part in name.parts)):
        required.add('native')
    return required


def required_scopes(event, paths):
    # Main and reusable invocations always run everything, so a pull request that skipped a scope is
    # still verified before any release: publication requires the successful main run for its commit.
    if event != 'pull_request' or not paths:
        return set(SCOPES)
    return set().union(*(scopes(path) for path in paths))


def changed_paths(root, base):
    if not OID.fullmatch(base):
        raise ValueError('PR scope requires a full base commit')
    subprocess.run(['git', 'merge-base', '--is-ancestor', base, 'HEAD'], cwd=root, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    data = subprocess.check_output(['git', 'diff', '--name-only', '--no-renames', '-z', base, 'HEAD'], cwd=root)
    # --no-renames includes both sides of a rename; deleting a relevant file cannot skip the drill.
    return [os.fsdecode(path) for path in data.split(b'\0') if path]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--event', default=os.environ.get('ROMD_CI_EVENT', ''))
    parser.add_argument('--base', default=os.environ.get('ROMD_CI_BASE', ''))
    args = parser.parse_args()
    paths = changed_paths(ROOT, args.base) if args.event == 'pull_request' else []
    required = required_scopes(args.event, paths)
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
            output.write(''.join(f'{scope}={str(scope in required).lower()}\n' for scope in SCOPES))
    print(json.dumps({**{f'{scope}Required': scope in required for scope in SCOPES},
                      'event': args.event, 'changedPaths': paths}))

if __name__ == '__main__':
    main()
