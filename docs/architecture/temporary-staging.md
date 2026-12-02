# Shared temporary staging

`LocalTempFileFactory` stages ROMs, DATs and artwork beneath
`Romd:DataDirectory/temp/staging-v1`. All hosts using that directory share one
file-count and reserved-byte budget. A process-local semaphore is insufficient
for the split admin/worker topology.

## Configuration

`Romd:MaxUploadBytes` also bounds a single factory-staged file (64 GiB fallback,
matching the upload default). `Romd:TempStorage` configures:

| Setting | Default | Meaning |
| --- | --- | --- |
| `MaximumFiles` | 64 | Live or unreclaimed staging slots across the directory |
| `MaximumBytes` | 128 GiB | Sum of reserved payload bytes across those slots |
| `MinimumFreeBytes` | 1 GiB | Volume headroom required when admitting/growing a reservation |
| `AdmissionTimeoutSeconds` | 5 | Maximum capacity/metadata-lock wait per attempt |
| `CopyTimeoutSeconds` | 3,600 | Deadline for a cooperative source copy after admission |

Configure all participating hosts consistently. The shared ledger records the
file-count, total-byte and individual-file ceilings; a conflicting host fails
closed while any owner remains live. Once every old reservation can be reclaimed,
an empty pool can adopt new ceilings. Byte budgets cannot be smaller than the
single-file limit. Changes do not require a database migration.

Known stream lengths reserve their remaining bytes before copying. Unknown
streams reserve in 8 MiB increments, capped by the single-file limit, before
writing the next bytes. Read buffers are 128 KiB per admitted copy. Completed
temporary files keep their reservations until disposed, including while later
decoding, CAS staging and database publication use them.

Every staging copy computes artifact SHA-256. ROM preparation chooses DAT hashing
from a bounded prefix and filename: ordinary ROMs compute SHA-1, MD5
and CRC32 during that same copy; encoded RVZ containers compute those hashes from
the verified logical output instead. DATs and artwork require only artifact
SHA-256. RVZ detection uses four bytes; ISO/GCM/Wii candidates extend to 32 bytes
to inspect disc magic before media admission. Prefix detection supports
non-seekable inputs and never loads a decoder.

ROM ingestion uses that same prefix to reserve RVZ inspection capacity before
reserving staging space or copying the remaining bytes. A queued file that misses
inspection admission reads only its bounded detection prefix and produces no staged
payload. Admitted files hold the reservation through their copy and complete
verification; they release it before catalog queries and database publication.
Staging failure or cancellation also releases the inspection reservation.
Ordinary ROMs do not resolve the RVZ verifier or reserve inspection capacity.
Admission waits and copy deadlines are separate; waiting for an inspection slot
does not consume the admitted copy's deadline.

Free-space checks choose the deepest matching mounted volume. They account for
reserved but unwritten staging bytes before admitting more work. Headroom is a
point-in-time guard; it cannot prevent unrelated applications or CAS writes from
consuming the same disk. Copy/write failures still trigger cleanup.

## CD descriptor staging

The experimental CD workflow additionally uses
`Romd:DataDirectory/temp/cd-cue-staging-v1` for generated tool descriptors.
chdman selects its parser by extension, so these payloads are `slot-N.cue`.
Original CUEs, BINs, sidecars, requests and CHD outputs use ordinary staging.
This small pool has its own ledger: the configured `MaximumFiles`, at most
512 KiB per descriptor (also capped by `MaxUploadBytes`), and a byte ceiling of
the smaller of configured `MaximumBytes` and descriptor limit × `MaximumFiles`.
At defaults this adds at most 32 MiB of reserved payload beyond ordinary staging.
Both pools enforce configured free-space headroom against their own outstanding
reservations; this is not a combined volume quota.

The same exclusive leases, guarded accounting, sealing, hold and recovery
protocol applies. Descriptor holds are `slot-N.cue.quarantine`, and recovery
requires that exact path under the named descriptor pool. Do not rename a normal
staging payload or create an unaccounted alias to obtain a `.cue` suffix. Hosts
that cannot recognize a new descriptor hold must leave it pinned.

## Ownership and recovery

Stable `slot-N.lease` files remain in place. An exclusive `FileShare.None` handle
owns each slot for its full lifetime; never delete or rename lease files while
hosts are running. A separate short-lived `accounting.lease` serializes budget
changes, reclamation and atomic replacement of `reservations.json`.

Payload bytes live in `slot-N.data`. The ledger reservation is published before
creating or extending a payload. Each subsequent admission checks abandoned
reservations: only acquiring the slot's exclusive lease permits deletion and
reuse. Age alone never establishes abandonment. An abruptly killed process loses
its OS lease; another process then deletes the old payload before reclaiming its
reservation. Both completed-file and mid-copy crashes are qualified.

Before a media child starts using a staged payload, ROMD creates and flushes a
`slot-N.data.quarantine` hold. Inspection cannot start if that hold cannot be
established. The hold is removed only after the child, descendants, readers and
monitor have stopped. If cleanup or hold removal cannot be confirmed, the source
and its reservation remain in quarantine; disposal does not return that capacity.
The live process retains the lease, and guarded reclamation skips the marker even
after the owner exits. All hosts sharing staging must use this protocol version.

Encoder output uses a writable reservation from this same pool. Its complete
per-input cap is reserved before the child starts, and both input and output
receive durable holds. The inspected GameCube/Wii kind selects the canonical
output bound: Wii additionally reserves sector hash exceptions, partition splits
and tables. A cap beyond the media artifact limit is rejected before output
reservation or child launch. RVZ inputs are decoded positionally, without another
full ISO staging copy. After confirmed cleanup, measured output is sealed into
a readable artifact and its reservation shrinks under the accounting guard to
the exact artifact length. The lease remains owned through verification and
publication. Failed sealing never transfers ownership; uncertain cleanup
quarantines both paths. A writable output has no fabricated identity or logical
hashes before it is measured.

Convergence reserves its source, complete output bound and any separate
verification payload as one all-or-none aggregate before copying from CAS. A
capacity miss retains no partial aggregate. Verification currently streams the
encoded output without another staged ISO, so its additional payload charge is
zero. Source and output leases last through verification and database publication;
processing capacity is released after confirmed cleanup and before publication.
The job's separate durable CAS source dependency protects retries from GC.

Versioned media holds identify their exact run record under
`temp/media-runs-v1`. Guarded recovery removes only a matching hold after the
media runtime proves stop or extinction of the recorded Linux namespace incarnation,
and acquires the staging slot and accounting leases. Unknown, legacy or
mismatched holds remain pinned; an expired job claim or process age is never
enough. See [media recovery](../self-hosting/media-processing.md#recovery) for the process and
original admission-lease proof.

Unresolved quarantine requires operator repair. Stop every host using the
directory and confirm its media children cannot use the payload before removing
a quarantine marker. The next guarded admission acquires the exclusive lease,
deletes the old payload and reclaims accounting. Never erase accounting or remove
the marker while a child may still use the source. Process-kill tests do not
establish power-loss durability.

Source failure, size rejection, caller cancellation and copy deadlines remove
partial payloads. Disposal is idempotent. A failed delete or accounting update
does not pretend capacity was returned: the owner lease closes, the failure is
logged, and later admission retries guarded reclamation. Missing/corrupt
accounting fails closed; do not erase accounting to force admission while data or
live owners remain. Filesystem permissions or damaged accounting require operator
repair with the hosts stopped.

This protocol requires exclusive file opens and atomic rename semantics on the
shared filesystem. It was exercised on macOS ARM64 and the Linux ARM64 runtime's
local filesystem. Do not infer NFS/SMB or power-loss durability from those results.
The probe kills processes; it does not simulate a power cut or corrupt disk.

## Scope and migration

During upload ingestion, exhausted staging slots/bytes, free-space admission,
accounting-lock admission and decoder slots raise a typed capacity signal. The
upload executor catches retryable failures within each parallel file action,
lets admitted inspections finish, and persists completed file outcomes before
requesting a durable retry. The first delay is 15–30 seconds; attempts without
progress double that delay, capped at 15–30 minutes with jitter. The job claim and dispatch
record publish that schedule atomically; workers cannot claim it before it is due.
The delay is refreshed after the final outcome flush, so progress persisted only
in that flush also gets the initial 15–30 second delay.
Capacity pressure adds neither a failed file outcome nor a permanent job error
before the retry budget is exhausted. Uploads persist a deferral count, timestamp
and last reason, also exposed as a transient job diagnostic. The count tracks
consecutive deferrals without a newly durable outcome. A successful journal flush,
or recovery of outcomes ahead of the aggregate checkpoint, resets that count.
Eight deferrals without progress are allowed; another stalled request fails the
job with its last reason after completed siblings have been flushed. With no
progress, the scheduled delays total roughly 46–92 minutes before exhaustion;
actual attempt durations add to that window. Progress-making uploads can exceed
eight total deferrals. Retrying only unfinished files prevents a queued inspection
from repeatedly cancelling the files that already hold capacity.
A previously deferred upload older than 24 hours from its first deferral also
fails on re-entry. Time spent importing before the first deferral does not
consume that window.
This is a total retry-age ceiling, including time spent making progress after
the first deferral. Large disc batches on slow hosts can reach it; completing a
file replenishes the stall budget but does not restart the 24-hour window.
Dispatch diagnostics retain the last deferral reason. Cancellation and restart
regressions cover this policy. Retry history is part of the current fresh schema;
new durable progress replenishes the stall budget. An attempt whose only durable progress is its
final outcome flush retries after 15–30 seconds; stalled attempts keep
exponential backoff.

After admission, a staging copy or RVZ inspection that exceeds its file deadline
is a permanent file failure. A dedicated media child that exits without a valid
bounded inspection result is also a file failure. The supervisor records bounded
diagnostics and joins the child before releasing capacity; see
[media processing](../self-hosting/media-processing.md). These failures
leave sibling files eligible to run. Shared admission shortages remain deferrable.
An explicit database data/constraint rejection or transaction rollback is a
known failed commit; only a missing acknowledgement requires outcome recovery.

The accepted workspace remains under job ownership across deferral and host
restart. On redelivery, ingestion skips recorded relative-path/kind pairs and
rebuilds aggregate counts and file errors from the complete outcome ledger.
Retries of an ambiguously acknowledged outcome batch reuse its IDs. A cancelled
job cannot be claimed again; terminal workspace cleanup remains the runner/orphan
cleanup protocol's responsibility. The creator's unidentified-upload permission
is reevaluated on each attempt.

Corrupt media, size violations, overlong outcome paths, inconsistent accounting
and configuration mismatches are permanent failures. Admission shortages and
admission timeouts use bounded capacity retries. Only an unacknowledged transaction commit is
classified as an uncertain publication; a pre-commit outcome/flush failure is
classified directly. Unreadable outcome journals also use an uncertain recovery
signal and the same durable scheduling
protocol. Successful upload ingestion now commits its member outcome in the
content transaction; a redelivery reads that outcome before opening the input.
Archive extraction has separate worker-owned recovery checkpoints
(`{jobId}.extraction.json` beside the workspace), with source retention until
output publication and guarded workspace cleanup. The checkpoint is an
append-only JSON Lines log: a header with the policy, opening quota and staged
archives, then pending work as that set minus completions. It appends the
chosen output path before extraction and the completed output, remaining quota
and nested queue before the source is unlinked; a retry rebuilds only its own
partial output. Each record reaches the OS before its effect, and fsync runs
about once a second and when the queue drains. It covers worker/process
interruption, not power-loss durability, and a changed extraction policy,
workspace location or unknown checkpoint format fails closed. A version 1
checkpoint (one JSON document from an older worker) is validated by its
original rules under the workspace lock, then atomically replaced by an
equivalent header that keeps its pending queue and depths, chosen output path,
remaining quota, published roots and pending source cleanup, so an interrupted
upload resumes instead of failing. The log is capped at 64 MiB: an append that
would pass the cap instead compacts it into one equivalent header for the state
including that transition, published by the same atomic replacement. A crash
before the rename leaves the old log, which lacks only a transition whose effect
has not started. The header may use at most half the cap, so state that fits a
version 1 checkpoint keeps fitting; larger state fails closed. Extraction
progress checkpoints are throttled like ROM ingestion (every second or 50
archives).
ZIP/7z support, decoder memory limits and move-source retention are described in
[archive uploads and path imports](../features/archive-imports.md).
No atomic provenance is invented for imports completed by older binaries.

The path-import source index requires a supported filesystem and a subsecond
change time that is at least two seconds old when the worker first measures
the source. This leaves a gap beyond Linux's coarse timestamp window before
the worker checks the source identity again. The copy journal carries that
initial eligibility through redelivery. [Linux kernel timestamp documentation](https://docs.kernel.org/6.15/filesystems/multigrain-ts.html)

A copy-mode archive enters the index when the same worker delivery extracts the
copy identified by staging and records successful outcomes for every member.
The extraction checkpoint saves archive roots for resuming ordinary ingestion.
The index retains earlier tracking evidence across restricted imports when the
fingerprint and every live member still match. A loose entry accumulates proved
title IDs across ordinary imports of its exact fingerprint and ROM. A legacy entry
can use its prior ordinary job's outcome as evidence. Archive members use the
latest job's size receipts.

A loose CD CHD records the ordered logical BIN owners, exact catalog CUE
requirement and a fingerprint of the verified track layout and actual CUE in
the same transaction as its ordinary outcome. A resumed job can
populate the cache from that receipt when the manifest and current source
identity still match. After processing DATs, the worker checks the complete
binding against the current catalog and commits one deduplicated outcome for the
source. That outcome has no single ROM ID. Replacing physical storage through
media reconciliation preserves reuse when the same requirement, layout and BIN
owners are still bound.

Copy-mode path imports can reuse complete prior ROM outcomes when an opened
source has the same size, modification time, device, inode and change time.
The worker writes a durable `Unchanged` manifest
entry, reserves its paths against extraction, then journals its deduplicated
outcomes under the upload execution fence while holding key-share locks on
the referenced ROMs. Archive reuse requires extraction targets that stay the
same whether other archives are skipped or extracted. When archive names could
compete for a directory, the worker uses normal extraction order. Each skipped
member keeps its physical byte count from the previous import's job history.
Missing or conflicting byte counts trigger ordinary extraction, as do missing
ROMs and unavailable admission proof. When a restricted or tracking import
could introduce a DAT, or archive placement is uncertain, the worker extracts
archives normally. It keeps unchanged loose files available for a separate
check after the DAT phase. The worker skips one only if the source identity,
live ROM and current admission all agree. After a successful DAT import, a
tracking job also checks prior coverage for all current matched titles. Ordinary ingestion tracks newly matched titles and preserves
tracking choices for previously covered titles on the same retained ROM.
A redelivery before
the Copying phase checkpoint verifies the outcomes against the existing
manifest before reusing it. Cancellation or failure before ingestion preserves
those committed skips in the upload's progress. A skipped member still has a
same-job journal key, so a CUE read during the same import can resolve a skipped
BIN.

Drain in-flight path imports before downgrading to a worker that cannot read
the `Unchanged` manifest entry.

This pool covers the application temporary-file factory, including managed
GameCube/Wii encoder output. ASP.NET multipart buffering for form routes (uploads
stream into their job workspace instead), accepted upload-job workspaces, archive
extraction, CAS's own staging and the delivery cache have separate lifetimes and
must receive their own coordinated limits. This is
not a completed end-to-end temporary-storage budget.

Older `temp/*.tmp` files have no ownership lease and are deliberately not swept.
During an upgrade, stop old hosts before separately reviewing/removing confirmed
orphan legacy files. This implementation never guesses that an unleased file is
safe to delete. Long-lived job recovery inputs must be owned CAS artifacts or
explicit durable job dependencies, not these ephemeral lease-backed paths.
Convergence uses such a durable CAS dependency and releases it only with a
stopped terminal outcome; see [durable convergence](../self-hosting/media-processing.md#durable-convergence).

In particular, `AcceptUploadCommandHandler` prepares input beneath `temp/jobs`
while holding the job's execution lock through acceptance and cleanup. A
matching replay retains accepted workspace contents. An accepted job must survive
the accepting process exiting: do not apply this pool's process-death reclamation
rule to those workspaces. Their future quota/recovery integration needs durable
job ownership (or owned CAS input artifacts), not just a file lease.

## Path-import workspaces

A path import's job workspace (`temp/jobs/{jobId}`) is outside this pool. Move
mode copies every source file into it. Copy mode copies only archives, chosen by
filename with the registered extractors, plus their extraction output. Every
other file stays where it is: staging records its size and mtime, plus device,
inode and change time where the platform reports them, as a `Source` entry in
the import manifest (`{jobId}.import.json`), and ingestion reads the original in
place. Staging also reads each such file's header to classify it and records
that classification, so a redelivered job never re-reads an original to classify
it. An unreadable file is reported as a job issue, like a failed copy, and the
rest of the import goes on.
Workspace copies resume per file. Staging writes each copy under a fresh name in
a job-owned directory beside the workspace (`temp/jobs/{jobId}.partials`), so no
partial copy can collide with a planned file or folder. That directory shares
the workspace's filesystem, so the final rename is atomic. Staging checks that
the open original kept the size, mtime, device, inode and change time it had
when it was opened, flushes the copy to disk and renames it into place. Only
then does it append the original's identity and the renamed copy's own identity
to a copy journal beside the workspace (`{jobId}.copies.json`), so a killed
worker loses at most the copy in flight. A redelivered attempt, or the retry
after an I/O fault, keeps a copy only when the journal records it and both the
original's and the copy's identities still match in every field. Staging checks
the original's identity again just before it adopts the copy, after reporting
progress for the file, because the original can change while earlier files are
staged. A copy whose original changed, even by a same-size rewrite that restored
its mtime, is copied again; for a saved selection, an original that no longer
has the selected size and mtime fails its item. A copy is also made again when
it was renamed into place but never recorded, was recorded without its own
identity, or its name came back with older bytes, as after a power loss that
kept the newer journal. Where the platform reports no inode or change time,
every copy is made again. Before copying, staging empties the partial-copy
directory and removes unrecorded copies and any file, folder or link the plan
does not include, such as an earlier attempt's extraction output, without
following links out of the workspace. Workspace disposal, a full reset and the
orphaned-job sweep remove the partial-copy directory with the journal.
Acceptance and the worker size the workspace for the bytes they copy, plus
max(1 GiB, 10%) headroom; this pool and extraction keep their own space checks.
A redelivered attempt counts the files already in the workspace as free space,
because it either keeps them or removes them.
Both also charge the extraction entry budget only for the files they copy and
those archives' extraction output. The source file-count limit still counts
every file.
An archive named like a folder that is read in place extracts into a
`.extracted` directory, so each workspace-relative path still names one file.

Reads in place are fenced. Staging and ingestion open only a regular file: a
symbolic link is never followed, and a FIFO, socket or device is rejected
without waiting on it. Staging classifies through that open handle, which must hold the
recorded file before and after the read. Opening an original at ingestion
compares it with the recorded identity, and a read past the recorded size
fails. Each time a reader reaches the end, including a reader that rewinds such
as CUE descriptor intake, the path is
measured again and must still name the unchanged file that was opened. Inode and
change time catch a same-size replacement that preserves mtime, whether it was
renamed into place or overwritten. When it reads at least one file in place,
staging also records the import folder's device and inode, measured before it
copies or records any file, and measures the folder again before it writes
the manifest. If the folder is gone by then, or its device or inode changed,
as after a remount in that window, staging discards its manifest and the job
defers with the bounded upload retry. The archive copies that attempt finished
stay with their records, and once the folder is back the next attempt keeps
each one whose original still matches its recorded identity. A remount onto
another device changes that identity, so those archives are copied again.
An import with only workspace copies (move mode, or copy mode with only
archives, from a path or a saved server-folder selection) never measures the
folder and reads nothing in place, so its copies do not need the folder: a
folder that goes away during staging, even after one copy failed, leaves the
copies that worked to ingest, and the failed copy is reported as a job issue.
Only a copy-mode attempt in which no archive copy worked defers while the
folder is missing or empty. Move mode still returns to the folder at completion to delete the
originals it ingested, as [recovery and move mode](../features/archive-imports.md#recovery-and-move-mode)
describes. A network share can come back on another device after a
remount; while the folder's device differs from the recorded one, an original still matches
when its size, mtime, inode and change time do. Staging records the folder
without an inode when the folder's filesystem does not keep inode numbers
stable: SMB/CIFS (`cifs`, `smb3`, `smbfs`), FUSE, FAT (`vfat`, `msdos`) and
exFAT on Linux, and `smbfs`, `webdav` and FUSE (macFUSE, osxfuse) on macOS. CIFS
with `noserverino`, which the kernel also turns on when the server hands out no
inode numbers, and FUSE without `use_ino` (rclone, sshfs) give an unchanged file
a new inode once it leaves the client's inode cache, with no remount, and
staging and ingestion can be hours apart. Neither option shows in the
filesystem type, so every such mount counts. Linux FAT and exFAT, common on SD
cards and USB drives, also hand out a new inode once a file leaves the kernel's
inode cache, with no remount. On all of these, originals are compared by size,
mtime and change time without the inode. That gives up catching a replacement
renamed into place with the same size, mtime and change time, and an emptied
folder looks
unmounted, as on a platform that reports no inode. The decision is made once,
at staging, from the folder's filesystem: a folder staged with an inode keeps
the inode check even if it is later remounted from another filesystem type,
where a renumbered file fails its item and the import must be run again. A
mismatch fails that file's
item before anything is published, and the original stays in place. A missing original, or
one that became unreadable after staging, fails its item, unless the import
folder looks unmounted. Access denied anywhere on the way to an original, as
when a folder above it loses search permission, also fails only the items
under that folder; even the import folder's own parent losing it is a
permission problem, not an unmounted share. That is when the folder is missing, when it left the
device staging recorded for its parent's device, as an unmounted share's mount
point does, or when it is empty and is not the staged folder (its inode differs),
as an empty mount point is. Then the job defers with the bounded upload retry,
whether the share goes away before a delivery starts or while originals are
being read. The staged folder itself, on its device or remounted on a device of
its own, is available even when deleting its originals left it empty, so a
deleted file fails only its item. The job resumes if the folder is back
within that budget, and fails once the budget is spent. Ingestion reads up to
`MaxParallelRoms` originals at once.

## Verification

`mise run test` includes factory tests and the real-process ownership/crash probe.
The latter writes an evidence JSON in the OS temporary directory and prints its
path. To choose a report path:

```sh
dotnet run --project tools/Romd.Media.Probe -- --staging-probe /absolute/report.json
```

The real-media mode also stages each uploaded RVZ through the factory, verifies
its hash, prepares that staged file and publishes those exact bytes to its test
CAS. See the [probe instructions](../../tools/Romd.Media.Probe/README.md).

## Future CAS materialization and conversion

Convergence and re-verification staging rules are defined in the
[media pipeline decision](../decisions/media-pipeline.md#convergence).
