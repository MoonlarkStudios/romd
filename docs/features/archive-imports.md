# Archive uploads and path imports

ROMD can import individual ROM files, `.zip` archives, and single-volume `.7z`
archives—either uploaded in the browser or read directly from a configured
server folder. Nested `.zip` and `.7z` archives are extracted automatically.

> [!NOTE]
> `.rar` and `.gz` files are recognized as archives but have no extractor:
> each surviving file fails visibly and leaves the job completed with errors.

## How to import

- **Browser upload:** Open **Dashboard → Import files** (or **ROMs**), pick a
  system, and upload your files or archives.
- **Server drop folder:** If your operator configured a drop folder, open the
  **Server folder** tab and choose **Import from server folder**. ROMD moves
  stored files into its library and leaves files that fail or need review in
  place.
- **One-off path import (Admin API):** Managers can submit a server path via
  `POST /api/upload/from-path` in copy mode (default, safe for read-only
  mounts) or move mode. See
  [server configuration](../self-hosting/configuration.md#path-import) for setup
  and mount requirements.

## Reviewing outcomes

Open **Jobs → Upload → Import results** after an import finishes. You can search
by relative filename, filter by outcome, and jump straight to **Catalog → Needs
review** for matched titles (with **Back to import results** returning to your
filtered view).

- **Keep unmatched files:** Retains ROMs that do not match an installed DAT so
  importing a matching DAT later can link them by checksum. If an unmatched ROM
  was rejected, update your catalog and re-import it.
- **Tracked titles only:** Records skipped untracked titles separately from
  failed files.

## Re-imports, deduplication, and move mode

### Copy-mode re-imports and deduplication

Re-running a copy-mode path import reuses unchanged files and complete archives
from earlier imports instead of re-ingesting them:

- Reused items appear as deduplicated with reason `UnchangedSource`, and existing
  tracking choices stay intact.
- Loose CD CHDs deduplicate when their retained representation, BIN owners, and
  catalog binding are still current (a busy proof defers the job; earlier CD CHD
  imports must complete once on this worker to record that proof).
- Changed inputs, missing stored ROMs, mixed imports where another input can
  change catalog admission, and files whose identity cannot be verified run
  through ordinary intake.
- To force full reprocessing in copy mode and refresh the deduplication index,
  pass `"rescan": true` to `POST /api/upload/from-path`.

### Recovery and move mode

- **Safe staging and retry:** Before extracting an archive, ROMD journals the
  source, target directory, and remaining budget. On retry, it clears partial
  output and replays into the same directory; original staged files are only
  deleted after publication succeeds. Policy or corruption errors are permanent,
  while recoverable I/O errors use bounded retries.
- **Path-import staging:** Path imports still copy archives (and, in move mode,
  source files) into the job workspace during the **Copying** phase after the
  API returns. Interrupted copies resume file by file for unchanged originals;
  see [path-import workspaces](../architecture/temporary-staging.md#path-import-workspaces).
- **When move mode deletes originals:**
  - **Drop folder:** Removes each source whose payloads are all stored—including
    `.zip`/`.7z` archives once every extracted member is stored—even if another
    file in the batch failed. Unmatched payloads and unsupported files stay in
    the folder.
  - **One-off API move (`"move": true`):** Requires the batch to succeed and
    every source to store directly, so extracted archives are retained.

## Archive format and safety limits

ROMD enforces strict preflight checks and resource quotas before and during
extraction so malformed or oversized archives fail safely without exhausting disk
or memory.

### ZIP integrity and metadata limits

- Accepts single-volume ZIP and ZIP64 archives (split archives, trailing data
  after the end-record comment, and extra end-record candidates hidden inside
  comments are rejected).
- Central directory caps: **16 MiB** size, **50,000** entries, and **4,000 bytes**
  per encoded member name (**1,000 characters** for journaled relative paths).
  Declared entry counts and directory extents must match actual records.
- Supports Stored and Deflate entries streamed in 64 KiB chunks (no full-file
  memory buffering). Every member must match both its declared uncompressed size
  and CRC32.

### 7z support and limits

ROMD reads `.7z` archives with SharpCompress (`0.50.4`) and pre-validates
raw 7z headers before opening the decoder:

- **Supported coders:** Copy, LZMA, and LZMA2, optionally chained with Delta or
  fixed-memory BCJ filters (x86, PPC, IA64, ARM, ARM Thumb, SPARC, ARM64,
  RISC-V). Solid folders stream once in archive order.
- **Rejected inputs:** Encrypted headers or payloads, split archives (`.7z.001`),
  PPMd, non-linear graphs (`BCJ2`), external metadata streams, missing payload
  CRCs, symbolic links, special files, and hard-link creation.
- **Header and dictionary caps:** **64 MiB** total dictionary memory per
  folder, **16 MiB** each for raw/packed/decoded header buffers, **50,000**
  metadata entries, and **8** coders per chain. Note that these cap headers and
  dictionaries, not total worker RSS across concurrent jobs; cancellation is
  checked between bounded reads rather than by a separate CPU timer.
- **Path portability rules:** Both `/` and `\` act as separators; absolute
  paths, drive letters, path escapes, NUL bytes, duplicate/case-colliding paths
  (including parent directories), Windows device names, trailing dots/spaces,
  and non-portable characters are rejected. Empty files/directories are created
  and anti-items are skipped; timestamps and attributes are not restored.

### Extraction budgets

- **Job-wide entry budget:** Default **100,000** files/directories across the
  workspace (each 1-game `.zip` charges 3 entries: its extraction folder, the
  ROM, and any parent/staging entry).
- **Acceptance preflight:** Path and server-folder imports check a fast lower
  bound immediately (`Import.ExtractionBudgetInsufficient`), then spend up to
  **5 seconds** reading declared archive entry counts on a background thread (to
  avoid hanging requests on slow network mounts). If the preflight times out, the
  job is accepted and the worker enforces the exact budget before extraction.
- **Live enforcement:** Every created file/directory and write chunk is metered
  before hitting disk. Overruns mid-job (for example from nested archives) fail
  permanently because the journaled budget never grows on retry.

For developers: synthetic 7z fixtures live in
[the fixture README](../../tests/Romd.Infrastructure.Tests/Fixtures/SevenZip/README.md),
and backend validation runs `mise run test` and `mise run test:integration`
with a [configured container engine](../development/getting-started.md).
