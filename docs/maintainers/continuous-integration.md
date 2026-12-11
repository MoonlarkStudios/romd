# Continuous integration

ROMD uses standard `ubuntu-24.04` GitHub-hosted runners. Keep the existing public
runner and storage allowances; this workflow does not require paid runners,
self-hosted machines or an additional scanning service.

## Required source checks

Every pull request and main push runs `.github/workflows/ci.yml` and
`.github/workflows/dependencies.yml`. Release verification calls those same
workflows from the tagged source. Main requires **CI gate** and **Dependency
advisories**; see [repository settings](repository-settings.md). On a pull
request the advisory check blocks only on advisories the change adds; see
[continuous advisory checks](dependency-updates.md#continuous-advisory-checks).

The early `source-checks` job verifies workflow policy, the checksum-pinned
Gitleaks installation and its positive/negative controls, new commit secrets,
and checked-in guidance. When the plan selects contracts it also verifies the portable and both Linux NuGet graphs, registered C# style checks, and the
[consumer API compatibility gate](../decisions/consumer-api-stability.md#guardrails)
with checksum-pinned `oasdiff`. Builds wait for this job. Each backend runner still restores its own portable locked
assets before building. NuGet cache keys include the SDK, package/project inputs
and every lockfile; locked restore remains authoritative.

Checks are displayed as `Area / what`, for example `Backend / integration
(hosting)`. Job ids stay as they are: validation routing, the workflow policy
and these documents refer to jobs by id. **CI gate** is the one display name
that cannot change, because branch protection and release verification match it.

The selector publishes a job plan from the PR merge commit and its base. PRs
confined to TypeScript, TSX and CSS source or tests in the consumer, admin,
player, consumer UI and player protocol packages run early source checks
(including agent and documentation lint), web validation and dependency advisories.
Accompanying feature and architecture Markdown is allowed. The admin routes
file has a .NET hosting contract test and selects backend validation. Changes to
app entry HTML or module, public assets, TypeScript configuration or Vite configuration
also run host publication checks and the production Compose smoke. Schema,
generated client, dependency, host, CI and unknown inputs select the broader
contract, backend and web checks.

GitHub allocates runners only for selected jobs and drills. **CI gate** compares
every job result with the plan. It requires success for selected jobs and a
skipped result for each unselected job. A missing plan, failure, cancellation
or unexpected skip blocks merging. Main pushes and reusable CI runs select
every job and both production drills.

## Backend test partitions

The infrastructure and integration suites each run as a matrix of `dotnet test`
filters so that no single runner carries a whole suite:

| Job | Part | Selects |
| --- | --- | --- |
| `infrastructure` | `storage` | `Romd.Infrastructure.Tests.Storage.` |
| `infrastructure` | `persistence` | `Romd.Infrastructure.Tests.Persistence.` |
| `infrastructure` | `enrichment-reference` | the `Enrichment.` and `ReferenceData.` namespaces |
| `infrastructure` | `remaining` | everything the other three parts exclude |
| `integration` | `endpoints-a-d` | `Endpoints` classes whose names start with A to D |
| `integration` | `endpoints-e-z` | every other `Endpoints` class |
| `integration` | `hosting` | everything outside the `Endpoints` namespace |

A new namespace or class needs no workflow change: it lands in `remaining`,
`hosting` or the `Endpoints` part its name selects. The workflow policy rejects
a set of filters that could leave a test outside every part. Each part keeps
the 20-minute budget, hang guard and coverage collection. The integration
suite runs serially, so rebalance its parts from the per-class wall time in a
hosted run's log; the infrastructure suite runs in parallel, so rebalance it
from summed test durations. Local `mise run test` and
`mise run test:integration` run each suite unfiltered.

## Network qualification probes

Every integration partition installs Ubuntu's nginx package and
checksum-verified Linux x64 rclone 1.75.1. The rclone version matches the existing
qualification baseline; its versioned GitHub release asset and archive digest
are pinned in `scripts/ci/network_probes.py`, matching the publisher checksum.
The direct download host returned HTTP 403 to hosted runners during qualification.
Tool paths are exported only to those jobs. No runner, external service or
additional artifact retention is added.

Eight probes run whenever CI selects the integration suite:

- Two real nginx streaming probes exercise both shipped ingress templates:
  bounded backpressure, no VFS, grant-download, ticket-download or CD-archive
  disk spooling,
  ranges, conditional reads, encoded paths and replacement of forged
  forwarding headers. A buffered control must spool, proving the test can
  detect buffering regressions.
- Two nginx HTTPS endpoint probes check the actual application behind the
  shipped template, certificate validation, authentication and revocation,
  including a real rclone client.
- Four rclone protocol probes cover loopback device login/listing/ranges,
  TLS trust, exported registered connections with credential rotation and
  revocation, and token-command recovery after an unauthorized response.
  Bearer/token-command cases retain regression coverage for the parked helper;
  they do not qualify it as a supported mounted client.

The registered integration command emits a runner-local `integration.trx`.
A required follow-up checks the exact probe names for that partition
and requires one passing result each. Missing reports, skipped/failed probes
and duplicate results fail the job. The workflow policy prevents omission,
conditional execution or reordering of preparation, tests and receipt checks.
Existing coverage artifacts retain only a small `network-probes.json` receipt
of selected names, outcomes and durations; raw TRX transcripts are excluded.

The other 22 opt-in probes remain manual:

| Probes | Why they stay outside regular CI |
| --- | --- |
| 19 native mount, keychain, FSKit, cache/disk-pressure and packaged-client probes | Need a representative macOS host, user credential store, mount support and sometimes installed/signed packages or large source files. A loopback Linux protocol check cannot establish those guarantees. |
| 1 real-disc media delivery probe | Requires private disc/DAT fixtures and private evidence. Generated archive/media fixtures remain covered by the normal storage and CHD gates. |
| 2 load/throughput measurements | Require controlled duration, concurrency and storage conditions. Shared-runner timings are not deployment capacity evidence; deterministic admission/queue tests remain required. |

For local nginx/rclone probes, supply absolute `ROMD_VFS_NGINX` and
`ROMD_VFS_RCLONE` paths; the token-command case also uses `ROMD_VFS_PYTHON`
(default `/usr/bin/python3`). Missing local tools still produce explicit skips.
Native-client and real-media results belong in the existing
[media qualification matrix](../architecture/media-status.md), with private raw
evidence, rather than being inferred from these CI protocol checks.

To verify an existing partition receipt locally:

```bash
mise run ci:network-probes -- hosting PATH_TO_RESULTS
mise run ci:network-probes -- endpoints-a-d PATH_TO_RESULTS
```

Create receipts with `dotnet test --logger 'trx;LogFileName=integration.trx'`
and an explicit `--results-directory`; use a new results directory for each run.

## Expensive drill selection

`scripts/ci/change_scope.py` selects the two expensive production drills
for a pull request from its changed-path inventory:

- The **packaged and upgrade rehearsals** run when the pull request changes
  PostgreSQL migrations, deployment, release, backup, image security or
  container scripts, or `deploy/`. An
  explicit list excludes files used only by the separate source advisory gate.
  Shared security policy and image/SBOM tools still select the rehearsal.
- The **CHD drill** runs when it changes a shipped ingress template, `native/`,
  `scripts/e2e/`, a `Romd.Media*` or `Moonlark.*` project, or another path containing
  `chd` outside the explicitly classified web sources and publication inputs. The drill creates and redeems download tickets through ingress.
- `Dockerfile`, `.dockerignore`, `compose.yaml`, workflows, `scripts/ci/` and
  `scripts/validation/` select both.

Any other pull request runs neither. Rename detection is disabled so both old
and new paths are classified; missing or invalid base history fails the early
job. Empty inventories and invalid paths select both.

Main pushes always run both drills, so a change that skipped one on its pull
request is verified on `main`. The release workflow does not repeat CI: it
requires the successful `main` push run for the tagged commit. The image build
and source deployment drill, and the deployment, ingress and CHD harness
contract tests, run whenever CI selects production Compose. The source drill checks that the
slashless download-ticket POST reaches the admin host. Extend the path lists
only with regression tests.

When either drill is selected, the source smoke job exports its four test
images to a same-run artifact retained for one day. The packaged rehearsal and
CHD recovery run on separate runners and verify the loaded image IDs against
the producer's IDs before starting. Only the packaged drill installs its
browser; after its rehearsal, that runner also runs the
[upgrade rehearsal](packaged-release-qualification.md#upgrade-rehearsal) from
the pinned stable release to the same images. The CHD runner checks available
disk space and waits for the production execution lease, as in the source harness.
Re-running a single drill job more than a day after its run started fails at
the image download because the artifact has expired; re-run all jobs instead.

## Console and native job selection

The same selector decides whether a pull request runs the work of the `console`
and `native` jobs:

- The **console** job runs when the pull request changes
  `clients/romd_console/`, `brand/`, `reference-data/`, `scripts/presentation/`
  or `tools/Romd.ReferenceData.Tool/`. The backend job runs the same reference
  catalog and presentation checks from the repository root whenever backend tests run.
- The **native** job runs when it changes `native/`, `build/`,
  `scripts/native/`, `scripts/containers/`, a `Moonlark.*` project,
  `.gitmodules`, `.editorconfig`, `Directory.Packages.props` or `global.json`.
  A regression test requires every input of the shared native build key to
  select it.
- The paths that select both drills select both jobs.

The workflow policy checks each job condition against its selector and
requires the planned tests to run once the job starts.

## Native build for backend tests

The backend, infrastructure and integration jobs need the linux-x64 libchdr
build, chdman and CHD fixtures. The `native-artifact` job supplies them so
those jobs do not wait for native verification. It keys the packaged build by
every tracked input: the `Dockerfile`, `.dockerignore`, central package
versions, `global.json`, `build/Moonlark.Native.props`, `native/` (including
the libchdr submodule commit), the native engineering tool and the native and
container scripts. A pull request restores the build `main` saved for an
identical key; a miss builds and saves it. Main pushes never restore, so the
runs a release depends on always build from source.

The `native` job is independent: whenever it is
[selected](#console-and-native-job-selection) it builds from source, checks
binding drift and runs the registered native tests. Add any new build input to
the key in the same change that introduces it.

## Build web assets once

The web job installs the frozen workspace and runs lint, the full production build
and tests in order. Lint checks the generated catalog once. Tests use the current
build outputs for workspace imports. On application source PRs, pnpm selects
changed packages and their transitive dependents for Vitest. For example,
consumer UI includes both portals, and player protocol includes consumer and
player. Build configuration, shared foundation, dependency inputs, mixed unknown
changes and main pushes run all test projects. The root Node and catalog tests
run on every web job. Standalone local `pnpm test` still prepares its dependencies. Changes that can affect the API regenerate the schemas and clients and
check for drift. When the plan selects publication, CI stages the fresh
`dist` files into the two hosts. It builds the hosts
without invoking another frontend build. `scripts/ci/frontend_assets.py`
rejects missing entry points and links, compares every staged file with the web
output, and verifies matching SHA-256 integrity and publication settings in
both MSBuild static-asset manifests.

To reproduce after a fresh `pnpm build` in `web/`:

```bash
mise run build:prebuilt
```

`mise run build` retains the integrated development build route.

## Secret checks

```bash
mise run secrets:check               # committed changes since origin/main
mise run secrets:check -- --full     # every reachable public ref
mise run secrets:check -- --base FULL_COMMIT_SHA
```

The helper installs the existing checksum-pinned scanner into temporary storage
unless `--gitleaks PATH` supplies an authenticated installation with its original
archive. Reports remain redacted in temporary storage; scanner output is not
echoed. Repository ignore files and inline allow directives cannot hide findings.
The sole reviewed synthetic sentinel exception binds its rule, path, line range
and exact Git blob. A finding from different bytes is not covered by it.

These checks scan committed Git patches. They do not inspect uncommitted changes
or establish binary/archive coverage, privacy or redistribution rights. Follow
[source and asset review](source-review.md) for those separate reviews.
`--full` scans every local ref, including any retained private migration refs;
use a fresh public checkout when qualifying public history.
Local `workflows:lint` runs the helper/policy unit tests; set
`ROMD_TEST_GITLEAKS` to the authenticated executable to include the real-scanner
regressions. Hosted `source-checks` always supplies it.

## Weekly and manual security maintenance

`.github/workflows/security-maintenance.yml` runs weekly on Sunday at 06:47 UTC
and supports manual selection of all suites, secrets, CodeQL or native fuzzing.
It adds no required PR check. Failures remain visible in Actions and CodeQL
findings appear in the repository's code-scanning view.

- Full reachable-public-history secret scanning uses the same pinned scanner
  and exact exception policy.
- CodeQL analyzes C#, JavaScript/TypeScript, Python and GitHub Actions using a
  commit-pinned action. C# uses the pinned SDK, cleans the complete solution
  once, then performs a serial complete build for extraction. Per-project
  rebuilds from `--no-incremental` can clean shared worker dependency outputs
  again before their consumers compile, even with serial scheduling. The
  workflow policy guards the separate clean/build commands.
  Only that job has `security-events: write`; it has no publication permissions.
- Native maintenance runs the existing sanitizer canaries, guard parity and
  fuzz gate with generated fixtures. Weekly campaigns use 1,800 seconds per
  target. A manual 60-second selection is a workflow smoke run and does not
  establish the full campaign result. See [native fuzzing](../../native/libchdr/FUZZING.md).

Successful source jobs retain only small early receipts for three days; existing
test coverage and bounded failure diagnostics retain their short lifetimes.
Native maintenance uploads selected failure logs/findings for three days, not
build trees or the whole corpus. Keep packaged-release evidence under the
separate [release readiness](release-readiness.md) policy.

Source smoke and CHD drill failures retain their own sanitized diagnostics.
Raw container output stays private. The lifecycle collector replays
Docker's bounded retained history for each fresh project before its first probe,
then observes continuously. Initial/final acknowledgments, deadlines, ownership
checks and service-coverage assertions remain mandatory.
