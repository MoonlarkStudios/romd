# Release readiness

For a build including GameCube, follow the
[Preview candidate checklist](gamecube-preview.md) as well.

Use this checklist to assemble evidence for one release candidate. It does not
record a release pass. Current source and tests establish implementation;
accepted decisions establish intent; historical results qualify only their
recorded revision, artifacts, environment, and scope.

## Candidate and evidence record

Keep the release record in the pull request or private maintainer storage. Name
an accountable owner for each gate and record:

- full source commit, tag, and clean/dirty state; for packaged checks, the exact
  downloaded bundle SHA-256 and published image digest map;
- command and working directory, tool versions, OS/architecture, date, and any
  required runtime, device, or dataset identity;
- status (`passed`, `failed`, `not run`, or `not applicable` with a reason),
  counts/skips, evidence location, limitations, and remaining action;
- reviewer and maintainer disposition, including any exception permitted by the
  gate's owning policy.

Do not carry a pass to changed inputs without checking its scope and rerunning
the affected gate. Keep credentials, ROM/BIOS inventories, backups, and raw
sensitive diagnostics private. Commit maintained conclusions and links rather
than dated receipts or agent transcripts.

## Versions and promotion

- For Dolphin Web, publish the reviewed player and matching source together.
  Pin both release URLs and digests in
  [the player manifest](../../web/tools/emulatorjs/pin.json) and update
  [the notices](../../THIRD_PARTY_NOTICES.md). Verify the source rebuild
  against the package before publication. The web CI job and release
  workflow run `python3 scripts/release/dolphin_source.py` to confirm a
  recipient can download the exact source without credentials and that
  its embedded pin matches the selected player archive, manifest and commit.
- Before cutting a tag, require green `main` CI, including the native Docker
  [packaged runtime/security rehearsal](packaged-release-qualification.md#before-publication),
  and normal review/merge. The publisher rehearses its exact built images again
  before any public writes; downloaded-artifact qualification remains required.
- Build every release as a `vX.Y.Z-rc.N` candidate tagged on the current
  `main` tip. Instead of rerunning CI, the release workflow requires the
  successful `main` push CI run for that exact commit (`scripts/release/ci_status.py`,
  waiting while it is still running), plus fresh source dependency advisories.
  Each candidate builds its own images and bundle and pushes the images only
  under a `sha-<commit>` staging tag; nothing replaces an existing version. Publication waits for a maintainer to
  approve the `publish` job in the protected
  [release environment](repository-settings.md#release-environment).
- A release stays a draft until every gate passes and is then published once,
  immutably. Immediately before publishing, completion adds the version tag to
  the qualified image digests (`scripts/release/tag_images.py`), so no image
  carries a version tag that did not pass every gate. A failed candidate leaves
  only a draft and images under their staging tag, and the next attempt takes
  the next number. If `main` CI for the tagged commit failed or was not
  found, nothing is published: diagnose or rerun that `main` run, then rerun the
  release job.
- Tag a stable `vX.Y.Z` only on the commit of a qualified `vX.Y.Z-rc.N`.
  `main` may have moved on. The workflow then promotes the highest such
  candidate instead of rebuilding it (`scripts/release/promotion.py`). Before
  any public write it requires the candidate's successful release run and a
  published immutable candidate release, checks the candidate bundle against
  GitHub's release attestation, verifies the bundle and its images with
  `gh attestation verify` as that candidate tag, and proves that the stable bundle rebuilt from the same
  commit differs only in its manifest's `releaseTag`. It then uploads the
  bundle to a draft, with no registry writes. Packaged qualification,
  final-digest scans, attestation, version tagging of the candidate's existing
  digests and immutable publication then run for the stable tag exactly as
  for a candidate. Promotion runs no CI, image build or
  pre-publication rehearsal. Image labels keep the candidate version that built
  them. A stable tag without a same-commit candidate is refused before any work.
- Mark the qualified stable prerelease as the latest full release, replacing
  the workflow's qualification note with the release notes:
  `gh release edit vX.Y.Z --repo MoonlarkStudios/romd --prerelease=false --latest --notes-file NOTES.md`.
  Never copy, push or rebuild images by hand: attestations bind exact digests.
- After stable promotion, update `scripts/release/upgrade-baseline.json` on
  `main` to the new full release tag and its source commit. That pin defines
  the supported starting release for the next migration check, upgrade
  rehearsal and release notes. Verify that the pin names an immutable
  published stable release before merging the update.
- Operator-facing image tags are version tags only. `sha-<commit>` staging
  tags exist for qualification and are not an install path. There are no
  `latest` or minor-version image tags:
  operators install a bundle whose `images.env` pins digests, and worker-first
  migration cannot be left to a tag-following updater.
- Linux amd64 is the only published platform. The console and mount clients
  are source-only and experimental.
- The qualified release notes name the supported in-place upgrade path. For
  other starting versions, use a fresh installation and retain the old
  installation and backups for recovery.

## Public downloads and release page

A qualified release has five uploaded assets:

| Download | Purpose |
| --- | --- |
| `romd-vX.Y.Z-deployment.tar.gz` | Operator installation: Compose, pinned images and operational tools |
| `romd-vX.Y.Z-deployment.tar.gz.sha256` | Deployment archive integrity |
| `romd-vX.Y.Z-attestations.jsonl` | Signed provenance and SBOM attestations for the bundle and every image, for `gh attestation verify --bundle` |
| `consumer-v1.json` | [Consumer API OpenAPI spec](release-metadata.md#consumer-api-spec) for the release tag |
| Reviewed MAME source archive | Corresponding GPL source for the worker's CHD tooling |

GitHub also provides its automatic source-code downloads and, because releases
are immutable, a signed release attestation over these assets. Generated scans,
policy results and packaged qualification reports stay in the release run's
artifacts. Follow
[public verification](release-metadata.md#attestation-and-public-verification).

`scripts/release/release_notes.py` renders the page with prominent deployment
and checksum links, installation and recovery guidance, verification commands,
and the supported platform and upgrade boundary. The draft's notes say that
qualification is in progress; completion replaces them with the qualified notes
as it publishes the release. Keep the maintainer promotion checkpoint separate.
Update the release notes with the accepted scope and achieved evidence before
stable promotion, replacing the prerelease banner with the accepted final
release status only at that checkpoint.

## Source checks available in a development environment

Use the pinned toolchain and prerequisites in [development setup](../development/getting-started.md).
Run checks for the affected surfaces on the integrated candidate; a narrow test
run does not establish a full-suite pass. These commands exercise source and
harness contracts; they do not qualify downloaded release artifacts.

| Scope and working directory | Checks | Acceptance and owner |
| --- | --- | --- |
| Instructions and documentation routing, root | `mise run agents:check` | Valid instruction/index links and registered validation routing; [documentation guidance](../AGENTS.md) |
| Backend and contracts, root | `mise run test`, `mise run contracts:check`; `mise run test:integration` for host/integration behavior | Deterministic behavior, contracts, and required real-host fixtures pass; [backend guidance](../../src/AGENTS.md), [split-host topology](../architecture/split-host-topology.md) |
| Web, `web/` | `pnpm lint`, `pnpm test`, `pnpm build` | Admin, consumer, player, and generated-client changes pass their applicable checks; [web guidance](../../web/AGENTS.md) |
| Console, `clients/romd_console/` | `mise run analyze`, `mise run test` | Analysis and applicable tests pass on the claimed environment; [console guidance](../../clients/romd_console/AGENTS.md) |
| Release and security tooling, root | `mise run release:check`, `mise run security:check` | Bundle, browser-harness, scanner, inventory, and policy contract checks pass; [packaged qualification](packaged-release-qualification.md), [release metadata](release-metadata.md) |

Check [known issues](../development/known-issues.md) before interpreting an unexpected failure.
Hosted CI runs the registered source checks for
every pull request and `main`; cite that run, and add local evidence only for
environments it does not cover.

For large-catalog changes, also retain representative cardinality and workload,
peak/retained memory, query counts, returned row counts, and latency where
relevant. Demonstrate bounded processing, cancellation/failure cleanup, and
complete pagination without omissions or duplicates. Measure aggregate-query
tradeoffs before choosing query shapes; a test asserting a batch size alone is
not a memory or performance measurement.

## Candidate and publication gates

These gates remain separate even when all source checks pass. Follow the linked
owner for procedures and prerequisites rather than substituting a source smoke
or a synthetic policy test.

| Gate | Acceptance | Owning guidance |
| --- | --- | --- |
| Consumer API stability | The candidate's `consumer-v1.json` makes an incompatible change to a stable operation only in a boundary release, and only where an earlier published document marked the affected element deprecated | [Consumer API stability](../decisions/consumer-api-stability.md#compatibility-promise) |
| Immutable candidate | Intended clean `main` revision and strict version tag; independently retained publisher bundle hash and image digests; no replacement of existing assets | [Versions and promotion](#versions-and-promotion) |
| Pre-publication packaged rehearsal | Required `main` CI and exact publisher build pass image/SBOM/bundle security policy, the extracted package's browser/restart/backup/restore suite and both real fault controls, using disposable registry digests; publication validates the bound runtime/security receipt before public writes | [Packaged rehearsal](packaged-release-qualification.md#before-publication) |
| Packaged Linux amd64 installation | Exact published candidate bundle passes fresh install, authenticated portal/browser playback, worker-first restart, backup/restore with identity/content preservation, and both required injected-failure runs | [Packaged release qualification](packaged-release-qualification.md) |
| Supported upgrade or approved reset baseline | Named starting release, schema, and content format upgrade to the candidate with worker-first migration/readiness, preserved identity/content, and demonstrated recovery using the matching pre-upgrade backup and previous release; unsupported starting formats have an explicit maintainer-approved fresh-install/reset baseline | [Upgrade](../self-hosting/production-deployment.md#upgrade) |
| Final-artifact security and provenance | Actual final-digest SBOMs/scans satisfy policy; the bundle and every image verify with `gh attestation verify` without credentials; the published release is immutable and attests the verified assets | [Release metadata and vulnerability gate](release-metadata.md) |
| Native console support | Exact packaged console build and emulator/core versions pass the claimed OS/architecture/controller matrix, including install interruption, launch/exit/focus, reconnect, profile/instance save isolation, and offline use | [Console setup](../../clients/romd_console/README.md), [runtime pattern](../../clients/romd_console/docs/emulator-runtime-pattern.md), [console hardware scope](../architecture/media-status.md#console-runtime-and-controller-scope) |
| Promotion | Maintainer accepts the evidence, support matrix, known limitations, recovery instructions, and release notes; candidate remains a prerelease until that decision, then is promoted in place as described in [versions and promotion](#versions-and-promotion) | [Immutable publication](release-metadata.md#immutable-publication) |

A same-candidate backup/restore run does not establish supported-version upgrade
qualification. Retain the starting release's bundle/image identities, schema and
content format alongside the target candidate's evidence. Follow the upgrade
runbook's compatibility/reset policy and recovery procedure; do not treat older
images against an already migrated schema as rollback evidence.

The packaged harness needs a disposable native Linux amd64 Docker runner and
published candidate subjects. Public attestation generation/verification also
needs the trusted publisher workflow, public images and release immutability.
A private checkout and local contract tests cannot establish those public gates.

Native console acceptance needs the claimed OS SDKs, physical controllers,
provisioned emulator versions, and owner hardware runs. A checked-in runner or
runtime profile does not establish support. Retain older hardware results as
historical; advertise only combinations accepted for the candidate, and keep
native binaries experimental until their applicable acceptance is complete.
Source and asset changes still need the applicable
[privacy and provenance review](source-review.md); an automated secret scan
cannot establish redistribution rights. Maintain the hosted protections and
reporting channel in [repository settings](repository-settings.md).
