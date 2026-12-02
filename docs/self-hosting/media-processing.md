# Media processing operations

For day-to-day disc compression behavior and supported formats, start with the
[disc compression guide](../features/disc-compression.md). This runbook covers
operating, tuning, and recovering the supervised media worker.

| Task | Start here |
| --- | --- |
| Diagnose a worker startup failure | [Installation and startup](#installation-and-startup) |
| Investigate deferred or failed jobs | [Capacity and failures](#capacity-and-failures) |
| Recover interrupted work or stuck slots | [Recovery](#recovery) |
| Re-verify CHDs after a decoder upgrade | [CHD decoder re-verification](#chd-decoder-re-verification) |
| Check current platform/format limits | [Known limitations](#known-limitations) and [media status](../architecture/media-status.md) |

## Installation and startup

The worker runs media inspection and encoding inside an isolated child
executable (`media-worker/Romd.Media.Worker.dll` alongside `romd-worker.dll`),
included automatically in the worker container image and excluded from API
images.

Before accepting jobs or publishing readiness, `romd-worker` validates:

- The complete `media-worker/` directory and `.NET` host path (missing or
  mismatched builds stop startup; inspect worker logs before restarting).
- Linux `/usr/bin/prlimit` and executable `memfd` support: `/proc` must be
  mounted and kernel sysctl `vm.memfd_noexec` must be `0` or `1` (the default
  is `0`; at `2`, every CHD encode/extract fails closed with
  `ToolLaunch/LaunchFailure`).
- Configured native `libchdr` and `chdman` binaries against their
  `build-manifest.json` records.

See [configuration](configuration.md#media-processing) for setting names,
defaults, and allowed ranges.

## Capacity and failures

Inspection and encoding share a single host-local slot pool (`Romd:Media:MaxConcurrent`,
default `2`) across worker processes sharing `Romd:DataDirectory`. Admission
leases and run records live under `temp/media-runs-v1` alongside
`temp/staging-v1`—keep both on the same durable volume and never edit
`MaxConcurrent` while runs are live or unresolved.

- **Slot shortages and deferrals:** Upload imports reserve a slot before copying
  media into staging and defer when busy. Reconciliation jobs wait on the
  dedicated `media` Hangfire queue (1 worker per slot). If all slots are held by
  live runs that will release them, a waiting job defers 60–120 s without
  consuming its retry budget. Persistent disk/staging shortages or unresolved
  child custody *do* consume the retry budget and eventually fail with
  `retry-budget-exhausted`.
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

- **Automatic recovery on Linux:** The worker verifies host boot, PID
  namespace, and process birth before terminating orphaned child groups and
  reclaiming slots. When the shipped Compose worker runs with `init: false` as
  PID 1 in a private PID namespace (required by
  [production deployment](production-deployment.md#choose-ingress)), container
  recreation extinguishes child processes automatically so the new worker can
  safely reclaim their leases and staging holds on startup (exercised by the
  [CHD end-to-end harness](../../scripts/e2e/README.md)).
- **When capacity stays pinned:** Unconfirmed launches, live foreign processes,
  or runs recorded under historical `init: true` deployments remain pinned to
  prevent concurrent writes.
- **Manual repair (last resort):** Stop **all** hosts sharing `DataDirectory`
  and verify no media child processes are running before clearing quarantined
  runs. Never delete admission lease files or reset media/staging accounting
  while hosts are running; follow
  [staging recovery](../architecture/temporary-staging.md#ownership-and-recovery).

## CHD decoder re-verification

After a release changes the native decoder tuple (`RID`, `libchdr` pin, or
native build recipe), stored CHDs require fresh verification before serving.
See [CHD decoder upgrades](production-deployment.md#chd-decoder-upgrades) for
the full rollout order.

1. Open **Storage → Media reconciliation**, select **Retained representations**,
   disable conversion, and set a finite limit—or call
   `POST /api/media/reconciliation/selections` with a fresh `requestId` UUID,
   `filter: "RetainedRepresentations"`, positive `limit`, and
   `conversionRequested: false`.
2. **What it does:** Re-verifies DVD CHDs and production PS1/Saturn CD archives
   from the stored CHD (plus stored CUE/sidecars for CDs) against all recorded
   hashes and boot profiles—no original ISOs/BINs required, and no re-encoding
   or preference changes occur. Earlier decoder proofs remain intact.
3. **Track progress:** Monitor counts and child outcomes in **Jobs** (or
   `GET /api/jobs/{jobId}`). Restarts resume cleanly; failed children do not
   halt the rest of the batch and can be retried after fixing the cause.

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

PS2 ISOs compress to `chd-dvd-canonical/v2` only when matched to a retained
Redump reference (proving DVD-5/DVD-9 physical media). Import references from
the worker before or after uploading the ISO:

```bash
scripts/deployment/compose.sh exec -T romd-worker \
  dotnet romd-worker.dll --import-redump-disc <positive-disc-id>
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
