#!/usr/bin/env python3
"""Parse workflow security boundaries; actionlint checks expressions and shell."""
from itertools import product
from pathlib import Path
import re
import sys
import yaml
from change_scope import ALWAYS_JOBS, SCOPED_JOBS, job_condition
from network_probes import PROBES

ROOT = Path(__file__).resolve().parents[2]
NETWORK_SETUP = ('python3 scripts/ci/apt_install.py nginx\n'
                 'python3 scripts/ci/network_probes.py prepare "$RUNNER_TEMP/network-probes"\n')
NETWORK_VERIFY = "python3 scripts/ci/network_probes.py verify '${{ matrix.part }}' coverage/integration"
INTEGRATION_RUN = "python3 scripts/validation/run.py --ci --job integration --filter '${{ matrix.filter }}' --evidence-parent coverage/integration"


class UniqueLoader(yaml.SafeLoader):
    pass


def unique_map(loader, node, deep=False):
    result = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in result:
            raise ValueError('Duplicate workflow key')
        result[key] = loader.construct_object(value_node, deep=deep)
    return result


UniqueLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, unique_map)


def policy_errors(text, name):
    errors = []
    try:
        workflow = yaml.load(text, Loader=UniqueLoader)
        if not isinstance(workflow, dict):
            return [f'{name}: workflow must be a mapping']
        if workflow.get('permissions') != {'contents': 'read'}:
            errors.append(f'{name}: default permissions must be contents: read')
        # SafeLoader follows YAML1.1; GitHub's unquoted `on` becomes True.
        triggers = workflow.get('on', workflow.get(True, {}))
        if isinstance(triggers, str):
            triggers = [triggers]
        if 'pull_request_target' in triggers:
            errors.append(f'{name}: privileged contributor trigger')
        if name == 'dependencies.yml':
            if (not isinstance(triggers, dict) or not all(key in triggers for key in
                    ('pull_request', 'push', 'schedule', 'workflow_dispatch', 'workflow_call'))
                    or triggers.get('push', {}).get('branches') != ['main']
                    or triggers.get('schedule') != [{'cron': '23 6 * * *'}]):
                errors.append(f'{name}: source advisories must run for PRs, main, releases and the daily schedule')
            jobs = workflow.get('jobs', {})
            if set(jobs) != {'dependencies'}:
                errors.append(f'{name}: only the source advisory job may run on the schedule')
            else:
                job = jobs['dependencies']
                if ('if' in job or job.get('continue-on-error', False) is not False
                        or job.get('permissions', {'contents': 'read'}) != {'contents': 'read'}):
                    errors.append(f'{name}: source advisory job must run without elevated permissions')
                expected = 'python3 scripts/validation/run.py --ci --job dependencies --evidence-parent coverage/dependencies'
                if not any(step.get('run') == expected and 'if' not in step
                           and step.get('continue-on-error', False) is False for step in job.get('steps', [])):
                    errors.append(f'{name}: executable registered source advisory route missing')
                # The base comparison excuses advisories the base already has. Only a pull request may use it:
                # the gate step sets it from the event, in the default shell, and no other env block names it.
                base = {'ROMD_ADVISORY_BASE': "${{ github.event_name == 'pull_request' && 'HEAD^1' || '' }}"}
                if ('ROMD_ADVISORY_BASE' in workflow.get('env', {}) or 'ROMD_ADVISORY_BASE' in job.get('env', {})
                        or any((step.get('env') != base or 'shell' in step) if step.get('run') == expected
                               else 'ROMD_ADVISORY_BASE' in step.get('env', {}) for step in job.get('steps', []))):
                    errors.append(f'{name}: only a pull request run may compare advisories with its base')
                # HEAD^1 is the base only on the event's own revision: a pull request's merge commit and its parents.
                checkouts = [step.get('with') for step in job.get('steps', [])
                             if step.get('uses', '').startswith('actions/checkout@')]
                if checkouts != [{'persist-credentials': False, 'fetch-depth': 2}]:
                    errors.append(f'{name}: the advisory job must check out the event revision with its first parent')
        for job_name, job in workflow.get('jobs', {}).items():
            runner = job.get('runs-on', [])
            if 'uses' not in job and 'runs-on' in job and runner not in ('ubuntu-24.04', ['ubuntu-24.04']):
                errors.append(f'{name}/{job_name}: only the standard ubuntu-24.04 hosted runner is approved')
            if 'uses' in job and not job['uses'].startswith('./.github/workflows/'):
                errors.append(f'{name}/{job_name}: reusable workflows must use reviewed local runner policies')
            permissions = job.get('permissions', {})
            if not isinstance(permissions, dict):
                errors.append(f'{name}/{job_name}: use an explicit permission map')
                continue
            for permission, value in permissions.items():
                allowed = {'publish': {'contents', 'packages'}, 'publish-metadata': {'id-token', 'attestations'}, 'publish-complete': {'contents', 'packages'}}
                allowed_write = name == 'release.yml' and permission in allowed.get(job_name, set())
                allowed_write |= name == 'security-maintenance.yml' and job_name == 'codeql' and permission == 'security-events'
                if value not in ('read', 'none') and not (value == 'write' and allowed_write):
                    errors.append(f'{name}/{job_name}: unexpected {permission}: {value}')
            if job.get('secrets') == 'inherit':
                errors.append(f'{name}/{job_name}: inherited secrets are prohibited')
            uses = [job] if 'uses' in job else job.get('steps', [])
            for step in uses:
                use = step.get('uses')
                if not use:
                    continue
                if not use.startswith('./') and not re.fullmatch(r'[^@]+@[0-9a-f]{40}', use):
                    errors.append(f'{name}: action must use immutable commit: {use}')
                if use.startswith('actions/checkout@') and step.get('with', {}).get('persist-credentials') is not False:
                    errors.append(f'{name}: checkout must disable persisted credentials')
    except (yaml.YAMLError, ValueError, TypeError, AttributeError) as error:
        errors.append(f'{name}: unsupported or invalid workflow: {type(error).__name__}')
    return errors


def main():
    errors = [error for path in sorted((ROOT / '.github/workflows').glob('*.y*ml'))
              for error in policy_errors(path.read_text(), path.name) + concurrency_errors(path.read_text(), path.name)
              + gate_errors(path.read_text(), path.name) + environment_errors(path.read_text(), path.name)
              + release_gate_errors(path.read_text(), path.name) + early_errors(path.read_text(), path.name)
              + maintenance_errors(path.read_text(), path.name) + network_probe_errors(path.read_text(), path.name)
              + partition_errors(path.read_text(), path.name) + readiness_errors(path.read_text(), path.name)
              + browser_setup_errors(path.read_text(), path.name)]
    for error in errors:
        print(error, file=sys.stderr)
    return bool(errors)


def network_probe_errors(text, name):
    if name != 'ci.yml':
        return []
    try:
        job = yaml.load(text, Loader=UniqueLoader)['jobs']['integration']
        if (job.get('if') != job_condition('integration') or job.get('continue-on-error', False) is not False
                or sorted(part['part'] for part in job['strategy']['matrix']['include']) != sorted(PROBES)):
            return ['ci.yml/integration: every network-probe partition must be required exactly once']
        commands = [step.get('run') for step in job['steps']
                    if 'if' not in step and step.get('continue-on-error', False) is False]
        required = [NETWORK_SETUP, INTEGRATION_RUN, NETWORK_VERIFY]
        if (not all(command in commands for command in required)
                or [commands.index(command) for command in required] != sorted(commands.index(command) for command in required)):
            return ['ci.yml/integration: prepare tools, run tests and verify executed network probes in that order']
        upload = next(step for step in job['steps'] if step.get('name') == 'Upload integration coverage and hang diagnostics')
        if '!coverage/integration/**/integration.trx' not in upload.get('with', {}).get('path', '').splitlines():
            return ['ci.yml/integration: retain the small network receipt, not raw TRX transcripts']
        return []
    except (yaml.YAMLError, KeyError, ValueError, TypeError, AttributeError, StopIteration):
        return ['ci.yml: invalid network-probe routing']


TERM = re.compile(r'FullyQualifiedName(!?)~([\w.]+)')


def selects_every_test(filters):
    """Some filter matches whichever of the named fragments a test's qualified name contains."""
    parsed = []
    for text in filters:
        operator = '|' if '|' in text else '&'
        terms = [TERM.fullmatch(term) for term in text.split(operator)]
        if not all(terms):
            raise ValueError('Unsupported partition filter')
        parsed.append((any if operator == '|' else all, [(term[2], not term[1]) for term in terms]))
    fragments = sorted({fragment for _, terms in parsed for fragment, _ in terms})
    return all(any(combine(contained[fragment] == wanted for fragment, wanted in terms) for combine, terms in parsed)
               for values in product((False, True), repeat=len(fragments))
               for contained in [dict(zip(fragments, values))])


def partition_errors(text, name):
    """A partitioned suite's filters must not leave any test outside every part."""
    if name != 'ci.yml':
        return []
    try:
        jobs = yaml.load(text, Loader=UniqueLoader)['jobs']
        return [f'ci.yml/{job}: partition filters must select every test' for job in ('infrastructure', 'integration')
                if not selects_every_test([part['filter'] for part in jobs[job]['strategy']['matrix']['include']])]
    except (yaml.YAMLError, KeyError, ValueError, TypeError, AttributeError):
        return ['ci.yml: invalid test partition filters']


def concurrency_errors(text, name):
    try:
        concurrency = yaml.load(text, Loader=UniqueLoader).get('concurrency', {})
        if name in ('ci.yml', 'dependencies.yml'):
            prefix = 'ci' if name == 'ci.yml' else 'dependencies'
            expected = {'group': prefix + "-${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.run_id }}",
                        'cancel-in-progress': "${{ github.event_name == 'pull_request' }}"}
            if concurrency != expected:
                return [f'{name}: cancellation must be restricted to superseded pull-request runs']
        if name == 'release.yml' and concurrency != {'group': 'release-${{ github.ref }}', 'cancel-in-progress': False}:
            return ['release.yml: release publication must not be cancelled by concurrency']
    except (yaml.YAMLError, ValueError, TypeError, AttributeError):
        return [f'{name}: invalid concurrency configuration']
    return []


GATE_CHECK = 'python3 scripts/ci/change_scope.py --verify-gate'


def gate_errors(text, name):
    """ci.yml's one required status check must fail unless every other job succeeded."""
    if name != 'ci.yml':
        return []
    try:
        jobs = yaml.load(text, Loader=UniqueLoader).get('jobs', {})
        gate = jobs.get('ci-gate')
        if not isinstance(gate, dict):
            return ['ci.yml: ci-gate job is required for branch protection']
        errors = []
        if gate.get('name') != 'CI gate':
            errors.append('ci.yml/ci-gate: preserve the required CI gate check name')
        needs = gate.get('needs', [])
        if gate.get('if') != '${{ always() }}' or gate.get('continue-on-error', False) is not False:
            errors.append('ci.yml/ci-gate: must run with if: ${{ always() }} and without continue-on-error')
        if set([needs] if isinstance(needs, str) else needs) != set(jobs) - {'ci-gate'}:
            errors.append('ci.yml/ci-gate: needs must list every other CI job')
        if not any(step.get('env') == {'NEEDS': '${{ toJSON(needs) }}'} and step.get('run') == GATE_CHECK
                   and 'if' not in step and step.get('continue-on-error', False) is False
                   for step in gate.get('steps', [])):
            errors.append('ci.yml/ci-gate: missing the selection-aware check over toJSON(needs)')
        return errors
    except (yaml.YAMLError, ValueError, TypeError, AttributeError):
        return ['ci.yml: invalid ci-gate configuration']


def environment_errors(text, name):
    """The release publisher waits for the protected release Environment before writing anything."""
    if name != 'release.yml':
        return []
    try:
        environment = yaml.load(text, Loader=UniqueLoader).get('jobs', {}).get('publish', {}).get('environment')
        if environment not in ('release', {'name': 'release'}):
            return ['release.yml/publish: must use the protected release environment']
    except (yaml.YAMLError, ValueError, TypeError, AttributeError):
        return ['release.yml: invalid publish environment']
    return []


CANDIDATE_MODE = "${{ needs.preflight.outputs.mode == 'candidate' }}"
PROMOTE_MODE = "${{ needs.preflight.outputs.mode == 'promote' }}"
CI_STATUS = 'python3 scripts/release/ci_status.py --repository "$GITHUB_REPOSITORY" --revision "$SOURCE_REVISION"'
PROMOTION = 'python3 scripts/release/promotion.py'


def required_step(step, condition=None):
    """A gate step runs unconditionally, or only under one exact tested mode condition."""
    return ((step.get('if') == condition if condition else 'if' not in step)
            and step.get('continue-on-error', False) is False)


def release_gate_errors(text, name):
    """Publication requires green main CI, fresh advisories and a mode-exact build or promotion."""
    if name != 'release.yml':
        return []
    try:
        jobs = yaml.load(text, Loader=UniqueLoader).get('jobs', {})
        preflight = jobs.get('preflight', {})
        policy = next((step for step in preflight.get('steps', []) if step.get('id') == 'policy'), {})
        if ('if' in preflight or preflight.get('outputs', {}).get('mode') != '${{ steps.policy.outputs.mode }}'
                or preflight['outputs'].get('promoted-from') != '${{ steps.policy.outputs.promoted-from }}'
                or not required_step(policy) or not policy.get('run', '').startswith('python3 scripts/release/preflight.py ')):
            return ['release.yml/preflight: release mode must come from the tested source policy']
        if jobs.get('advisories') != {'needs': 'preflight', 'uses': './.github/workflows/dependencies.yml'}:
            return ['release.yml/advisories: must call the current revision workflow after preflight without bypasses']
        verify = jobs.get('verify', {})
        status = [step for step in verify.get('steps', []) if step.get('run') == CI_STATUS]
        if (verify.get('needs') != 'preflight' or 'if' in verify or 'uses' in verify
                or verify.get('continue-on-error', False) is not False
                or verify.get('env', {}).get('SOURCE_REVISION') != '${{ needs.preflight.outputs.revision }}'
                or len(status) != 1 or not required_step(status[0])):
            return ['release.yml/verify: must require successful main CI for the exact revision without bypasses']
        publish = jobs.get('publish', {})
        if (not {'preflight', 'verify', 'advisories'} <= set(publish.get('needs', []))
                or 'if' in publish or publish.get('continue-on-error', False) is not False):
            return ['release.yml/publish: must require successful preflight, CI and source advisories']
        steps = publish.get('steps', [])
        names = [step.get('name') for step in steps]
        required = ('Build and verify the exact candidate images', 'Rehearse the exact candidate before any public writes',
                    'Authenticate the publisher to GHCR', 'Publish immutable candidate images and assets without replacement')
        if any(label not in names for label in required) or [names.index(label) for label in required] != sorted(names.index(label) for label in required):
            return ['release.yml/publish: exact-image rehearsal must precede public authentication/publication']
        build, rehearsal, auth, publication = (steps[names.index(label)] for label in required)
        if (rehearsal.get('run') != 'python3 scripts/release/rehearsal.py --revision "$SOURCE_REVISION" --tag "$RELEASE_TAG" --output release-rehearsal'
                or '--rehearsal release-rehearsal/receipt.json' not in publication.get('run', '')
                or not all(required_step(step, CANDIDATE_MODE) for step in (build, rehearsal, publication))
                or not required_step(auth)):
            return ['release.yml/publish: rehearsal and its bound publication receipt cannot be bypassed']
        promotions = [index for index, step in enumerate(steps) if PROMOTION in step.get('run', '')]
        if (len(promotions) != 1 or promotions[0] < names.index(required[2])
                or not required_step(steps[promotions[0]], PROMOTE_MODE)):
            return ['release.yml/publish: promotion runs only in promote mode, after authentication']
        recheck = next((step for step in steps if 'scripts/release/preflight.py' in step.get('run', '')), {})
        if (not recheck or not required_step(recheck) or steps.index(recheck) > names.index(required[0])
                or '$RELEASE_MODE' not in recheck.get('run', '') or '$PROMOTED_FROM' not in recheck.get('run', '')):
            return ['release.yml/publish: the source policy and mode must be rechecked before any work']
        for step in steps[:names.index(required[1])]:
            if re.search(r'\bgh release\b|\bdocker push\b|scripts/release/(?:publication|promotion)\.py', step.get('run', '')):
                return ['release.yml/publish: public writes before rehearsal are prohibited']
        qualify = jobs.get('qualify', {})
        runtime = next((step for step in qualify.get('steps', [])
                        if step.get('name') == 'Qualify the downloaded deployment and prove browser failures block it'), {})
        if (not {'preflight', 'publish'} <= set(qualify.get('needs', [])) or 'if' in qualify or 'if' in runtime
                or runtime.get('continue-on-error', False) is not False
                or 'python3 scripts/release/suite.py "${args[@]}" --evidence-dir coverage/packaged' not in runtime.get('run', '')
                or '--rehearsal' in runtime.get('run', '')):
            return ['release.yml/qualify: published inputs require the full non-rehearsal packaged suite']
    except (yaml.YAMLError, ValueError, TypeError, AttributeError, KeyError):
        return ['release.yml: invalid publication gate']
    return []


DRILL_EXPORT = job_condition('production-drills')
DRILL_MATRIX = '${{ fromJSON(needs.source-checks.outputs.plan).drills }}'
CHD_CONDITION = "${{ matrix.drill == 'chd' }}"
PACKAGED_CONDITION = "${{ matrix.drill == 'packaged' }}"
DRILL_ARTIFACT = 'production-drill-images-${{ github.run_id }}'
BROWSER_MIRROR_SETUP = 'bash scripts/ci/use_ubuntu_https_archive.sh'
READINESS_MIRROR_SETUP = 'git show "$GITHUB_WORKFLOW_SHA:scripts/ci/use_ubuntu_https_archive.sh" | bash'
BROWSER_INSTALL = ('npm ci --ignore-scripts --prefix scripts/release/browser\n'
                   'scripts/release/browser/node_modules/.bin/playwright install --with-deps chromium')


def browser_setup_errors(text, name):
    routes = {
        'ci.yml': {'agent-infrastructure': None, 'production-drills': PACKAGED_CONDITION},
        'release.yml': {'publish': CANDIDATE_MODE, 'qualify': None},
        'release-readiness.yml': {'rehearse': None},
    }.get(name, {})
    if not routes:
        return []

    expected_setup = READINESS_MIRROR_SETUP if name == 'release-readiness.yml' else BROWSER_MIRROR_SETUP
    expected_shell = 'bash' if name == 'release-readiness.yml' else None
    errors = []
    try:
        jobs = yaml.load(text, Loader=UniqueLoader)['jobs']
        for job, condition in routes.items():
            steps = jobs[job]['steps']
            installs = [index for index, step in enumerate(steps) if step.get('run', '').strip() == BROWSER_INSTALL]
            if len(installs) != 1 or installs[0] == 0:
                errors.append(f'{name}/{job}: the locked Chromium install must follow the shared mirror setup')
                continue
            index = installs[0]
            setup, install = steps[index - 1:index + 1]
            if (setup.get('run') != expected_setup or setup.get('shell') != expected_shell
                    or not all(required_step(step, condition) for step in (setup, install))):
                errors.append(f'{name}/{job}: preserve the shared mirror setup and Chromium install guards')
    except (yaml.YAMLError, KeyError, TypeError, ValueError, AttributeError):
        return [f'{name}: invalid qualification browser setup']
    return errors


def production_drill_errors(build, drills):
    """The source smoke and both scope-bound consumers must use the same image build."""
    errors = []
    source_steps = {step.get('name'): step for step in build['steps']}
    smoke = source_steps['Build images and exercise production deployment']
    reclaim = source_steps['Reclaim disposable CI build cache']
    export = source_steps['Export the verified source drill images']
    upload = source_steps['Upload the production drill images']
    if (not required_step(smoke) or not smoke.get('run', '').startswith('python3 scripts/deployment/smoke.py --build --vfs')
            or not all(required_step(step, DRILL_EXPORT) for step in (reclaim, export, upload))
            or export.get('id') != 'images' or export.get('run') != 'bash scripts/ci/drill_images.sh save'
            or build.get('outputs') != {'image-ids': '${{ steps.images.outputs.image-ids }}'}
            or upload['with'].get('name') != DRILL_ARTIFACT or upload['with'].get('if-no-files-found') != 'error'
            or [build['steps'].index(step) for step in (smoke, reclaim, export, upload)]
            != sorted(build['steps'].index(step) for step in (smoke, reclaim, export, upload))):
        errors.append('ci.yml/production-compose: source smoke must precede the scope-bound image handoff')
    if (set(drills.get('needs', [])) != {'source-checks', 'production-compose'}
            or drills.get('if') != DRILL_EXPORT or drills.get('continue-on-error', False) is not False
            or drills.get('strategy') != {'fail-fast': False, 'matrix': {'drill': DRILL_MATRIX}}):
        errors.append('ci.yml/production-drills: both drill branches must depend on source smoke and report to the gate')
    steps = drills['steps']
    named = {step.get('name'): step for step in steps}
    download = named['Download the production drill images']
    load = named['Load and verify the production drill images']
    browser = named['Install the locked packaged rehearsal browser']
    packaged = named['Rehearse the extracted package before publication']
    chd = named['Synthetic PS2 DVD CHD end to end']
    node = next(step for step in steps if step.get('uses', '').startswith('actions/setup-node@'))
    ordered = (download, load, node, browser, packaged, chd)
    if (not all(required_step(step) for step in (download, load))
            or download['with'].get('name') != DRILL_ARTIFACT
            or load.get('run') != 'bash scripts/ci/drill_images.sh load'
            or load.get('env') != {'EXPECTED_IMAGE_IDS': '${{ needs.production-compose.outputs.image-ids }}'}
            or not all(required_step(step, PACKAGED_CONDITION) for step in (node, browser, packaged))
            or not packaged.get('run') or not required_step(chd, CHD_CONDITION) or not chd.get('run')
            or [steps.index(step) for step in ordered] != sorted(steps.index(step) for step in ordered)):
        errors.append('ci.yml/production-drills: verify the transferred images before running the selected checks')
    return errors


DIAGNOSTICS = ('${{ failure() }}', '${{ failure() || cancelled() }}')


def scoped_job_errors(jobs):
    errors = []
    if set(jobs) != set(ALWAYS_JOBS + SCOPED_JOBS) | {'ci-gate'}:
        errors.append('ci.yml: every job needs a selection policy')
    for name in (*ALWAYS_JOBS, *SCOPED_JOBS):
        job = jobs[name]
        expected = job_condition(name) if name in SCOPED_JOBS else None
        if job.get('if') != expected or job.get('continue-on-error', False) is not False:
            errors.append(f'ci.yml/{name}: preserve its required selection')
    for name in ('console', 'native'):
        for step in jobs[name]['steps']:
            if step.get('if') in DIAGNOSTICS and step.get('uses', '').startswith('actions/upload-artifact@'):
                continue
            if not required_step(step):
                errors.append(f'ci.yml/{name}: selected work must run')
    return errors


def early_errors(text, name):
    if name != 'ci.yml':
        return []
    try:
        jobs = yaml.load(text, Loader=UniqueLoader)['jobs']
        source = jobs['source-checks']
        errors = []
        if 'if' in source or source.get('continue-on-error', False) is not False:
            errors.append('ci.yml/source-checks: early checks cannot be optional')
        if source.get('outputs') != {'plan': '${{ steps.scope.outputs.plan }}'}:
            errors.append('ci.yml/source-checks: missing exact scope selection outputs')
        commands = {'.artifacts/ci-python/bin/python scripts/agents/check.py', 'python3 scripts/ci/change_scope.py',
                    'python3 scripts/ci/secret_scan.py --gitleaks "$RUNNER_TEMP/gitleaks/gitleaks"'}
        present = {step.get('run') for step in source.get('steps', [])
                   if 'if' not in step and step.get('continue-on-error', False) is False}
        if not commands <= present:
            errors.append('ci.yml/source-checks: scope selection, secret scanning and repository lint must execute')
        contract_guard = '${{ fromJSON(steps.scope.outputs.plan).contracts }}'
        for command in ('python3 scripts/ci/nuget_locks.py',
                        'python3 scripts/validation/run.py --ci --job source-checks --evidence-parent coverage/source-checks'):
            if not any(step.get('run') == command and required_step(step, contract_guard) for step in source['steps']):
                errors.append(f'ci.yml/source-checks: required contracts route missing for {command}')
        web_steps = jobs['web']['steps']
        publication_guard = '${{ fromJSON(needs.source-checks.outputs.plan).publication }}'
        web_checks = {f'python3 scripts/validation/run.py --ci --id web.{check} --evidence-parent coverage/web':
                      publication_guard if check.startswith('dolphin-') else None
                      for check in ('lint', 'dolphin-acquire', 'build', 'dolphin-verify', 'test')}
        checks = [step for step in web_steps if step.get('run') in web_checks]
        if ([step['run'] for step in checks] != list(web_checks)
                or any(not required_step(step, web_checks[step['run']]) for step in checks)
                or checks[-1].get('env') != {
                    'ROMD_WEB_PACKAGES': '${{ toJSON(fromJSON(needs.source-checks.outputs.plan).webPackages) }}'}):
            errors.append('ci.yml/web: lint and build before planned tests, acquiring and verifying Dolphin for publication')
        for command in ('python3 scripts/ci/frontend_assets.py --stage', 'dotnet build -c Release -m:1',
                        'python3 scripts/ci/frontend_assets.py'):
            if not any(step.get('run') == command and required_step(step, publication_guard)
                       for step in web_steps):
                errors.append(f'ci.yml/web: required publication step missing for {command}')
        if not any(step.get('id') == 'scope' and step.get('run') == 'python3 scripts/ci/change_scope.py'
                   for step in source.get('steps', [])):
            errors.append('ci.yml/source-checks: scope outputs must come from the tested scope selector')
        for job_name in ('console', 'native', 'native-artifact', 'backend', 'infrastructure', 'integration', 'web',
                         'production-compose'):
            needs = jobs[job_name].get('needs', [])
            if 'source-checks' not in ([needs] if isinstance(needs, str) else needs):
                errors.append(f'ci.yml/{job_name}: expensive work must wait for early checks')
        return (errors + production_drill_errors(jobs['production-compose'], jobs['production-drills'])
                + scoped_job_errors(jobs))
    except (yaml.YAMLError, KeyError, ValueError, TypeError, AttributeError, StopIteration):
        return ['ci.yml: invalid early verification or production drill routing']


def maintenance_errors(text, name):
    if name != 'security-maintenance.yml':
        return []
    try:
        workflow = yaml.load(text, Loader=UniqueLoader)
        triggers = workflow.get('on', workflow.get(True, {}))
        if (set(triggers) != {'schedule', 'workflow_dispatch'}
                or triggers['schedule'] != [{'cron': '47 6 * * 0'}]):
            return ['security-maintenance.yml: heavy security work is weekly/manual only']
        if set(workflow['jobs']) != {'secrets', 'codeql', 'native-fuzz'}:
            return ['security-maintenance.yml: unexpected maintenance jobs']
        codeql = workflow['jobs']['codeql']
        if (codeql.get('permissions') != {'contents': 'read', 'security-events': 'write'}
                or codeql['strategy']['matrix']['language'] != ['csharp', 'javascript-typescript', 'python', 'actions']):
            return ['security-maintenance.yml: preserve the explicit CodeQL scope and limited SARIF permission']
        if any(job.get('continue-on-error', False) is not False for job in workflow['jobs'].values()):
            return ['security-maintenance.yml: maintenance failures must remain visible']
        build = ('dotnet clean Romd.sln -c Release -m:1\n'
                 'dotnet build Romd.sln -c Release -m:1 -p:SkipMissingFrontendWarning=true\n')
        if not any(step.get('run') == build and step.get('if') == "${{ matrix.language == 'csharp' }}"
                   and step.get('continue-on-error', False) is False for step in codeql['steps']):
            return ['security-maintenance.yml: C# must clean once before the complete serial solution build']
        def runs(job, command):
            return any(step.get('run') == command and 'if' not in step
                       and step.get('continue-on-error', False) is False for step in job['steps'])
        if not runs(workflow['jobs']['secrets'], 'python3 scripts/ci/secret_scan.py --full'):
            return ['security-maintenance.yml: full-history secret scan must execute']
        native = workflow['jobs']['native-fuzz']
        seconds = "${{ github.event_name == 'schedule' && '1800' || inputs.fuzz_seconds || '60' }}"
        if (not runs(native, 'scripts/native/build.sh test-inputs')
                or not runs(native, 'scripts/native/fuzz.sh gate "$ROMD_FUZZ_SECONDS"')
                or native['env']['ROMD_FUZZ_SECONDS'] != seconds
                or triggers['workflow_dispatch']['inputs']['fuzz_seconds']['options'] != ['60', '1800']):
            return ['security-maintenance.yml: retain pinned inputs and the weekly full/manual smoke fuzz gate']
        for action in ('init', 'analyze'):
            if not any(step.get('uses', '').startswith('github/codeql-action/' + action + '@')
                       and 'if' not in step and step.get('continue-on-error', False) is False
                       for step in codeql['steps']):
                return ['security-maintenance.yml: CodeQL initialization and analysis must execute']
    except (yaml.YAMLError, KeyError, ValueError, TypeError, AttributeError):
        return ['security-maintenance.yml: invalid maintenance policy']
    return []


def readiness_errors(text, name):
    """The no-publication rehearsal must stay executable and fail closed."""
    if name != 'release-readiness.yml':
        return []
    try:
        workflow = yaml.load(text, Loader=UniqueLoader)
        triggers = workflow.get('on', workflow.get(True, {}))
        if (set(triggers) != {'workflow_dispatch', 'schedule', 'pull_request'}
                or triggers['schedule'] != [{'cron': '17 6 * * *'}]
                or not {'.github/workflows/release-readiness.yml', 'scripts/release/readiness.py',
                        'scripts/release/test_readiness.py'} <= set(triggers['pull_request']['paths'])
                or set(triggers['workflow_dispatch']['inputs']) != {'revision', 'version'}):
            return ['release-readiness.yml: preserve daily, manual and changed-entry-point rehearsal coverage']
        if set(workflow['jobs']) != {'rehearse'}:
            return ['release-readiness.yml: only the disposable rehearsal job may run']
        job = workflow['jobs']['rehearse']
        if ('if' in job or job.get('continue-on-error', False) is not False
                or job.get('permissions', {'contents': 'read'}) != {'contents': 'read'}
                or job.get('env') != {'SOURCE_REVISION': '${{ inputs.revision || github.sha }}',
                                      'INTENDED_VERSION': '${{ inputs.version }}'}
                or workflow.get('concurrency', {}).get('cancel-in-progress') is not False):
            return ['release-readiness.yml: require the selected source without bypasses, secrets or cancellation']
        command = ('python3 scripts/release/readiness.py --revision "$SOURCE_REVISION" '
                   '--tag "$INTENDED_VERSION" --output "$RUNNER_TEMP/release-readiness"')
        steps = job['steps']
        if not any(step.get('run') == command and 'if' not in step
                   and step.get('continue-on-error', False) is False for step in steps):
            return ['release-readiness.yml: the complete common readiness command must execute']
        checkout = next(step for step in steps if step.get('uses', '').startswith('actions/checkout@'))
        if (checkout.get('with', {}).get('ref') != '${{ inputs.revision || github.sha }}'
                or checkout['with'].get('fetch-depth') != 0):
            return ['release-readiness.yml: checkout must match the full selected source revision']
        if ('secrets.' in text or any(re.search(r'\bgh release\b|\bdocker (?:login|push)\b|scripts/release/publication.py',
                                              step.get('run', '')) for step in steps)):
            return ['release-readiness.yml: public writes and publication credentials are prohibited']
        upload = next(step for step in steps if step.get('uses', '').startswith('actions/upload-artifact@'))
        if (upload.get('if') != '${{ always() }}' or upload.get('with', {}).get('retention-days') != 7
                or upload['with'].get('path') != '${{ runner.temp }}/release-readiness/'
                or upload['with'].get('if-no-files-found') != 'error'):
            return ['release-readiness.yml: retain bounded sanitized failure and success evidence']
    except (yaml.YAMLError, KeyError, ValueError, TypeError, AttributeError, StopIteration):
        return ['release-readiness.yml: invalid rehearsal routing']
    return []


if __name__ == '__main__':
    sys.exit(main())
