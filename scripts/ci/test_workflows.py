from pathlib import Path
from change_scope import job_condition
import unittest
import yaml
from lint_workflows import (
    BROWSER_INSTALL, BROWSER_MIRROR_SETUP, GATE_CHECK, NETWORK_SETUP, NETWORK_VERIFY, READINESS_MIRROR_SETUP,
    browser_setup_errors, concurrency_errors, early_errors, environment_errors, gate_errors, maintenance_errors,
    network_probe_errors, partition_errors, policy_errors, release_gate_errors,
)

HEADER = 'permissions:\n  contents: read\njobs:\n  test:\n    steps:\n'


class WorkflowPolicyTests(unittest.TestCase):
    def test_browser_install_requires_the_shared_mirror_setup_with_the_same_guard(self):
        workflow_root = Path(__file__).resolve().parents[2] / '.github/workflows'
        for name, count in (('ci.yml', 2), ('release.yml', 2), ('release-readiness.yml', 1)):
            text = (workflow_root / name).read_text()
            self.assertEqual([], browser_setup_errors(text, name))
            workflow = yaml.safe_load(text)
            installs = 0
            for job in workflow['jobs'].values():
                steps = job.get('steps', [])
                for index, install in enumerate(steps):
                    if install.get('run', '').strip() != BROWSER_INSTALL:
                        continue
                    installs += 1
                    setup = steps[index - 1]
                    for field, value in (('run', 'echo skipped'), ('if', False), ('continue-on-error', True)):
                        with self.subTest(workflow=name, step=install['name'], field=field):
                            steps[index - 1] = setup | {field: value}
                            self.assertTrue(browser_setup_errors(yaml.safe_dump(workflow), name))
                    steps[index - 1] = setup
            self.assertEqual(count, installs)
        text = (workflow_root / 'release-readiness.yml').read_text()
        self.assertTrue(browser_setup_errors(text.replace(READINESS_MIRROR_SETUP, BROWSER_MIRROR_SETUP),
                                             'release-readiness.yml'))

    def test_network_probes_cannot_be_silently_skipped_or_verified_before_execution(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/ci.yml').read_text()
        self.assertEqual([], network_probe_errors(text, 'ci.yml'))
        for changed in (text.replace('python3 scripts/ci/network_probes.py prepare', 'echo skipped'),
                        text.replace(NETWORK_VERIFY, 'echo skipped'),
                        text.replace('      - name: Prepare verified loopback network probe tools\n',
                                     '      - name: Prepare verified loopback network probe tools\n        if: false\n'),
                        text.replace('      - name: Require executed nginx and rclone protocol probes\n',
                                     '      - name: Require executed nginx and rclone protocol probes\n        continue-on-error: true\n'),
                        text.replace(job_condition('integration'), '${{ false }}'),
                        text.replace('          - part: hosting\n', '          - part: renamed\n'),
                        text.replace('            !coverage/integration/**/integration.trx\n', '')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(network_probe_errors(changed, 'ci.yml'))
        workflow = yaml.safe_load(text)
        steps = workflow['jobs']['integration']['steps']
        prepare = next(i for i, step in enumerate(steps) if step.get('run') == NETWORK_SETUP)
        verify = next(i for i, step in enumerate(steps) if step.get('run') == NETWORK_VERIFY)
        steps[prepare], steps[verify] = steps[verify], steps[prepare]
        self.assertTrue(network_probe_errors(yaml.safe_dump(workflow), 'ci.yml'))

    def test_partition_filters_cannot_leave_a_test_outside_every_part(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/ci.yml').read_text()
        self.assertEqual([], partition_errors(text, 'ci.yml'))
        self.assertEqual([], partition_errors(text, 'release.yml'))
        for changed in (text.replace('|FullyQualifiedName~Romd.Infrastructure.Tests.ReferenceData.', ''),
                        text.replace('FullyQualifiedName~Romd.Infrastructure.Tests.Persistence.',
                                     'FullyQualifiedName~Romd.Infrastructure.Tests.Jobs.'),
                        text.replace('|FullyQualifiedName~Romd.Hosting.IntegrationTests.Endpoints.D', ''),
                        text.replace('            filter: FullyQualifiedName!~Romd.Hosting.IntegrationTests.Endpoints.\n',
                                     '            filter: FullyQualifiedName~Romd.Hosting.IntegrationTests.Hosting.\n'),
                        text.replace('FullyQualifiedName~Romd.Infrastructure.Tests.Storage.',
                                     'Category=Storage|FullyQualifiedName~Romd.Infrastructure.Tests.Storage.')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(partition_errors(changed, 'ci.yml'))

    def test_early_checks_and_expensive_chd_conditions_cannot_be_bypassed(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/ci.yml').read_text()
        self.assertEqual([], early_errors(text, 'ci.yml'))
        for changed in (text.replace('    needs: source-checks\n', ''),
                        text.replace('  source-checks:\n', '  source-checks:\n    if: false\n'),
                        text.replace('python3 scripts/ci/secret_scan.py --gitleaks', 'echo skipped --gitleaks'),
                        text.replace('run: python3 scripts/ci/change_scope.py', 'run: echo chd=false'),
                        text.replace("matrix.drill == 'chd'", "matrix.drill == 'other'"),
                        text.replace("matrix.drill == 'packaged'", "matrix.drill == 'other'"),
                        text.replace('drill: ${{ fromJSON(needs.source-checks.outputs.plan).drills }}', 'drill: [packaged]'),
                        text.replace('needs: [source-checks, production-compose]', 'needs: [source-checks]'),
                        text.replace('production-drill-images-${{ github.run_id }}', 'other-images', 1),
                        text.replace('bash scripts/ci/drill_images.sh load', 'echo skipped'),
                        text.replace('python3 scripts/ci/nuget_locks.py', 'echo locks'),
                        text.replace('plan: ${{ steps.scope.outputs.plan }}', 'plan: true'),
                        text.replace(job_condition('console'), job_condition('native')),
                        text.replace(job_condition('backend'), '${{ true }}'),
                        text.replace('run: scripts/native/build.sh test-inputs',
                                     'if: ${{ false }}\n        run: scripts/native/build.sh test-inputs'),
                        text.replace('run: python3 scripts/ci/apt_install.py ripgrep',
                                     'if: ${{ failure() }}\n        run: python3 scripts/ci/apt_install.py ripgrep'),
                        text.replace('--job source-checks --evidence-parent', '--job backend --evidence-parent')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(early_errors(changed, 'ci.yml'))
        for label in ('Build images and exercise production deployment', 'Export the verified source drill images',
                      'Load and verify the production drill images', 'Rehearse the extracted package before publication',
                      'Install the locked packaged rehearsal browser', 'Synthetic PS2 DVD CHD end to end'):
            for control in ('        if: false\n', '        continue-on-error: true\n'):
                changed = text.replace(f'      - name: {label}\n', f'      - name: {label}\n' + control)
                self.assertTrue(early_errors(changed, 'ci.yml'))

    def test_web_tests_require_the_current_build_and_exact_project_selection(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/ci.yml').read_text()
        workflow = yaml.safe_load(text)
        steps = workflow['jobs']['web']['steps']
        build = next(i for i, step in enumerate(steps) if step.get('name') == 'Build the web workspace')
        test = next(i for i, step in enumerate(steps) if step.get('name') == 'Test the web workspace')
        for check in ('web.dolphin-acquire', 'web.dolphin-verify'):
            with self.subTest(check=check):
                command = f'--id {check} --evidence-parent'
                self.assertTrue(early_errors(text.replace(command, '--id web.build --evidence-parent'), 'ci.yml'))
        steps[test], steps[build] = steps[build], steps[test]
        self.assertTrue(early_errors(yaml.safe_dump(workflow), 'ci.yml'))
        self.assertTrue(early_errors(text.replace('outputs.plan).webPackages', 'outputs.plan).drills'), 'ci.yml'))

    def test_maintenance_is_scheduled_or_manual_with_only_sarif_write_access(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/security-maintenance.yml').read_text()
        self.assertEqual([], policy_errors(text, 'security-maintenance.yml'))
        self.assertEqual([], maintenance_errors(text, 'security-maintenance.yml'))
        for changed in (text.replace('  schedule:', '  pull_request:\n  schedule:'),
                        text.replace('47 6 * * 0', '47 6 * * *'),
                        text.replace('security-events: write', 'contents: write'),
                        text.replace('  codeql:\n', '  codeql:\n    continue-on-error: true\n'),
                        text.replace('csharp, javascript-typescript, python, actions', 'csharp'),
                        text.replace('scripts/ci/secret_scan.py --full', 'scripts/ci/secret_scan.py'),
                        text.replace('scripts/native/fuzz.sh gate', 'echo gate'),
                        text.replace("&& '1800'", "&& '60'"),
                        text.replace(' -m:1', ''),
                        text.replace('dotnet build Romd.sln', 'dotnet restore Romd.sln'),
                        text.replace('dotnet clean Romd.sln -c Release -m:1\n', ''),
                        text.replace('github/codeql-action/analyze@', 'github/codeql-action/autobuild@')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(maintenance_errors(changed, 'security-maintenance.yml'))
        self.assertTrue(policy_errors(text.replace('security-events: write', 'packages: write'), 'security-maintenance.yml'))
        self.assertTrue(policy_errors(text, 'other.yml'))

    def test_dependency_gate_runs_on_pr_main_and_schedule_without_publish_permissions(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/dependencies.yml').read_text()
        self.assertEqual([], policy_errors(text, 'dependencies.yml'))
        self.assertEqual([], concurrency_errors(text, 'dependencies.yml'))
        gate = '        run: python3 scripts/validation/run.py'
        gate_env = text[text.index('        env:\n          # Set only for a pull request'):text.index(gate)]
        for changed in (text.replace('  pull_request:\n', ''),
                        text.replace('  workflow_call:\n', ''),
                        text.replace("    - cron: '23 6 * * *'", "    - cron: '23 6 * * 1'"),
                        text.replace('  dependencies:\n', '  dependencies:\n    if: false\n'),
                        text.replace('  dependencies:\n', '  dependencies:\n    continue-on-error: true\n'),
                        text.replace('  dependencies:\n', '  dependencies:\n    permissions: {contents: write}\n'),
                        text.replace('  dependencies:\n', '  duplicate-ci:\n    uses: ./.github/workflows/ci.yml\n  dependencies:\n'),
                        text.replace('run: python3 scripts/validation/run.py', 'run: echo python3 scripts/validation/run.py'),
                        # Only a pull request may compare against its base; main, the schedule and a release block on everything.
                        text.replace("github.event_name == 'pull_request' && 'HEAD^1' || ''", "'HEAD^1'"),
                        text.replace("github.event_name == 'pull_request' && 'HEAD^1'", "github.event_name != 'schedule' && 'HEAD^1'"),
                        text.replace('      ROMD_CONTAINER_ENGINE: docker\n',
                                     '      ROMD_CONTAINER_ENGINE: docker\n      ROMD_ADVISORY_BASE: HEAD^1\n'),
                        # The gate step pins the variable itself, so nothing set earlier or by its shell can turn it on.
                        text.replace(gate_env, ''),
                        text.replace(gate_env, '').replace('          docker buildx version\n',
                                                           '          docker buildx version\n'
                                                           '          echo "ROMD_ADVISORY_BASE=HEAD" >> "$GITHUB_ENV"\n'),
                        text.replace(gate, '        shell: env ROMD_ADVISORY_BASE=HEAD bash -e {0}\n' + gate),
                        # HEAD^1 is the base only on the event's own merge commit, fetched with its parents.
                        text.replace('          fetch-depth: 2\n', ''),
                        text.replace('          fetch-depth: 2\n', '          fetch-depth: 2\n'
                                     '          ref: ${{ github.event.pull_request.head.sha || github.sha }}\n')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(policy_errors(changed, 'dependencies.yml'))
        self.assertTrue(concurrency_errors(text.replace('github.run_id', 'github.ref'), 'dependencies.yml'))

    def test_release_cannot_publish_without_same_revision_advisories(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/release.yml').read_text()
        self.assertEqual([], release_gate_errors(text, 'release.yml'))
        for changed in (text.replace(', advisories]', ']'),
                        text.replace('  advisories:\n', '  advisories:\n    if: false\n'),
                        text.replace('  advisories:\n', '  advisories:\n    continue-on-error: true\n'),
                        text.replace('./.github/workflows/dependencies.yml', 'owner/repo/.github/workflows/dependencies.yml@main'),
                        text.replace('  publish:\n', '  publish:\n    if: ${{ always() }}\n'),
                        text.replace('  verify:\n', '  verify:\n    if: false\n')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(release_gate_errors(changed, 'release.yml'))

    def test_release_requires_green_main_ci_for_the_exact_revision(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/release.yml').read_text()
        status = 'run: python3 scripts/release/ci_status.py --repository "$GITHUB_REPOSITORY" --revision "$SOURCE_REVISION"\n'
        step = '      - name: Require the allowed branch\'s completed CI for this exact commit\n'
        self.assertIn(status, text)
        self.assertIn(step, text)
        for changed in (text.replace(status, 'run: "true"\n'),
                        text.replace(status, status.replace('"$SOURCE_REVISION"', '"$GITHUB_SHA"')),
                        text.replace(step, step + '        continue-on-error: true\n'),
                        text.replace(step, step + '        if: ${{ false }}\n'),
                        text.replace('      SOURCE_REVISION: ${{ needs.preflight.outputs.revision }}\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\n        with:\n          persist-credentials: false\n      - name: Require',
                                     '      SOURCE_REVISION: ${{ github.sha }}\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\n        with:\n          persist-credentials: false\n      - name: Require'),
                        text.replace('  verify:\n', '  verify:\n    continue-on-error: true\n')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(release_gate_errors(changed, 'release.yml'))

    def test_build_and_promotion_run_only_under_their_exact_tested_mode(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/release.yml').read_text()
        candidate = "        if: ${{ needs.preflight.outputs.mode == 'candidate' }}\n"
        promote = "        if: ${{ needs.preflight.outputs.mode == 'promote' }}\n"
        rehearse = '      - name: Rehearse the exact candidate before any public writes\n'
        promotion = '      - name: Promote the qualified candidate\'s exact images and assets without rebuilding\n'
        self.assertIn(rehearse + candidate, text)
        self.assertIn(promotion + promote, text)
        for changed in (text.replace(rehearse + candidate, rehearse + promote),
                        text.replace(rehearse + candidate, rehearse + "        if: ${{ needs.preflight.outputs.mode != 'promote' }}\n"),
                        text.replace(promotion + promote, promotion + candidate),
                        text.replace(promotion + promote, promotion),
                        text.replace(promotion + promote, promotion + promote + '        continue-on-error: true\n'),
                        text.replace('      mode: ${{ steps.policy.outputs.mode }}\n', "      mode: candidate\n"),
                        text.replace('      promoted-from: ${{ steps.policy.outputs.promoted-from }}\n', '      promoted-from: v1.2.3-rc.1\n'),
                        text.replace("'.mode == $mode and (.promotedFrom // \"\") == $source'", "'true'").replace('$RELEASE_MODE', 'x').replace('$PROMOTED_FROM', 'y')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(release_gate_errors(changed, 'release.yml'))
        workflow = yaml.safe_load(text)
        steps = workflow['jobs']['publish']['steps']
        promoted = next(i for i, step in enumerate(steps) if 'scripts/release/promotion.py' in step.get('run', ''))
        auth = next(i for i, step in enumerate(steps) if step.get('name') == 'Authenticate the publisher to GHCR')
        steps.insert(auth, steps.pop(promoted))
        self.assertTrue(release_gate_errors(yaml.safe_dump(workflow), 'release.yml'))

    def test_packaged_rehearsal_and_public_runtime_gate_cannot_be_bypassed(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/release.yml').read_text()
        for changed in (text.replace('--rehearsal release-rehearsal/receipt.json', ''),
                        text.replace('run: python3 scripts/release/rehearsal.py', 'run: echo rehearsal.py'),
                        text.replace('      - name: Rehearse the exact candidate before any public writes\n',
                                     '      - name: Rehearse the exact candidate before any public writes\n        if: false\n'),
                        text.replace('      - name: Rehearse the exact candidate before any public writes\n',
                                     '      - name: Rehearse the exact candidate before any public writes\n        continue-on-error: true\n'),
                        text.replace('python3 scripts/release/suite.py "${args[@]}"',
                                     'python3 scripts/release/suite.py --rehearsal "${args[@]}"')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(release_gate_errors(changed, 'release.yml'))
        workflow = yaml.safe_load(text)
        steps = workflow['jobs']['publish']['steps']
        rehearsal = next(i for i, step in enumerate(steps) if step.get('run', '').startswith('python3 scripts/release/rehearsal.py'))
        auth = next(i for i, step in enumerate(steps) if step.get('name') == 'Authenticate the publisher to GHCR')
        steps[rehearsal], steps[auth] = steps[auth], steps[rehearsal]
        self.assertTrue(release_gate_errors(yaml.safe_dump(workflow), 'release.yml'))

    def test_pr_cancellation_cannot_cancel_release_or_other_workflow_invocations(self):
        ci = ("concurrency:\n  group: ci-${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.run_id }}\n"
              "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\n")
        self.assertEqual([], concurrency_errors(ci, 'ci.yml'))
        for unsafe in (ci.replace("${{ github.event_name == 'pull_request' }}", 'true'),
                       ci.replace('github.run_id', 'github.ref')):
            self.assertTrue(concurrency_errors(unsafe, 'ci.yml'))
        release = 'concurrency: {group: "release-${{ github.ref }}", cancel-in-progress: false}\n'
        self.assertEqual([], concurrency_errors(release, 'release.yml'))
        self.assertTrue(concurrency_errors(release.replace('false', 'true'), 'release.yml'))

    def test_ci_gate_requires_every_job_to_succeed(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/ci.yml').read_text()
        self.assertEqual([], gate_errors(text, 'ci.yml'))
        self.assertEqual([], gate_errors(text.replace('ci-gate', 'other-name'), 'release.yml'))
        for changed in (text.replace('  ci-gate:\n', '  renamed-gate:\n'),
                        text.replace('    if: ${{ always() }}\n', "    if: ${{ !cancelled() }}\n"),
                        text.replace('    if: ${{ always() }}\n', '    if: ${{ always() }}\n    continue-on-error: true\n'),
                        text.replace(', production-drills]', ']'),
                        text.replace('needs: [', 'needs: [missing-job, '),
                        text.replace('    name: CI gate', '    name: Other check'),
                        text.replace(GATE_CHECK, 'true'),
                        text.replace('${{ toJSON(needs) }}', '${{ toJSON(needs.web) }}'),
                        text.replace('  ci-gate:\n', '  extra:\n    runs-on: ubuntu-24.04\n    steps: []\n  ci-gate:\n')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(gate_errors(changed, 'ci.yml'))

    def test_publisher_waits_for_the_release_environment(self):
        text = (Path(__file__).resolve().parents[2] / '.github/workflows/release.yml').read_text()
        self.assertEqual([], environment_errors(text, 'release.yml'))
        self.assertEqual([], environment_errors(text.replace('    environment: release\n', ''), 'ci.yml'))
        mapped = text.replace('    environment: release\n', '    environment:\n      name: release\n')
        self.assertEqual([], environment_errors(mapped, 'release.yml'))
        for changed in (text.replace('    environment: release\n', ''),
                        text.replace('    environment: release\n', '    environment: staging\n'),
                        text.replace('    environment: release\n', '    environment:\n      name: other\n')):
            with self.subTest(changed=changed):
                self.assertNotEqual(text, changed)
                self.assertTrue(environment_errors(changed, 'release.yml'))

    def test_runner_images_are_pinned(self):
        def workflow(runner):
            return HEADER.replace('    steps:\n', f'    runs-on: {runner}\n    steps:\n') + '      - run: "true"\n'

        for runner in ('ubuntu-24.04', '[ubuntu-24.04]'):
            self.assertEqual([], policy_errors(workflow(runner), 'ci.yml'))
        for runner in ('ubuntu-latest', 'macos-latest', '[self-hosted, ubuntu-latest]', 'self-hosted',
                       '[self-hosted, linux]', 'ubuntu-24.04-16core', '{group: internal}', '${{ matrix.runner }}'):
            with self.subTest(runner=runner):
                self.assertTrue(policy_errors(workflow(runner), 'ci.yml'))

    def test_immutable_actions_and_local_workflows(self):
        self.assertEqual([], policy_errors(HEADER + '      - uses: a/b@' + 'a' * 40, 'ci.yml'))
        self.assertEqual([], policy_errors(HEADER + '      - uses: ./.github/workflows/ci.yml', 'ci.yml'))
        for pin in ('v1', 'abcdef'):
            self.assertTrue(policy_errors(HEADER + '      - uses: a/b@' + pin, 'ci.yml'))

    def test_only_publisher_gets_writes_regardless_of_yaml_indentation(self):
        for indent in (2, 4, 6):
            text = ('permissions: {contents: read}\njobs:\n' + ' ' * indent + 'publish:\n'
                    + ' ' * (indent + 2) + 'permissions: {packages: write}\n')
            self.assertTrue(policy_errors(text, 'ci.yml'))
            self.assertEqual([], policy_errors(text, 'release.yml'))
            self.assertTrue(policy_errors(text.replace('packages', 'issues'), 'release.yml'))

    def test_named_checkout_cannot_persist_credentials(self):
        text = HEADER + '      - name: Checkout\n        uses: actions/checkout@' + 'a' * 40 + '\n'
        self.assertTrue(policy_errors(text, 'ci.yml'))
        self.assertEqual([], policy_errors(text + '        with: {persist-credentials: false}\n', 'ci.yml'))

    def test_attestation_and_final_publication_permissions_are_separate(self):
        for role, allowed in (('publish-metadata', ('id-token', 'attestations')),
                              ('publish-complete', ('contents', 'packages'))):
            for permission in ('contents', 'packages', 'id-token', 'attestations', 'issues'):
                workflow = f'permissions: {{contents: read}}\njobs:\n  {role}:\n    permissions: {{{permission}: write}}\n'
                self.assertEqual(permission not in allowed, bool(policy_errors(workflow, 'release.yml')))
                self.assertTrue(policy_errors(workflow, 'ci.yml'))

    def test_privileged_triggers_secret_inheritance_and_duplicate_maps_fail(self):
        self.assertTrue(policy_errors('on: [pull_request_target]\n' + HEADER, 'ci.yml'))
        self.assertTrue(policy_errors('permissions: write-all\n', 'ci.yml'))
        self.assertTrue(policy_errors('permissions: {contents: read}\njobs:\n  test:\n    secrets: inherit\n', 'ci.yml'))
        self.assertTrue(policy_errors('permissions: {contents: read}\npermissions: {}\n', 'ci.yml'))
