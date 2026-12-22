# Media processing operations

For day-to-day disc compression behavior and supported formats, start with the
[disc compression guide](../features/disc-compression.md). This runbook covers
operating, tuning, and recovering the supervised media worker.

| Task | Start here |
| --- | --- |
| Diagnose a worker startup failure | [Installation and startup](#installation-and-startup) |
| Investigate deferred or failed jobs | [Capacity and failures](#capacity-and-failures) |
| Recover interrupted work or stuck slots | [Recovery](#recovery) |
| Restore access to retained RVZ discs after an upgrade | [RVZ decoder re-verification](#rvz-decoder-re-verification) |
| Re-verify CHDs after a decoder upgrade | [CHD decoder re-verification](#chd-decoder-re-verification) |
| Check current platform/format limits | [Known limitations](#known-limitations) and [media status](../architecture/media-status.md) |

## Installation and startup

Start with the worker log if the service won't become ready. Run this from
the release directory.

```bash
scripts/deployment/compose.sh logs --tail 100 romd-worker
```

The image ships `media-worker/Romd.Media.Worker.dll` beside the host.
A missing or incompatible child or native build can stop worker startup.
Check that the image and any mounted native directories match the release
and its `build-manifest.json` files.

If jobs fail with `ToolLaunch/LaunchFailure` after startup, check the Linux
tool environment. `chdman` launches through `/usr/bin/prlimit` and needs
`/proc` and kernel support for executing sealed memory-backed files.

See [configuration](configuration.md#media-processing) for setting names,
defaults, and allowed ranges.

## Capacity and failures

Inspection and encoding share a single host-local slot pool (`Romd:Media:MaxConcurrent`,
default `2`) across worker processes sharing `Romd:DataDirectory`. Admission
leases and run records live under `temp/media-runs-v1` alongside
`temp/staging-v1`—keep both on the same durable volume and never edit
`MaxConcurrent` while runs are live or unresolved.

- **Upload imports.** Media imports reserve a slot before staging. Waiting
  for a slot uses the upload job's normal retry budget and backoff.
- **Media reconciliation.** The dedicated `media` queue runs one worker per
  slot. When live runs hold all slots and can release them, reconciliation
  defers for 60–120 seconds without spending its retry budget. Disk or
  staging shortages and unresolved child custody use the retry budget and
  can end with `retry-budget-exhausted`.
- **Per-file failure isolation:** Malformed media, crashes, invalid output,
  memory exhaustion, and timeouts fail only that file; sibling files and later
  jobs continue normally.
- **Memory and process limits:** Each child gets a managed GC heap limit
  (`Romd:Media:MemoryBytes`, default 512 MiB); Linux adds writable data
  (`LinuxDataBytes`, 1 GiB), virtual address space (`LinuxAddressSpaceBytes`,
  32 GiB—not an RSS cap), and CPU (`prlimit`) limits. Budget host RAM for the
  worker, two concurrent children, read delivery, staging, and the OS.
- **Staging holds:** Both source inputs and worst-case encoded outputs reserve
  space in [temporary staging](../architecture/temporary-staging.md) before
  launch. Partial outputs are discarded on failure or cancellation; if the
  worker cannot confirm the child process tree stopped, it quarantines the
  staging path and retains the media slot until [recovery](#recovery).

## Recovery

The worker records durable run metadata (`temp/media-runs-v1`) and file-backed
admission leases so interrupted jobs recover safely across restarts:

- **Automatic recovery on Linux.** The worker first identifies orphaned
  children by host boot, PID namespace, and process birth. After recreating
  the shipped Compose worker, it can reclaim a run from the previous
  container when it proves a different PID namespace incarnation on the
  same Linux boot, acquires the original admission lease, and matches the
  recorded staging holds. This requires the private PID namespace and
  PID 1 setup in [production deployment](production-deployment.md#network-boundaries).
- **When capacity stays pinned:** Unconfirmed launches, live foreign processes,
  or runs recorded under historical `init: true` deployments remain pinned to
  prevent concurrent writes.
- **Manual repair.** Stop all hosts sharing `DataDirectory` and establish
  that no affected media child can use it. Preserve the admission lease
  files and follow
  [staging recovery](../architecture/temporary-staging.md#ownership-and-recovery)
  for quarantined payloads and markers.

## RVZ decoder re-verification

The serving host requires a proof for its exact managed decoder build.
Rebuilding the media assembly or changing its compression dependencies
can change that identity even when the RVZ format stays the same. The
identity includes the .NET runtime version and runtime identifier.
Check that the worker and serving hosts agree on both. A successful
verification on a different architecture can leave the disc unavailable.

A complete GameCube or Wii release can then show both original and RVZ
delivery as unsupported. For a complete, single GameCube disc, the
consumer can ask the administrator to check media verification. Older
portals may report an incomplete disc. Neither message identifies the
cause. Inspect the worker and serving hosts before retrying.

During the [upgrade](production-deployment.md#upgrade), use the new worker
and admin to [verify retained representations](#verify-retained-representations)
with conversion off. This reads the existing discs and adds proofs for
the new decoder while retaining earlier proofs. Allow time for full disc
reads. Keep the backup and the original files. After verification, request
a fresh consumer manifest and confirm delivery before resuming play. If a
disc remains unavailable, inspect its job and the host versions before
retrying.

## CHD decoder re-verification

After a decoder change, run verification before switching consumers. See
[CHD decoder upgrades](production-deployment.md#chd-decoder-upgrades) for
the rollout order. Verification uses stored CHDs and, for CD archives,
their retained CUEs and sidecars. It checks recorded hashes and boot
profiles and keeps earlier decoder proofs. Use the same verification
procedure as for RVZ.

## Verify retained representations

1. In **Storage → Media reconciliation**, choose **Verify retained
   representations**. This mode leaves conversion off. Set **Maximum
   subjects** to a limit that covers the retained library. Use `2147483647`
   for a full pass if you do not know the count. The worker enumerates in
   pages and stops at the last representation ID captured when the job was
   accepted. It queues only the representations it finds within that scope.
2. In **Jobs**, wait for **Selection complete**, check that **Finished**
   equals **Created** plus **Adopted**, and resolve **Failed** children or
   unexpected **Skipped** items before cutover. Use **Retry media** after
   fixing a failed selection. If **Created** plus
   **Adopted** reached a smaller limit, the job may have covered only the
   beginning of the library. Start a new selection with a limit that covers
   the full scope. A fresh selection starts at the beginning.

For automation, send `POST /api/media/reconciliation/selections` with a
fresh `requestId` UUID, `filter: "RetainedRepresentations"`, the same subject
`limit`, and `conversionRequested: false`. Read progress with
`GET /api/jobs/{jobId}`.

## Worker process and verification

Media children run with a cleared environment and receive no ROMD database,
identity, provider, or network configuration:

- **Inspection:** Measures uploaded files and reconstructs logical disc hashes
  (SHA-256, SHA-1, MD5, CRC32) for DAT matching.
- **Managed encoding & verification:**
  - **GameCube / Wii (`rvz-canonical/v1`):** Encoded by the managed worker
    (handles Wii standard and Korean common keys), then decoded by a **separate**
    fresh child before replacing the original.
  - **PS2 / PSP / CD CHDs (`chd-dvd-canonical/v2`, `chd-ps1-canonical/v1`,
    `chd-saturn-canonical/v1`):** Runs pinned `chdman` at lowered priority from
    verified sealed memory descriptors under strict CPU/wall/output-size limits,
    then fully decodes and verifies the resulting CHD in a **separate** child
    before releasing source files.

For internal media architecture and protocol contracts, see
[game media architecture](../architecture/game-media.md) and
[the media pipeline decision](../decisions/media-pipeline.md).

## Read capacity

Admin, consumer, and worker hosts share one decoded-reader admission design
configured by `Romd:MediaRead`:

- **Default consumer balance:** `4` concurrent readers, `1` reserved for
  interactive reads (bounded VFS ranges such as rclone chunks and `bytes=N-`
  resumes), `8` queued waiters per lane, `5000` ms wait, `2` idle pooled RVZ
  readers, and a `64 MiB` shared block cache (CHD readers always re-verify on
  open and are not pooled).
- **Bulk transfers:** Whole-file downloads, content grants, full-file VFS `GET`s
  (including macOS Finder whole-file fetches), ZIP exports, and reconciliation
  reads share `MaxConcurrent - InteractiveReserve` slots without preempting
  active streams. Overloaded waits return `503` with `Retry-After: 15`.
- **Build check on read:** Every CHD read re-verifies the host's resident
  `libchdr` build. A failed check marks `native-media` unready on APIs (and
  disables CHD work on the worker) until the container restarts.

## PS1 original-disc compression

On qualified Linux x64 workers, complete eligible PS1 CUE/BIN sets compress
automatically after verified publication (`chd-ps1-canonical/v1`: `cdzs,cdfl`,
39,168-byte hunks). To trigger, retry, or repair manually, use **Disc layouts →
Compress to CHD** (or `POST /api/media/reconciliation/subjects/OriginalLayout/{id}`
with a fresh `requestId` UUID and `conversionRequested: true`).

- **Admission rules:** Upload the complete CUE/BIN set together. All BINs must
  match one unambiguous current PS1 catalog release by SHA-1 and size, and the
  first track must pass the root PS-X EXE boot check. Sidecar-dependent layouts,
  PS2 CDs, cooked tracks, subcode, and track-splitting BINs retain originals.
- **Original CUE preservation:** Your uploaded CUE is retained byte for byte
  alongside the CHD (never replaced by a DAT template); unreadable CUE bytes
  report `DescriptorUnavailable`.
- **Staging slots needed:** A set reserves **one slot per original file + 2**
  (plus a separate bounded CUE pool). For multi-BIN sets exceeding the default
  limit, raise `Romd:TempStorage:MaximumFiles` (and `MaxUploadBytes` if
  needed) identically across all hosts before retrying.
- **Shared BINs & delivery:** Identical tracks shared across releases (such as
  audio tracks) follow the verified CHD backing without re-encoding. Individual
  BIN downloads reconstruct only that member; whole-disc CHDs download via
  `GET /api/original-disc-layouts/{id}/archive` (admin recovery) or
  `GET /api/releases/{releaseId}/cd-archive` (consumer), with `/cue` returning
  the original CUE.

## Saturn original-disc compression

Complete Saturn CUE/BIN sets follow the same fenced verification and custody
model as [PS1](#ps1-original-disc-compression), using explicit conversion via
**Disc layouts → Compress to CHD** (`chd-saturn-canonical/v1`: `cdzs,cdfl`,
39,168-byte hunks, requiring a raw MODE1 first track matching the Saturn IP
header).

Saturn remains **OnRequest** pending real-disc recipe and load qualification
([media status](../architecture/media-status.md)). Multi-disc ZIP downloads
select one verified CHD per eligible disc plus an ordered M3U, keeping
original layouts for the rest.

## PSP UMD compression

Eligible `psp-umd` ISOs (up to 2 GiB, single-volume 2048-byte ISO9660 with
`PSP GAME`, matching `UMD_DATA.BIN`/`PARAM.SFO` IDs, `UG` category,
`BOOTABLE=1`, and `EBOOT.BIN`) compress automatically on Linux x64 using
`chd-dvd-canonical/v2`—no Redump reference required.

- CSO, PBP, and UMD Video/Music are not compressed.
- WebDAV keeps original ISO names and serves reconstructed ISOs (even in
  *stored* view); Ottercade does not yet register a PSP runtime profile.
- See [the probe guide](../../tools/Romd.Media.Probe/README.md#psp-umd-qualification)
  for real-disc qualification details.

## CD inspection and compressed-only uploads

ROMD inspects standalone v5 CD CHDs (2,448-byte units, up to 450,000 frames, 256
frames/hunk, 2 GiB max, 1–99 contiguous `MODE1_RAW`/`MODE2_RAW`/`AUDIO` tracks
in checksummed `CHT2` metadata without subcode). Cooked tracks, parent CHDs,
and embedded subcode are rejected.

- **Compressed-only CD intake:** When every measured track uniquely matches a
  complete 1-BIN-per-track catalog release by size/SHA-1/MD5/CRC32, ROMD
  ingests the CHD and formats a deterministic CUE. If that CUE matches the DAT
  byte-for-byte, it publishes as an ordinary original; otherwise it publishes as
  `Derived` provenance (`isDeliveryComplete` vs. `isComplete`). Uploading the
  authentic original CUE/BIN set later adopts the existing CHD after
  verification without re-encoding.
- **Standalone inspection & probes:** Use `tools/Romd.Media.Probe` for offline
  container, CUE-regeneration, and round-trip checks; see
  [the probe guide](../../tools/Romd.Media.Probe/README.md). Internal
  CD-archive publication invariants are documented in
  [game media architecture](../architecture/game-media.md).

## PS2 observations and retained references

PS2 ISOs compress to `chd-dvd-canonical/v2` after they match a retained
Redump DVD-5 or DVD-9 reference. Import that reference before or after
uploading the ISO. Replace `1234` with the Redump disc ID.

```bash
scripts/deployment/compose.sh exec -T romd-worker \
  dotnet /app/romd-worker.dll --import-redump-disc 1234
```

(Uses `ConnectionStrings:Romd`, never provisioning credentials; outputs JSON on
stdout.) When a matching reference arrives later, ROMD automatically stages
reconciliation for stored ISOs. For real-disc E2E testing, see `mise run e2e:chd`
and [the E2E harness](../../scripts/e2e/README.md).

## Durable convergence

One `media-reconciliation` job family handles individual subjects
(`LogicalRom`, `OriginalLayout`, `Representation`, `CatalogCdLayout` via
`POST /api/media/reconciliation/subjects/{subjectKind}/{subjectId}`) or finite
batches (**Storage → Media reconciliation** /
`POST /api/media/reconciliation/selections` with `AllSubjects`, `KindSubjects`,
or `RetainedRepresentations`).

- **Prescreened identity files:** Cartridge/identity files with no media-kind
  candidates settle `kind-ineligible` on verified size/SHA-256 without taking a
  media slot or staging copy.
- **Idempotency & retries:** Supply a fresh `requestId` UUID per request (replays
  return the accepted job; conflicting payloads are rejected). Retry terminal
  jobs via `POST /api/media/reconciliation/{jobId}/retry` with a new UUID—the
  general bulk retry action does not retry media jobs.
- **Failure caching:** Deterministic codec/input defects cache against the exact
  operation fingerprint; capacity, I/O, CPU, and wall-timeout failures are
  transient and remain eligible for retry.

## Known limitations

- **Finite CHD encode budgets:** CHD encodes enforce `1200` s CPU and wall
  budgets by default (`600` s for RVZ and inspection). Timeouts record
  `Rom.Media.CpuDeadline` or `Rom.Media.WallDeadline` (never cached as
  deterministic media defects), keep serving the current stored copy, and defer
  with bounded retries; you can also retry manually in **Jobs**.
- **Historical `init: true` runs:** Unresolved runs recorded under earlier
  `init: true` worker deployments cannot prove child extinction automatically
  and remain pinned until cleared via [Recovery](#recovery).
- **Platform and format scope:** See
  [media status](../architecture/media-status.md#qualification-status) for the
  complete tested matrix (including ARM64 recipe-2 status, PS2 CDs, and
  emulators).
