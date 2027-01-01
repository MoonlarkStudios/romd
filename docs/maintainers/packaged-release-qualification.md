# Packaged release qualification

The same image/bundle security policy and packaged runtime suite run before
publication and against the downloaded
deployment bundle and its published Linux amd64 image digests. A source Compose smoke, an HTTP login, a passing harness
unit test, or `--verify-only` does not qualify an installation. Final publication
also requires the plan's maintainer checkpoint and release metadata verification.

Use a disposable native Linux amd64 runner with Docker Compose v2.24+, Python
3.11+, OpenSSL, Node 24+, and outbound access to the published registry and the
configured EmulatorJS runtime. The runner must permit Docker to bind an unused
address in Linux's `127.0.0.0/8` loopback range on port 443. Each run chooses a
random address and unique Compose project. This preserves the downloaded HTTPS
template's canonical port without occupying another deployment's loopback
socket. A bind, pull, startup, or cleanup failure blocks qualification.

Install browser tools on the qualification runner, outside the extracted bundle:

```bash
cd scripts/release/browser
npm ci --ignore-scripts
npm run install:browser
npm test
```

`package-lock.json` pins Playwright and its browser revision. The installation
bundle needs no Node, browser tools, source checkout, or development SDK.

## Source deployment smoke

The source drill builds actual production images, starts a disposable
HTTPS deployment, checks portal/discovery/player routes, rejects unknown hosts,
completes admin authorization-code + PKCE login, restarts hosts, and restores a
Compose-mode backup into a second empty project. Backend integration tests cover
application behavior and the PostgreSQL role boundaries. The smoke drill does not
exercise a real Cloudflare account, public certificates, DNS or operator firewall.
The `--vfs` check uploads a synthetic 4 MiB ROM and matching DAT through the admin
API, publishes a library allowing the unrated fixture and grants access to
the test account. Before issuing a WebDAV connection it verifies that this
library is the starting library. It signs in through the consumer PKCE
client, confirms that
bearer tokens cannot read `/vfs`, and issues a registered connection whose export
uses the configured HTTPS origin and checksum profile. With that app password it
verifies directory traversal, exact ranges (including EOF clipping), full-file
integrity, conditional reads, anonymous rejection, and denial after connection
revocation at startup, after restart, and after restore. The fixture is imported only once; restart/restore checks read
the persisted content. This is a correctness check, not a performance measurement.
Its isolated self-signed TLS certificate is trusted explicitly by the test client,
without modifying system trust. The drill also requires certificate failure for
an untrusted issuer and a mismatched hostname. Public certificate issuance/renewal
and outside-LAN connectivity still require separate validation.

Run from the repository root:

```bash
mise exec -- python3 scripts/validation/run.py --id deployment.contracts
python3 scripts/deployment/smoke.py --build --vfs
mise run test:integration
```

The structural Compose check uses the mise-pinned Compose client with Podman.
Its Docker BuildKit context-export case skips with a reason on other engines.

The real smoke drill requires Docker and Compose. It creates uniquely named
disposable projects and removes only those projects and their volumes. It never
reads the installation `.env`. A continuous lifecycle observer starts before the
first service container and remains active through both projects' cleanup. Every
started container must have a matching termination with exit code zero; an OOM,
forced kill, unexpected exit or restart, missing event coverage or cleanup
failure fails the drill, even when Compose succeeds. Create-only metadata probes
acknowledge each project observer's readiness and final drain; an end-of-run
event-history query is insufficient.

The sanitized lifecycle receipt stays in a new directory under
`.artifacts/deployment-smoke/`, or the new path supplied with `--evidence-dir`.
Bounded container logs and state captured before removal stay private under
`.artifacts/container-lifecycle-private/`; do not publish those diagnostics.
For a local large-disc check, add `--vfs-file /absolute/path/to/image.iso` with
`--vfs`. The source is read-only, hashing and download verification are streamed,
and the temporary catalog names it `vfs-smoke.iso`. Allow disk capacity for upload
staging, CAS, an uncompressed backup, and a restored CAS copy. This opt-in uses the
same startup/restart/restore checks; CI continues using the small synthetic file.

## Before publication

The required Production Compose job builds source/version-labelled images and
runs the source drill on every pull request. On `main`, and on pull requests
that [change release paths](continuous-integration.md#expensive-drill-selection),
a separate runner loads and verifies those same images, then runs image, SBOM
and bundle security checks and the full packaged suite on native Docker. It
uses a fresh loopback registry to supply immutable references to those images.
The publisher repeats that rehearsal on its exact second build before authenticating
to GHCR or creating releases, assets or public image tags.

To reproduce from the checkout root on a disposable native Docker runner after
installing the locked browser:

```bash
revision="$(git rev-parse HEAD)"
tag="v0.0.0-rehearsal.r$(git rev-parse --short=12 HEAD)"
python3 scripts/deployment/smoke.py --build --vfs --source-revision "$revision" --release-tag "$tag"
python3 scripts/validation/run.py --id deployment.packaged-rehearsal
```

The registry tool is an official image pinned in `scripts/release/rehearsal.json`
and tracked by Renovate. It binds only an ephemeral `127.0.0.1` port, uses an
empty Docker credential configuration, and keeps data in a uniquely labelled
temporary volume. No daemon settings change. Cleanup checks resource ownership,
the registry's exit status and preservation of the original candidate image IDs.
The registry explicitly enables its documented
[`http.draintimeout`](https://distribution.github.io/distribution/about/configuration/#http)
so that SIGTERM drains connections and exits cleanly; its default zero setting
does not install that shutdown handler. A nonzero exit or OOM still fails the gate.
PostgreSQL and nginx retain their reviewed official digest pins.

The rehearsal installs the same checksum-pinned Syft and Trivy tools as final
qualification and enforces the complete [release security policy](release-metadata.md).
ROMD images are pulled by their disposable registry digests and scanned through
the native Docker daemon explicitly; scanners cannot fall back to another
engine or enable insecure external registry transport. PostgreSQL retains its
official registry scan and upstream-maintained reporting boundary. Image and
SBOM inventory, scanner failures, database freshness, supported OS and ROMD
severity gates apply before public writes. Final published-digest scans still
run independently after downloaded-installation qualification.

`receipt.json` binds the source, version, built image IDs, registry manifest
digests, dependency pins, installation payload and complete positive/negative
suite reports, plus the complete hash-bound security index and policy reports.
Publication refuses a missing, failed or mismatched receipt
before any public write. It checks the final bundle payload before publication
and requires each pushed manifest digest to equal its rehearsed digest. Only the
registry location and `images.env` may differ. Retained rehearsal artifacts have
`evidenceType: disposable-rehearsal`; they cannot qualify a published release.

## Upgrade rehearsal

After the packaged rehearsal, the same runner rehearses the
[documented upgrade](../self-hosting/production-deployment.md#upgrade) from the
pinned stable release to the same candidate images. The rehearsal, migration
check and release notes share `scripts/release/upgrade-baseline.json`.
`scripts/release/upgrade.py` performs these steps.

1. Confirms the pinned tag names an immutable published stable release at the
   pinned commit. It downloads the bundle and verifies its checksum and
   provenance against that tag and commit before running any baseline code.
2. Installs the baseline with its quick start. The browser qualification from the
   release tag's source seeds it, so each release drives its own UI.
3. Validates the candidate bundle and pulls its images. It backs up and stops the
   baseline with the baseline's scripts. It then starts the candidate on the same
   project and volumes, worker first.
4. Requires the candidate's browser qualification to find the same server,
   administrator, library and content behind the same generated certificate authority.
5. Restores the pre-upgrade backup into the baseline release in a fresh project,
   the documented way back.

The rehearsal removes GitHub tokens and isolates GitHub CLI and Docker
configuration before importing the baseline qualifier or running baseline
scripts and containers. The browser's `persistedState` digests are a
cross-release contract. A release computes them as the release it upgrades from
does. `--baseline <tag>` audits another immutable published release. `receipt.json` has
`evidenceType: disposable-upgrade-rehearsal` and cannot unlock publication.
It records the verified bundle identities and sanitized deployment commands in
the order they ran, including commands recorded before a failure.
Publication requires the successful `main` CI run, which includes this drill.
To reproduce after the packaged rehearsal, with the GitHub CLI authenticated:

```bash
python3 scripts/validation/run.py --id deployment.upgrade-rehearsal
```

## Downloaded release

The release workflow qualifies the exact bundle and checksum that the publisher
uploaded to the still-draft release, taken from the publisher's same-run
`published-subjects-*` artifact; completion later proves the published assets
are those bytes. To rerun qualification yourself, download a published bundle
and its checksum from the intended repository and tag. Obtain the expected
image map from the publisher's independently recorded digest output; copying
`images.env` out of the same archive is not an independent comparison. Use the full allowed source commit and exact release
tag recorded by release preflight. From the qualification checkout root:

```bash
python3 scripts/release/suite.py \
  --bundle /absolute/download/romd-v1.2.3-rc.1-deployment.tar.gz \
  --checksum /absolute/download/romd-v1.2.3-rc.1-deployment.tar.gz.sha256 \
  --expected-images /absolute/publisher-evidence/images.env \
  --publisher-state /absolute/publisher-evidence/candidate.json \
  --expected-revision FULL_40_CHARACTER_COMMIT_SHA \
  --expected-tag v1.2.3-rc.1 \
  --nginx-image REGISTRY/NGINX@sha256:REVIEWED_64_CHARACTER_DIGEST \
  --evidence-dir .artifacts/release/UNIQUE_RUN
```

The evidence directory must be new. Archive verification rejects checksum or
manifest mismatches, missing files, unexpected inventory, unsafe paths, links,
source files, installation secrets, mutable image references, and a mismatch
with the publisher's image map. `manifest.json` schema 1 binds `sourceCommit`,
`releaseTag`, `platform: linux/amd64`, `images`, and every other regular file's
relative path and SHA-256 in `files`. The manifest excludes itself from `files`.
Operational documentation includes installation, configuration and media processing.
Included references stay local; omitted source references are pinned to the
manifest's `sourceCommit`. Bundle generation validates local paths and source
anchors before hashing the rewritten documents. This link check is separate
from the downloaded-installation runtime gate below.
The checksum verifies download integrity; provenance establishes origin through
the separate release metadata gate.

The sanitized suite reports stay in the run's `packaged-qualification-*`
artifact. Completion rechecks them and the bundle against the original
publisher-subjects artifact before publishing the release.

The qualifier uses only the extracted deployment files, and installs the way
the quick start does: it sets a host name and the first administrator, and
nothing else. ROMD generates its own secrets and certificate, Compose derives
the three origins on that one host name (ports 7663, 7664 and 7665), and the
built-in ingress serves them. The qualifier clears inherited ROMD/Compose
settings and binds the ingress to a private loopback address. It chooses no
network or address: Docker assigns the installation's networks, as it does for
an operator. It pulls the digest references, then starts the installation as the quick start does:
it writes those settings to `.env` in the extracted bundle and runs
`docker compose up -d --wait --wait-timeout 240` there, with no wrapper, image
map or settings in the process environment. A contract test keeps that command
equal to the one in the guide. It inspects pulled image architecture and digest and
each running container's image ID and configured reference. It refuses an ARM
Docker daemon, including amd64 emulation on that daemon.

Before each browser phase the qualifier connects to all three surfaces as a
device that trusts only the certificate authority copied from the first start,
verifying the chain and the host name. It does this again after the restart and
after the restore into fresh volumes, so a restored installation that served
under any other authority fails: devices that trusted the original must not
need to trust anything new. Each check includes a wrong-issuer control, an
unrelated authority with the same subject, which must be rejected. The browser
is then pinned to the SPKI of exactly the certificate those handshakes
verified, and maps the host name to this run's loopback address. Chromium receives explicit
screen wake-lock permission for the consumer/player origin pair within that
disposable browser context, since headless mode denies permission prompts.
It loads the real portal
JavaScript, signs in through each portal's button and the server's login form,
observes each authorization callback, and requires the authenticated profile
response and rendered authenticated view. It imports an original synthetic
NES NROM cartridge and matching DAT through the admin API, creates and publishes
a library allowing its unrated content and grants membership through
`PATCH /api/users/{userId}/library-access`. If the account already has
a starting library, the runner signs in again and selects the fixture
using the revision returned by the grant. Each write ends the current
session. This also verifies the default used by unscoped delivery requests.
The runner selects **Play Now** in the consumer portal. It waits for the library's title
card (shelves deliberately hide card Play actions), follows its real link through
SPA navigation, and waits for
the title's Play Now action. A passive observer tracks current consumer/player
configuration transfers before each navigation, including background refetches
and the gap between the paired requests. The first discovery must be observed
and completed before leaving the library. Historical Resource Timing entries
cannot establish that a later request has finished. The runner never forces a
full-page reload to reach the title. Failed configuration responses and requests
still block qualification, with the fixed navigation stage recorded for diagnosis.
A real Chromium regression reproduces the old initial/stale-history aborts,
independently holds both transfers on both routes, and requires zero failures
with the current sequence. HTTP and transport faults must still be rejected in
`main` CI and again before the downloaded-installation checks run.

The consumer's authenticated layout owns a playback-capability query observer.
Late persisted play history can move the only title card between shelves;
card subscriptions alone can cancel discovery during that move. A web regression
holds the real query's cancellation signal while the actual shelves rearrange,
requires the same request to stay active, and still requires cancellation when
the authenticated layout closes. Library publication refreshes reset library
queries only: the first publication observation after sign-in used to reset
the capability query too, aborting a discovery still in flight. A second web
regression holds that signal across the first observation. Keep this lifecycle
coverage alongside the navigation barriers and the browser's request-failure
gates.

The actual isolated player must send its protocol hello, ready, and game-started
events. The runner clicks the runtime's real **Start game** control and requires
both the player's `body[data-playing]` and consumer's playing state. The passive
protocol observer calls native `MessagePort.postMessage` with the original
arguments; it never supplies a handshake, ROM, runtime, or startup event. The
fixture generator contains only ROMD's small original NROM program, zero CHR,
and reset vectors. No commercial ROM, BIOS, artwork, or downloaded game is used.

Source and packaged drills share `scripts/deployment/recovery.py` for the
single-command first start, and for worker-first restart, backup-resume
readiness and restore sequencing. Each keeps its
own verification against the actual installation.
The qualifier repeats browser sign-in and startup after a worker-first restart.
It then runs the bundle's own backup tool and waits for the resumed hosts to be
healthy, with a lifecycle checkpoint. It stops the source project before
exposing its restored identity, restores into a second empty project with the
bundle's restore tool, and repeats the browser gate. Both projects' volumes and
networks are removed on exit. Backup contents and credentials remain private in
temporary storage and are never copied into public evidence.

The same continuous lifecycle gate used by the source smoke covers initial
startup, manual restarts, the backup tool's nested stop/resume operations, restore
and final cleanup. It requires complete create/start/termination/destruction
coverage and exit code zero for every started container. An OOM, forced kill,
unexpected exit or restart, lost or malformed event stream, missing observer
acknowledgment or cleanup failure blocks qualification even when functional
checks and Compose succeed. The sanitized `lifecycle.json` records that result.
Bounded container logs and state stay private under
`.artifacts/container-lifecycle-private/` in the qualification checkout and are
captured before container removal.

Only the initial browser pass may create the synthetic fixture. Restart and
restore passes require the existing library, account, title and release; they
never recreate missing content. They compare the original server instance and
persisted IDs by SHA-256, verify the manifest's content hash, and hash the actual
downloaded cartridge bytes. A reset database or lost content cannot pass through
bootstrap/reimport. Restored running container identities are checked again.

`suite.py` runs the positive case, then **two separate new disposable runs** with
`portal-asset` and `player-startup` faults. Each negative run must fail at the
intended browser check. `assert_failure.py` rejects an unrelated failure or a
negative run that passes. The suite verifies all reports against the same
bundle and image identities, and writes `suite.json` with their hashes. Release
completion verifies that inventory and requires `disposable-release` evidence
from the downloaded public inputs.

The portal fault returns 503 for actual admin assets. The player fault returns
503 for the actual EmulatorJS loader, after the real handshake. The assertion
requires a delivered fault and failing required asset evidence; the player case
also requires both completed callbacks and authenticated views plus the real
player hello. An unavailable browser, failed deployment, or unrelated early
failure cannot satisfy a negative drill. Both injected-failure assertions also
require complete, passing lifecycle evidence, so an unrelated container crash
cannot count as successful fault detection. These faults affect browser routing
only in that disposable run and never modify released images or files.

`qualification.json` records the bundle/revision/tag/digests, actual container
image identities, command argv with temporary paths replaced, working directory,
environment type, exit codes, elapsed time and output hashes. Each browser pass
retains `browser-diagnostics.json` on success or failure. Required asset/config
HTTP failures, invalid script MIME types, CSP violations, console errors and
unhandled browser errors fail the gate. Browser records contain only fixed event
codes, surface names, status codes, extension classes and one-way fingerprints.
They exclude URL query strings, literal paths, OAuth codes, cookies, bearer
tokens, passwords, page contents, screenshots, HAR files and raw console logs.
Do not upload temporary credential/configuration or backup directories.

Run the deterministic guards from the checkout root:

```bash
python3 -m unittest discover -s scripts/release -p 'test_*.py'
node --test scripts/release/browser/*.test.mjs
```

These checks cover unsafe/tampered bundles, revision/platform/digest binding,
operator-environment isolation, new evidence directories, required-asset
classification, observed startup prerequisites, fault delivery assertions and
diagnostic redaction. They do not replace a positive packaged installation and
the two injected-failure runs on the final downloaded prerelease. Keep local,
hosted, disposable-release and manual evidence separate in the release plan.
