# Archive uploads and path imports

Uploads and path imports extract ZIP and single-volume 7z archives before file
classification. Nested ZIP/7z combinations use the same extraction queue,
job-wide quota, depth limit and worker-owned recovery journal. RAR and gzip are
classified as archives but have no extractor: each surviving archive receives a
visible failed file outcome, and the job completes with errors. They are never
submitted to ROM ingestion. An archive with a supported extension but the wrong
signature fails extraction instead.

## ZIP integrity and metadata limits

The worker accepts single-volume ZIP and ZIP64 archives. Before the framework
reader materializes entries, a fixed-buffer preflight checks the end records
and walks the central directory. It caps the directory at **16 MiB**, its entry
count at **50,000**, and each encoded member name at **4,000 bytes**; extracted
relative paths still have the 1,000-character journal limit. The directory's
actual records must match its declared count and extent. Contradictory ZIP64
records, split archives, truncated metadata, and trailing data outside the final
end-record comment are rejected. A later complete end-record candidate embedded
in a comment is rejected too, so the framework cannot select an unchecked
directory. One optional central-directory digital-signature record may consume
the remaining bounded directory bytes; its contents do not establish authenticity.

Stored and Deflate members are copied through a 64 KiB buffer, with live byte
quotas applied before writes. Every accepted member must match both its declared
uncompressed length and CRC32. Excess decoded bytes are rejected before they are
written; premature EOF and CRC mismatches fail extraction. CRC32 detects damaged
members and does not provide cryptographic authentication. Single-member
extraction uses a delete-on-dispose temporary file, with the same integrity
checks, rather than buffering the whole member in memory.

## 7z support and limits

The worker uses SharpCompress 0.50.4's managed 7z reader. Supported payload coders
are Copy, LZMA and LZMA2, optionally in linear chains with Delta or the library's
fixed-memory BCJ filters (x86, PPC, IA64, ARM, ARM Thumb, SPARC, ARM64, RISC-V).
Solid payload entries are streamed in archive order through one reader: a solid
folder is decoded once. Directories may be emitted first by that reader. Empty
files and directories are created; anti-items are skipped. Extraction never
creates links or restores archived attributes/timestamps; symbolic links and
special file types are rejected. Hard-link creation is never used.

All output paths treat slash and backslash as separators. Absolute paths, drive
letters, NUL and escapes from the output directory are rejected. Relative paths
must fit the 1,000-character outcome-journal limit (including the workspace prefix
when checked by the step). Duplicate names, normalized aliases, case collisions
and file/directory conflicts fail with the existing archive-collision outcome.
Case aliases in implicit parent directories are also rejected on every platform.
Windows device names, trailing dots/spaces and non-portable filename characters
are rejected for deterministic replay across filesystems.

SharpCompress does **not** expose 7z coder properties through its public archive
API, and its 7z decoder bypasses `ReaderOptions.Providers`. ROMD therefore checks
the original header before opening the archive with the library:

- Dictionaries are capped at **64 MiB in total per folder**, including encoded
  header dictionaries. Properties are checked before decoder construction.
- Raw, packed and decoded header buffers are capped at **16 MiB each**. Metadata
  counts are capped at 50,000 and coder chains at eight coders.
- Encoded headers must have one Copy/LZMA/LZMA2 coder. External metadata streams,
  non-linear graphs (including BCJ2), PPMd, other coders, and missing payload CRCs
  are rejected. PPMd rejection prevents any model allocation.
- Encrypted payloads/headers, split names such as `.7z.001`, truncated inputs and
  invalid header/payload CRCs fail with `InvalidDataException`. No passwords or
  sibling volumes are opened.

These bounds limit dictionaries and header parsing, not the entire worker's RSS
or concurrent jobs' aggregate memory. Decoder probability tables, metadata objects
and the 64 KiB copy buffer are additional bounded allocations. The guard is
coupled to the pinned 7z format/library behavior; a dependency upgrade must retain
its rejection tests. There is no separate CPU deadline for managed 7z decoding;
cancellation is checked between bounded reads.

Declared sizes/counts feed expansion and budget preflight; the compressed size is
the source archive's physical length, because solid 7z entries have no individual
compressed size. Before the first archive is extracted, the worker checks the
whole workspace against the job-wide entry budget (by default the 100,000-file
import limit): staged files and folders, plus each archive's extraction folder
and declared entries, must fit. A one-game ZIP therefore needs three entries, so
a workspace that cannot fit fails permanently before any output is created.
Path and server-folder imports run the same check when the request is accepted,
before anything is copied. Staged files and folders plus one folder per archive
is a lower bound that needs no archive reads, so a selection already over it is
rejected with `Import.ExtractionBudgetInsufficient` immediately. A copy-mode
path import counts only the archives it copies, because files read in place take
no workspace entries; the source file-count limit still counts every file. Acceptance then
reads declared entry counts on a background thread and waits at most five
seconds for them, because opening an archive or reading its metadata on a
network mount can block without observing cancellation. A proven overrun is
rejected the same way. If the five seconds run out first, the import is accepted
and the worker's check rejects it before extraction; the abandoned read finishes
on its own and its result is discarded. Each host runs one such read at a time,
so a request that finds one still running skips the read and keeps only the
lower bound. The host logs a warning when a request stops waiting, and when
a request skips because a read has run for a minute or more, which usually
means the import source is not responding. It also logs how an abandoned read
ends. Server-folder checks read counts for the likely selection before
taking the folder's acceptance lock; under the lock they reuse only counts for
unchanged files and never read an archive.
Enforcement remains live: every created file/directory (including implicit
parents) charges an entry, and each write chunk charges bytes before it reaches
disk. An entry or byte budget overrun that still happens mid-job, such as from a
nested archive, is a permanent failure because the journaled budget never grows
on retry. Single-entry extraction returns a delete-on-dispose temporary file
rather than buffering the member in memory. Neither extractor's single-entry API
has a production caller or a quota parameter; production import uses the
quota-enforcing whole-archive operation.

## Recovery and move mode

Open **Jobs → Upload → Import results** to review a finished import. Search the
relative filenames or filter the recorded outcomes. The receipt links to stored
ROMs and catalog routing and retains the original outcome after a file or
catalog changes. A failure before classification appears in the job errors.
For managers and administrators, a matched game opens the exact title in
**Catalog → Needs review**. Use **Back to import results** to return to the
receipt with its outcome and filename filters.

**Keep unmatched files** retains unmatched ROMs for review. Importing a matching
DAT can link a retained file by checksum. For an unmatched ROM that was rejected,
check the catalog and import the original file again. **Tracked titles only**
shows skipped ROMs separately from failed files.

Re-running a copy-mode path import can reuse unchanged files and complete
archives already stored by an earlier import. Their members appear as
deduplicated with the reason `UnchangedSource`, and the worker leaves existing
tracking choices in place. Changed inputs, missing stored ROMs, and files whose
identity cannot be verified use the ordinary import path. Tracked-only imports
always check the current tracked selection. Move and server-folder imports
continue to process their source files.

A loose CD CHD appears as one deduplicated source when its retained representation,
all BIN owners, and exact catalog binding are still current. The worker checks
that binding after processing DATs. An ambiguous match goes through ordinary
intake to determine the outcome with the current catalog. A busy proof defers
the import until the worker can check the binding. Earlier CD CHD imports
need a successful import with this worker to establish that proof.

A mixed import can re-extract an unchanged archive when another input can change
catalog admission or its extraction path. Ordinary intake applies the job's
tracking mode.

Set `"rescan": true` in a `POST /api/upload/from-path` request to process every
source in that copy-mode import. Verified successful outcomes can refresh the
index for later imports. After a worker restart, a recovered outcome can refresh
the index when the current attempt can verify its source. A rescan can track
matching titles again when tracking is enabled for the import.

Before extraction mutates output, the journal records the retained source, chosen
target and pre-attempt quota. A retry removes a partial target and replays the
same archive into the same directory. Publication precedes staged-source deletion;
depth and cumulative quotas survive replay. Policy/corruption failures are
permanent; recoverable I/O failures use the existing bounded retry protocol.

Path imports stage a copy even in move mode. The worker makes that copy in the
job's Copying phase, after the request has returned, and resumes it file by
file if the attempt is interrupted. It keeps a finished copy only while the
copy and its original are both unchanged, and copies the in-flight file, any changed original and
anything else it cannot vouch for again, as
[path-import workspaces](../architecture/temporary-staging.md#path-import-workspaces)
describes. Cleanup checks that originals are
unchanged and still inside the allowed source. For the configured drop folder,
a completed import removes each source whose payloads are all stored. This
includes ZIP and 7z files whose complete extraction and every extracted file's
storage are recorded, even when another source in the batch had errors.
Unmatched payloads and unsupported files leave their originals in the folder.
A one-off move through the path-import API requires a successful batch and
a direct storage outcome for each source, so it retains extracted archives.

Synthetic fixtures, exact 7-Zip commands and header transformations are documented
in [the fixture README](../../tests/Romd.Infrastructure.Tests/Fixtures/SevenZip/README.md).
Backend qualification runs `mise run test` and `mise run test:integration` with
the [configured development container engine](../development/getting-started.md).
The existing process-kill probe qualifies ZIP; 7z has deterministic
partial-output and persisted-upload replay coverage.
