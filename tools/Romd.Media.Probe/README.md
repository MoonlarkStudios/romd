# Media pipeline probe

`Romd.Media.Probe` is an opt-in qualification and measurement CLI for ROMD's
media decoders, encoders, supervision, staging, and VFS read paths. It never
imports games into your library or mutates production databases.

Build/publish before running:

```bash
dotnet build tools/Romd.Media.Probe -c Release
# Or publish beside media-worker/:
dotnet publish tools/Romd.Media.Probe -c Release --no-self-contained -o /absolute/probe
```

**Global safety rules:** Paths must be absolute and free of symlink aliases;
outputs must point to a **new** report path outside inputs/tools; `Status: passed`
is the only completion signal (`in-progress` is a checkpoint). Keep private
fixtures, configs, and raw receipts out of Git.

## Modes at a glance

| Surface | Flags | Section |
| --- | --- | --- |
| **CD / PS1 / Saturn** | `--chd-cd-inspection-probe`, `--chd-cd-cue-regeneration-probe`, `--chd-cd-roundtrip-probe` | [CD track inspection](#cd-track-inspection), [CUE regeneration](#cue-regeneration-measurement), [CD round trips](#cd-encoding-round-trips) |
| **Original CD / VFS load** | `--chd-cd-qualification-probe`, `--chd-cd-vfs-load-probe`, `--chd-cd-interactive-read-probe` | [Original CD qualification](#original-cd-fixture-qualification), [VFS decode capacity](#ps1-vfs-decode-capacity), [Interactive reads](#mixed-track-interactive-https-reads) |
| **CD recipes & boot** | `--chd-cd-recipe-probe`, `--ps1-cd-identification-probe` | [PS1 recipe & boot](#ps1-recipe-comparison-and-boot-diagnostics) |
| **PS2 DVD / Custody** | `--chd-inspection-probe`, `--chd-encoding-probe`, `--custody-probe`, `--chd-recipe-probe` | [DVD inspection & encoding](#dvd-inspection-and-encoding), [DVD CHD recipes](#dvd-chd-recipe-measurements) |
| **PSP UMD** | `--chd-encoding-probe` (`Mode: "psp"`) | [PSP UMD qualification](#psp-umd-qualification) |
| **GameCube / Wii RVZ** | Default mode, `--inspection-probe`, `--iso-inspection-probe`, `--encoding-probe`, `--recipe-probe` | [Inputs](#inputs), [Evidence](#evidence), [Limits](#limits), [Recipe measurements](#recipe-measurements) |
| **Supervisor & staging** | `--supervisor-probe`, `--staging-probe`, `--extraction-probe` | [Limits](#limits) |

---

## CD track inspection

`--chd-cd-inspection-probe <config.json> <new-report.json>` measures standalone
v5 CD CHDs sequentially through the concrete supervisor and packaged
`media-worker/` without mutating inputs (budget temporary space for the largest
input; 600 s wall/CPU limits).

```json
{
  "NativeDirectory": "/absolute/build/libchdr/osx-arm64",
  "DataDirectory": "/absolute/new-cd-probe-data",
  "SourceDescription": "Describe the independent oracle and retain its catalog/source digest",
  "Inputs": [
    {
      "ChdPath": "/absolute/disc.chd",
      "ExpectedTracks": null
    }
  ]
}
```

- All properties are required (use explicit `null` for `ExpectedTracks` when no
  independent per-track oracle exists). When supplied, `ExpectedTracks` is a
  complete array of `{ Number, BinBytes, Sha1, Md5, Crc32 }` in lowercase hex
  (do not include CUE entries; multi-track source BINs cannot compare against
  single-track projections).
- Bounds: `1 MiB` config, `16` inputs, `99` expected tracks per input. See
  [media processing](../../docs/self-hosting/media-processing.md#cd-inspection-and-compressed-only-uploads)
  for supported CHD geometry. Measures container/track bytes only.

```bash
dotnet build tools/Romd.Media.Probe
dotnet tools/Romd.Media.Probe/bin/Debug/net10.0/Romd.Media.Probe.dll \
  --chd-cd-inspection-probe /absolute/configuration.json /absolute/new-report.json
```

## CUE regeneration measurement

`--chd-cd-cue-regeneration-probe <config.json> <new-report.json>` runs offline
against a `passed` `--chd-cd-inspection-probe` receipt (`1`–`16` rows, under
`CorpusDirectory`), a DAT (`32 MiB` / `20,000` entries max), and a CUE archive
(`16 MiB` compressed / `32 MiB` uncompressed / `20,000` members max; CUEs up to
`64 KiB` matching DAT size/CRC32/MD5/SHA1):

```json
{
  "CorpusDirectory": "/absolute/read-only-corpus",
  "SourceDescription": "Describe the official metadata source and capture its acquisition receipts",
  "InspectionPath": "/absolute/passed-inspection.json",
  "InspectionSha256": "<64 lowercase nonzero hex characters>",
  "DatPath": "/absolute/standard-playstation.dat",
  "DatSha256": "<64 lowercase nonzero hex characters>",
  "CueArchivePath": "/absolute/original-cues.zip",
  "CueArchiveSha256": "<64 lowercase nonzero hex characters>"
}
```

Formats UTF-8 (no BOM), CRLF, quoted filenames, `INDEX 00/01` for stored
pregaps, and explicit virtual gaps/postgaps for 1-BIN-per-track layouts. Keeps
unsupported/ambiguous inputs in the overall denominator.

## CD encoding round trips

On Linux (as an ordinary user with `/usr/bin/nice`, `/usr/bin/prlimit`, and
`media-worker/` beside the probe), runs the CD archive workflow against
synthetic `libchdr-final` fixtures (`~1 GiB` writable scratch):

```bash
dotnet publish tools/Romd.Media.Probe -c Release --no-self-contained -o /absolute/probe
dotnet /absolute/probe/Romd.Media.Probe.dll --chd-cd-roundtrip-probe \
  /absolute/fixtures /absolute/libchdr /absolute/chdman \
  /absolute/new-data /absolute/new-report.json
```

Covers single-BIN, multi-BIN, two-track partial-hunk (MODE2/audio,
stored/virtual pregaps, unaligned lengths), and single-track raw MODE1 cases;
verifies whole-BIN hashes, CUE/sidecar retention, `124`-byte output cap
rejection, active-encode cancellation, and slot reuse. Qualifies the synthetic
envelope only—not real discs or delivery.

## Original CD fixture qualification

On native Linux, `--chd-cd-qualification-probe <config.json> <new-report.json>`
measures operator-supplied original CUE/BIN sets (the initial real-disc PS1
gate; synthetic coverage does not satisfy it).

```json
{
  "SourceDescription": "Trusted DAT publisher/revision and fixture provenance",
  "FixtureKind": "real",
  "NativeDirectory": "/absolute/libchdr/linux-x64",
  "ToolDirectory": "/absolute/chdman/linux-x64",
  "DataDirectory": "/absolute/new-data",
  "Inputs": [
    {
      "Name": "data-only",
      "FixtureDirectory": "/absolute/readonly-disc",
      "CueName": "original.cue",
      "Sidecars": [],
      "DatPath": "/absolute/trusted-ps1.dat",
      "DatSha256": "<64 lowercase hex digest of the independently obtained DAT>",
      "DatEntryName": "<exact unique DAT game name>",
      "MaximumOutputBytes": 1073741824
    }
  ]
}
```

- **Required config:** `FixtureKind` (`real` or `synthetic`), normalized
  absolute paths outside inputs/tools, max `1 MiB` config, `16` cases, `16`
  sidecars/case.
- **DAT rules:** Max `64 MiB` XML (`DOCTYPE` ignored, entities fail); unique
  `DatEntryName` must account for every CUE BIN (full size/CRC32/MD5/SHA1 match;
  multi-track BINs match as one whole file) plus any named CUE/sidecars.
- **Renamed BINs:** Supply an optional complete 1:1 `DatBinNames` map plus
  optional `CatalogCueName` (recorded separately as `CatalogCueReference`, never
  matched against the original CUE):

  ```json
  "DatBinNames": { "original.bin": "Catalog title.bin" },
  "CatalogCueName": "Catalog title.cue"
  ```

- **Staging & output:** Uses the `64`-file staging pool (originals + request/CUE
  + `MaximumOutputBytes` + headroom). Temporary CHDs delete after verification;
  originals are never modified.

```bash
dotnet build tools/Romd.Media.Probe -c Release
dotnet /absolute/repo/tools/Romd.Media.Probe/bin/Release/net10.0/Romd.Media.Probe.dll \
  --chd-cd-qualification-probe /absolute/configuration.json /absolute/new-report.json
```

## PS1 VFS decode capacity

`--chd-cd-vfs-load-probe <qual.json> <new-qual-report.json> <new-load-report.json> <seconds:1800..86400>`
requires a Testcontainers PostgreSQL engine. It encodes/verifies using the
qualification config above, retains CHDs in raw CAS (original BINs stay outside
CAS), and runs ≥ 30 minutes of full/range HTTP VFS reads under default `4`
active / `2` idle / `64 MiB` decoder limits, including controlled saturation,
cancellation, and recovery. Authentication and flat VFS lookup are test doubles;
does not qualify TCP/TLS, mounts, or gameplay.

## Mixed-track interactive HTTPS reads

`--chd-cd-interactive-read-probe <qual.json> <new-qual-report.json> <new-interactive-report.json> <seconds-per-load-phase:300..1800>`
requires at least one mixed data/audio input. Publishes to disposable
PostgreSQL/CAS behind a pinned ephemeral Kestrel HTTPS server with real VFS
credentials, measures isolated `4 KiB` / `64 KiB` / `1 MiB` ranges across start,
hunk boundary, sector `150`, and EOF, then runs `500 ms` fixed interactive
arrivals (max `8` outstanding, `120 s` deadline) across `60 s` idle, `4` bulk
readers, `6` bulk readers, and `60 s` recovery.

## PS1 recipe comparison and boot diagnostics

- `--chd-cd-recipe-probe <config.json> <new-report.json>`: Benchmarks the
  4-candidate matrix (`cdzs` / `cdzs,cdfl` @ 8 frames, MAME default @ 8 frames,
  `cdzs,cdfl` @ 16 frames) with fresh whole-BIN verification, 3 sequential reads,
  and 10,000 random `4 KiB` trials (`1,000` warmups; warm uncontrolled OS cache).
- `--ps1-cd-identification-probe <config.json> <new-report.json>`: Runs DAT
  checks and bounded PS1 boot recognition only (`cdrom:` root-relative paths,
  DOS EOF terminator, mixed-disc PVD size).

See [PS1 compression](../../docs/self-hosting/media-processing.md#ps1-original-disc-compression)
and [PS1 Compose drill](../../scripts/e2e/README.md#ps1-original-disc-recovery).

## DVD inspection and encoding

- **`--chd-inspection-probe <config.json> <new-report.json>`:** Tests supervised
  `libchdr` inspection (`NativeDirectory`, `InputChd` ≤ 1 MiB, `OracleIso` ≤ 16
  MiB, fresh `DataDirectory`) across valid handshakes and hash/identity rejection
  controls.
- **`--chd-encoding-probe <config.json> <new-report.json>`:** Exercises Linux
  DVD encoding (`Mode`: `synthetic` with 16/64 MiB oracle, or `ffx`/`gt4` under
  `ROMD_FIXTURES`; fields: `SourceIso`, `OriginalHostPath`, `ExpectedSource`,
  `ToolDirectory`, `NativeDirectory`, `WorkerPath`, fresh `DataDirectory`).
  Reserves source + output together, enforces sealed tool identity, and verifies
  decoded logical digests in a separate child.
- **`--custody-probe`:** Accepts `DiscKind: dvd` with `Chd` inputs (`Mode`,
  `OriginalHostPath`, `ExpectedSource`, `MaximumOutputBytes`, `ToolDirectory`,
  `NativeDirectory`, plus `Operation`, `DataDirectory`, `InputIso`,
  `ProductionWorker`, `JobId`). Exercises live `fd3` lock/nonempty output
  checks (`assert-held`) and foreign-container PID-1 extinction recovery
  (`recover`, requiring direct non-root Linux PID 1 without an init/shell
  wrapper).

## Inputs

The default GameCube/Wii RVZ read-pipeline harness runs against read-only
operator-supplied images in a disposable raw-policy CAS (deleted on exit):

```bash
dotnet build tools/Romd.Media.Probe -c Release
```

Prepare an independent DAT-verified ISO oracle (for example using `nodtool
convert --md5 -d <redump.dat> <input.rvz> <oracle.iso>`; historical 2026-09-30
probes used `nodtool v2.0.0-alpha.12`) plus a differently encoded RVZ fixture:

```json
[
  {
    "Name": "GameCube",
    "UploadedRvz": "/path/to/input.rvz",
    "NormalizedRvz": "/path/to/normalized.rvz",
    "Iso": "/path/to/oracle.iso",
    "Dat": "/path/to/redump.dat",
    "DatId": "697"
  }
]
```

*(Historical note: early scratch fixtures written by `RVZSharp 1.0.0+2745298d`
needed GameCube disc-type `1` header patching before `nodtool` verification;
never patch retained CAS bytes or apply that workaround to other writers.)*

Run from a scratch directory (on macOS/Rancher Desktop, bind `/private/tmp` for
host mounts):

```sh
dotnet /absolute/repo/tools/Romd.Media.Probe/bin/Release/net10.0/Romd.Media.Probe.dll \
  /absolute/path/fixtures.json /absolute/path/results.json
```

## Evidence

The default RVZ harness verifies:

- Full ISO oracle hashes (CRC32/MD5/SHA-1/SHA-256) and DAT match.
- Supervised `RvzVerifier` (`rvz-disc-supervised/v1`) and shared temporary
  staging (`BoundedStaging: true`) before CAS publication.
- Full decoded hashes plus deterministic random, block-boundary, partition, and
  EOF reads (including `>4 GiB` offsets for Wii).
- Concurrent readers, cancellation, blocked-read isolation, malformed headers,
  and truncated backing streams.
- `ConsumerVfsEndpoints` / `ConsumerVfsService` range, ETag, `If-Range`,
  `HEAD`, `PROPFIND`, and `416` behavior (verifying no content reader opens on
  metadata/bodyless responses).

## Limits

The default RVZ harness runs in-process with fake catalog/auth and warm OS
caches; it does not test TCP/TLS, rclone, mounts, WAN, gameplay, or database
persistence. Additional targeted modes:

- **`--inspection-probe <fixtures.json> <report.json>`:** Checks `UploadedRvz`
  against `Iso`/`Dat` via the supervised child and verifies staging cleanup.
- **`--iso-inspection-probe`:** Same fixture format with added `NintendoKind`
  (`gamecube`/`wii`), `StandardKeyPartitions`, and `KoreanKeyPartitions`; checks
  `nintendo-iso-supervised/v1` and `nintendo-iso/v1`.
- **`--encoding-probe <config.json> <new-report.json>`:** Encodes GameCube/Wii
  (`Fixtures`, `OracleExecutable`, `OracleSha256`, `InputFormats` starting with
  `original`, `Repetitions` 1–4 default 2, optional `RetainArtifactsDirectory`,
  or `QualifiedReport` on Linux instead of `OracleExecutable`). Verifies
  deterministic outputs via a fresh child and `nodtool` (including `nodtool
  extract` plaintext comparison for Wii), plus cancellation/setup-fault recovery
  via `RecoveryIso` (≤ 8 MiB synthetic ISO; export GC fixture with
  `ROMD_MEDIA_GC_RECOVERY_FIXTURE_EXPORT`). On Linux, samples `/proc` RSS and
  thread nice `10`–`19` at 100 ms intervals; use disk-backed staging for full
  Wii ISOs that exceed a 4 GiB tmpfs.
- **`--supervisor-probe <config.json> <new-report.json>`:** Runs inside the
  final Linux worker image as non-root PID 1 (no init/shell parent, network
  disabled, read-only root/inputs; `ProductionWorker`, `FaultWorker`,
  `InputsDirectory`, `OracleIso`, optional `ExitedLeaderRepetitions` 12–4096).
  Verifies subreaper status, `DATA` (1 GiB reject vs 2 GiB accept) and `GC` (512
  MiB reject vs 1 GiB accept) enforcement, deadlines, cancellation, and orphan
  cleanup.
- **`--staging-probe [report.json]`** and **`--extraction-probe [report.json]`:**
  Media-free multi-process custody and ZIP extraction crash-recovery probes run
  by `mise run test` (see [temporary staging](../../docs/architecture/temporary-staging.md)).

## Recipe measurements

`--recipe-probe <spec.json> <result.json>` benchmarks one already-encoded RVZ
artifact (`{ Name, Artifact, Iso, Dat, DatId }`) across 3 full-decode comparisons
and 1,000 first/repeat read pairs per workload (`4 KiB`, `64 KiB`, `1 MiB`,
chunk boundaries, `EOF`) via both the decoder and VFS TestServer.

- Run one candidate per fresh process for external peak RSS (includes full
  probe process). On macOS sandboxes, check the
  [file-watcher startup issue](../../docs/development/known-issues.md#media-recipe-probe-can-stall-during-host-startup-in-the-macos-sandbox)
  before retrying startup stalls.
- Test report-path symlink/hard-link protection with:

  ```sh
  python3 tools/Romd.Media.Probe/test-recipe-reports.py \
    /absolute/repo/tools/Romd.Media.Probe/bin/Release/net10.0/Romd.Media.Probe.dll \
    /absolute/path/new-safety-evidence
  ```

*(Historical 2026-10-01 baseline: zstd level 19 / 128 KiB chunks was selected as
`rvz-canonical/v1` over level 22, 512 KiB/2 MiB chunks, and LZMA.)*

## PSP UMD qualification

`--chd-encoding-probe <config.json> <new-report.json>` with `Mode: "psp"`
qualifies complete operator-supplied PSP UMD ISOs (`SourceIso`,
`OriginalHostPath: null`, complete `ExpectedSource`, `ToolDirectory`,
`NativeDirectory`, packaged `WorkerPath`, fresh `DataDirectory`, `Dat`,
`DatSha256`, `DatEntryName`, `RecipeId: "chd-dvd-canonical/v2"`).

Enforces 600 s inspection and 1200 s CHD encode CPU/wall budgets, wrong-tool-pin
rejection, stopped custody checks, independent full-hash decode verification,
and raw-CAS read checks. Copy the built probe and `media-worker/` to a separate
private directory before long runs so concurrent builds do not replace
assemblies mid-run.

## DVD CHD recipe measurements

`--chd-recipe-probe <spec.json> <new-report.json>` benchmarks one externally
encoded DVD CHD candidate (`SourceRevision`, `Hardware`, `Artifact`, `Iso`,
`Dat`, `DatEntryName`, `ExpectedSource`, `NativeDirectory`, `ToolDirectory`,
`EncodeReceipt`, `EncodeReceiptSha256`, `ExpectedHeader`,
`SequentialRequestBytes`) across 3 random trials (`1,000` warmups + `10,000`
`4 KiB` aligned reads, seed `123456`) and 3 sequential trials with a `250 ms`
RSS/managed-heap sampler.

- `EncodeReceipt` must record `{ SourcePath, CandidatePath, ToolPath, Source,
  ArtifactBytes, ArtifactSha256, ToolIdentity, Arguments, ElapsedSeconds,
  StartedUtc, EndedUtc, ExitCode }` using only paired `-i`, `-o`, `-np`,
  optional `-c`, and `-hs` arguments.
- Enforces `64 KiB` / depth `12` strict JSON bounds, `ChdDvdLimits.Preflight`,
  symlink-free absolute paths, `Ctrl-C`/`SIGTERM` cleanup, and full-quartet
  reconstructed verification. Warm OS cache only; does not establish RSS caps,
  gameplay, or release qualification.
