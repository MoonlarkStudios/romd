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
            'scripts/containers/', 'src/Romd.Persistence/Migrations/', 'web/tools/emulatorjs/',
            'web/packages/romd-player-app/dolphinPackage.ts')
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


# These shipped web assets have explicit owners. A UI component named ChdBadge
# does not consume the native encoder's build or its end-to-end drill.
WEB_SOURCE_PACKAGES = ('romd-admin-app', 'romd-consumer-app', 'romd-consumer-ui',
                       'romd-player-app', 'romd-player-protocol')
WEB_SOURCE = re.compile(
    rf'web/packages/(?:{"|".join(WEB_SOURCE_PACKAGES)})/(?:src|tests)/.+\.(?:ts|tsx|css)$')
WEB_PUBLICATION = re.compile(
    r'web/packages/romd-(?:admin-app|consumer-app|player-app)/'
    r'(?:index\.html|src/main\.tsx?|vite\.config\.ts|tsconfig\.json|public/.+)'
    r'|web/packages/romd-player-app/src/(?:dolphin|dolphinRuntime|bridge|config)\.ts')
WEB_DOC = re.compile(r'docs/(?:features|architecture)/[^/]+\.md$')
HOST_INPUTS = {'web/packages/romd-admin-app/src/routes.tsx'}


def scopes(path):
    """The drills and area jobs one changed path requires on a pull request."""
    name = PurePosixPath(path)
    if name.is_absolute() or '..' in name.parts or not name.parts:
        return set(SCOPES)
    if path in SHARED_FILES or path.startswith(SHARED):
        return set(SCOPES)
    if path in SOURCE_ADVISORY_ONLY or WEB_SOURCE.fullmatch(path) or WEB_PUBLICATION.fullmatch(path):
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


SYSTEM_JOBS = ('agent-infrastructure', 'native-artifact', 'backend', 'infrastructure',
               'integration', 'production-compose')
ALWAYS_JOBS = ('source-checks', 'web')
SCOPED_JOBS = (*SYSTEM_JOBS, 'native', 'console', 'production-drills')


def job_condition(job):
    return "${{ fromJSON(needs.source-checks.outputs.plan).jobs['%s'] }}" % job


def plan(event, paths):
    required = required_scopes(event, paths)
    publication = any(WEB_PUBLICATION.fullmatch(path) for path in paths)
    web_only = (event == 'pull_request' and not required
                and (publication or any(WEB_SOURCE.fullmatch(path) for path in paths))
                and all((WEB_SOURCE.fullmatch(path) or WEB_PUBLICATION.fullmatch(path) or WEB_DOC.fullmatch(path))
                        and path not in HOST_INPUTS for path in paths))
    drills = [scope for scope in ('packaged', 'chd') if scope in required]
    jobs = {job: True for job in ALWAYS_JOBS}
    jobs.update({job: not web_only for job in SYSTEM_JOBS})
    jobs['production-compose'] = publication or not web_only
    jobs.update(console='console' in required, native='native' in required)
    jobs['production-drills'] = bool(drills)
    # Directory filters let pnpm resolve current package names and transitive dependents.
    packages = None
    if web_only and not publication:
        packages = sorted({PurePosixPath(path).parts[2] for path in paths if WEB_SOURCE.fullmatch(path)})
    return {'jobs': jobs, 'drills': drills, 'contracts': not web_only,
            'publication': jobs['production-compose'], 'webPackages': packages}


def verify_gate(needs, event):
    selection = json.loads(needs['source-checks']['outputs']['plan'])
    jobs, drills = selection['jobs'], selection['drills']
    if (set(jobs) != set(needs) or set(jobs) != set(ALWAYS_JOBS + SCOPED_JOBS)
            or any(type(value) is not bool for value in (*jobs.values(), selection['contracts'], selection['publication']))
            or selection['publication'] != jobs['production-compose']
            or any(jobs[job] != selection['contracts'] for job in SYSTEM_JOBS if job != 'production-compose')
            or (selection['contracts'] and not selection['publication'])
            or (not selection['contracts'] and any(jobs[job] for job in ('console', 'native', 'production-drills')))
            or not all(jobs[job] for job in ALWAYS_JOBS)
            or drills not in ([], ['packaged'], ['chd'], ['packaged', 'chd'])
            or jobs['production-drills'] != bool(drills)
            or (drills and not jobs['production-compose'])
            or (event != 'pull_request' and (not all(jobs.values()) or len(drills) != 2 or not selection['contracts']))):
        raise ValueError('Invalid CI job selection')
    packages = selection['webPackages']
    if not selection['contracts'] and not selection['publication']:
        if (not isinstance(packages, list) or not packages
                or any(name not in WEB_SOURCE_PACKAGES for name in packages)
                or len(set(packages)) != len(packages)):
            raise ValueError('Invalid CI web package selection')
    elif packages is not None:
        raise ValueError('Full CI web test coverage required')
    errors = []
    for job, selected in jobs.items():
        expected = 'success' if selected else 'skipped'
        actual = needs[job]['result']
        print(f'{job}: {actual} (expected {expected})')
        if actual != expected:
            errors.append(job)
    if errors:
        raise ValueError('Unexpected CI results: ' + ', '.join(errors))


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
    parser.add_argument('--verify-gate', action='store_true')
    args = parser.parse_args()
    if args.verify_gate:
        verify_gate(json.loads(os.environ['NEEDS']), os.environ['GITHUB_EVENT_NAME'])
        return
    paths = changed_paths(ROOT, args.base) if args.event == 'pull_request' else []
    selection = plan(args.event, paths)
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
            print('plan=' + json.dumps(selection, separators=(',', ':')), file=output)
    print(json.dumps({'event': args.event, 'changedPaths': paths, **selection}))


if __name__ == '__main__':
    main()
