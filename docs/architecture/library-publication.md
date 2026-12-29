# Library publication

The admin configures an audience; the worker publishes its consumer snapshot.
See [audience libraries](../features/library-audience-workspace.md) for the UI
and [split-host topology](split-host-topology.md) for process ownership.

## Publication is explicit

**Save changes** persists rules. **Publish library** and **Publish changes** accept a materialization
job, including the first publication of a new library. ROM imports and rule
edits mark updates available without automatically scheduling publication.
There is no periodic library refresh. The worker dispatches accepted jobs and
recovers their delivery after a restart.

Pending changes preserve the last published snapshot for consumer reads,
delivery, play history and exports. This includes access-narrowing edits to
ratings, tracking, sources and library rules. Administrators must refresh to
make those restrictions live. A never-published library is unavailable; an
invalid library configuration is unavailable, and refreshing it withdraws its
publication.

Publication does not preserve deleted data. Hard-deleting a title cascades its
snapshot rows away immediately. Moving a release to another title hides it
until the next refresh.

## Pending changes and concurrency

`NeedsMaterialization` marks pending access-narrowing changes. Additive updates
do not clear it. `UpdatedAt` later than `LastMaterializedAt` also identifies
unpublished additive changes; a successful publication sets both together.
Title-scoped metadata reconciliation is separate from library publication.

Repeated additive platform updates share one pending revision until a publisher
or preview claims it. The next additive update then invalidates the captured
revision. A claim alone leaves the library's publication status unchanged.

The active-library index prevents two active materializations for one library.
An execution fence rejects late publication from an older cancelled job, and
the materialization compare token rejects rules changed during computation.
Catalog topology fencing prevents publication across a conflicting rebuild.
Reviewed publication checks the library revision at acceptance and execution.
Activation commits the published generation and terminal job outcome together.
Recovery reads that outcome after an ambiguous acknowledgement. A late
cancellation observes the completed job before it can change the outcome.
A rejected refresh is **Deferred**; refresh again after changes settle.

## Source libraries

A library can read one valid, published source. The relational
`Libraries.SourceLibraryId` matches the saved configuration. A mismatch makes
the configuration invalid. A restrictive foreign key protects the parent.
Commands serialize changes to library relationships and shelf replacements
with the same transaction advisory lock before checking the ancestor chain.
This prevents concurrent reparenting from closing a cycle. When adding a
relationship, a shared row lock on the proposed source orders the edit against
its publication. A publisher either sees the new child or finishes before
the edit validates its source. Other sources can publish concurrently.

`PublishedTitleIds` reads visible titles from the last publication. The child
evaluates releases, tracking and content policy independently. The projection
checks membership for the selected source, with one exception for explicit
`Rules` additions. Handpicks must belong to the source. Draft comparisons test
saved and proposed sources independently. The preview cursor includes the
proposed source generation, covering a change of source before the first save.

During publication the worker compares the incoming and previous visible
title keys before merging rows. A changed set or withdrawn publication marks
direct children for review and rotates their revisions in the same transaction.
This expires stale reviews even for a swap that leaves counts unchanged.
A grandchild sees the same published child snapshot until its own parent
publishes. No dependent publication job is enqueued.

## Counts and collections

Admin library `itemCount` counts releases. One title can have several regional
versions or revisions. Consumer title and availability counts answer different
questions; do not relabel a release count as a game count.

Collection attachments control audience presentation and ordering. They do not
override library access rules or enqueue materialization. Empty collections
after audience filtering stay manageable in the admin but are omitted from
consumer shelves.

`LibraryCollections` holds the effective layout, including inherited rows.
Changing a source or its placements reconciles inheriting descendants in the
same transaction. Each library retains its local attachments, hidden IDs and
custom order and feature choices. New inherited rows append after a local
customization. Readers use the same relation for coverage, previews and
consumer shelves. Placement changes take effect on save, independently of
game publication.

## Configuration previews

Library policies own immutable snapshots of their nested lists. Creation and
configuration updates validate the policy before changing the library, so later
changes to a caller's input cannot bypass revision rotation or refresh state.

Each draft comparison scans the catalog in one repeatable-read snapshot for
exact saved and draft counts and exclusion summaries. The evaluator keeps the
requested page and reads title data in batches. The production limits depend
on the saved and draft policies.

- If either policy requires ownership, the evaluator reads metadata and ratings
  for up to 8,192 titles at once. It loads game candidates for up to 2,048 titles
  at a time, skipping titles that both policies already exclude.
- If both policies allow missing games, the evaluator reads metadata, ratings
  and active DAT IDs for up to 2,048 titles at a time. It loads game candidates
  only for eligible titles on the requested page.

Each title's candidates stay together, so memory use also depends on the number
of releases and sources per title. Paging does not cache results across requests.
The [preview scale harness](../../benchmarks/Romd.ScaleHarness/README.md) qualifies
batch-size changes against real candidate SQL and independently checked results.
