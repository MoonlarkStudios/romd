# Archive uploads and path imports

ROMD imports individual ROM files, ZIP and ZIP64 archives, and single-volume
7z archives. It also extracts nested ZIP and 7z archives within the
[extraction budgets](#extraction-budgets).

## How to import

| Source | How to start | What happens to the originals |
| --- | --- | --- |
| Your device | Open **Dashboard → Import files** or the import action in **ROMs**. | The upload leaves them on your device. |
| An existing library on the server | Follow [Copy from an existing library](../self-hosting/configuration.md#copy-from-an-existing-library) and submit a copy-mode import as a Manager. | They stay in place. |
| A configured server drop folder | Open **Server folder → Import from server folder**, or let a scheduled check pick up the files. | ROMD removes each source after all of its files are stored. |

## Reviewing outcomes

Open **Activity** to check recent work. The drawer covers the latest 50
unarchived jobs. **Hide** clears a result from the drawer until reload.
**Archive** moves it to archived history, where scheduled cleanup removes
it after 30 days. Use **Jobs** for the full history. Expand **Dates** on
desktop or **Filters** on smaller screens to limit the creation dates in
UTC. Select jobs to see the available bulk actions.

When an upload starts several jobs, review the whole batch. Each archive can
have a different outcome. Open **Import results** for a file-by-file receipt.
Select a total such as **1 not stored** to filter the list. Select it again
to clear the filter. You can also search by relative filename. CSV and JSON
downloads include every recorded file in that job, even when a filter is active.

Follow a file to its ROM details, review a catalog that needs a system, or
open **Catalog → Needs review** for a matched title. Use **Back to import
results** to return to the filtered list.

- **Keep unmatched files:** Retains ROMs that do not match an installed DAT so
  importing a matching DAT later can link them by checksum. If an unmatched ROM
  was rejected, update your catalog and re-import it.
- **Tracked titles only:** Records skipped untracked titles separately from
  failed files.

## Re-imports, deduplication, and move mode

### Copy-mode re-imports and deduplication

A copy-mode rerun can reuse unchanged files and complete archives when ROMD
can verify their source identity and stored results. The receipt shows
`UnchangedSource` and preserves existing tracking choices. A changed source
or missing stored result goes through intake again.

For a mixed copy-mode import, the worker extracts fresh archives and processes
their DATs before checking each unchanged archive. An archive can reuse its
stored members when the source, stored ROMs, and prior tracking still cover the
current catalog. An ambiguous extraction path uses ordinary intake. If a catalog
change requires reprocessing a deferred archive, members that still resolve to
the same stored ROM keep earlier tracking choices and can track newly matched
titles.

To reprocess every source and refresh the deduplication index, pass
`"rescan": true` to `POST /api/upload/from-path`. Loose CD CHDs need a prior
import that recorded the retained CHD, BIN owners, and catalog binding. The job
defers if that evidence is busy and goes through intake if it is stale.

### Recovery and move mode

- **Safe staging and retry:** Before extracting an archive, ROMD journals the
  source, target directory, and remaining budget. On retry, it clears partial
  output and replays into the same directory; original staged files are only
  deleted after publication succeeds. Policy or corruption errors are permanent,
  while recoverable I/O errors use bounded retries.
- **Path-import staging:** After the API returns, the **Copying** phase stages new
  and changed archives and, in move mode, the other source files. The worker
  copies a deferred archive only if it needs to reprocess it after DAT ingestion.
  Interrupted copies resume file by file for unchanged originals. See
  [path-import workspaces](../architecture/temporary-staging.md#path-import-workspaces).
- **When move mode deletes originals:**
  - **Drop folder:** Removes each source whose payloads are all stored—including
    `.zip`/`.7z` archives once every extracted member is stored—even if another
    file in the batch failed. Unmatched payloads and unsupported files stay in
    the folder.
  - **One-off API move (`"move": true`):** Requires the batch to succeed and
    every source to store directly, so extracted archives are retained.

## Archive format and safety limits

Each `.rar` or `.gz` file that reaches extraction is reported as an
unsupported archive in the job receipt. For ZIP or 7z failures, check the
format constraints below before retrying.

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

ROMD validates 7z headers before opening the decoder.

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

| Default limit | What to do if extraction hits it |
| --- | --- |
| **100,000 workspace entries per job**, including staged files and extraction directories | Split the source across import jobs. Split an individual archive if it exceeds the format's own entry limit. |
| **8 archive levels** and **200× expansion per archive** based on its declared expanded size | Flatten nested archives or repackage the input with less compression. |
| **1 GiB kept free** on the workspace volume | Free space on that volume or submit a smaller import. Start a new job after freeing space so ROMD can calculate a new byte budget. |

Path and server-folder imports check the entry budget at acceptance and
spend up to 5 seconds reading declared archive entry counts. If that check
times out, the job can still be accepted. The worker enforces the exact
budget during extraction, and the journaled budget can only shrink on
retry.

For developers: synthetic 7z fixtures live in
[the fixture README](../../tests/Romd.Infrastructure.Tests/Fixtures/SevenZip/README.md),
and backend validation runs `mise run test` and `mise run test:integration`
with a [configured container engine](../development/getting-started.md).
