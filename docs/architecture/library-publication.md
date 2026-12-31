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

The optional `Libraries.SourceLibraryId` is a required input and the only
possible shelf parent. `LibraryDependencies` indexes additional inputs by
library, source and mode. Restrictive foreign keys protect referenced libraries.
Saved settings specify `Published` (0, the default) or `LiveRules` (1) per
input. Admin rejects duplicate library and mode pairs, even across roles.

Commands serialize relationship edits and shelf replacements with the same
transaction advisory lock before checking all ancestor paths for cycles.
Shared row locks on the proposed sources order new links against publication
and upstream invalidation. The edit either becomes visible to the writer or
validates its source after the writer commits.

`LibrarySourcePlan` resolves the contributing inputs once per policy and
request. A Live rules link reads the parent's saved configuration and follows
its own inputs. Each contributing saved library is evaluated once per title in dependency order. A Published link stops there and uses `PublishedTitleIds` from
that library's last publication. A valid saved library can supply Live rules
before its first publication. Unavailable inputs defer publication, preserving
the child's last snapshot. A valid source with zero members can publish an
empty result.

The evaluator bounds candidate queries by handpicks, system scope, tracking
or the published set. It retains lower-level Rules additions and previously
published child members for removal explanations. It reads release facts in
batches and applies policies from the furthest source toward the child.
Each level checks its own releases, tracking and content policy. Only title
membership passes to the next level. Explicit `Rules` additions can bypass
source membership at that level. Handpicks must belong to the source.
Configuration comparisons resolve the proposed and saved modes independently,
including when only the mode changes. Cursors bind the contributing saved
revisions and terminal publication generations for both plans.

Saving a changed selection policy rotates revisions on direct Live rules
children. During publication the worker compares incoming and previous
visible title keys before merging rows. A changed set rotates revisions on
direct Published children even for a same-count swap. Withdrawal invalidates
both modes. Each operation continues through Live rules links, stopping at
the next Published link. Updates mark the affected libraries for review in
the same transaction. Review acceptance and worker activation require the
current child revision. No dependent publication job is enqueued.

## Collection sources

`Builder` (2) unions included collections, library inputs, individual picks
and optional tracked or rule-based inputs. `IncludeAllTrackedGames` tests
tracking at selection time even if `IncludeUntrackedTitles` allows games
from other inputs. Tracking changes must therefore invalidate this source
even when untracked titles are allowed. It intersects all required inputs
and subtracts every exclusion. A missing positive selection yields no titles.
Tracking, allowed systems and genres, ratings, release and disc restrictions
always apply. Existing `Rules` and `IncludeOnly` policies retain their meanings.
The Admin setup representation omits individual title IDs and reports their
counts. The setup read supplies an ETag. Updating setup requires If-Match
under the graph lock, keeps the saved mode, picks, exclusions and catalog
rules, and rotates the validator when configuration changes. Configuration
previews using saved choices report their observed revision, distinct owned
and playable counts and eligible totals for each supplying collection.
A shared game counts once in each relevant collection and once overall.

Builder publication requires a reviewed revision at acceptance and execution,
including jobs queued before conversion.

`LibraryCollectionSources` holds up to 500 distinct collection IDs per library
with `Include`, `Require` or `Exclude` roles. Up to 100 additional library
inputs can supplement the optional parent. Only `LibraryCollections` affects
shelf placement. Exact handpick conversion checks both set differences under
the selected collections' share locks and rejects stale comparisons.

Published inputs and explicit selections can bound title queries. Branches
using Live rules may need release and ownership facts for a wider set of
titles, particularly when an input can exclude a game.
The comparison evaluator also inspects the full catalog for excluded titles.
Each reads memberships for all relevant policies, including Live rules
ancestors. Only the requested rows expose the local contributing collection
IDs in the Admin configuration preview. Comparison cursors bind membership
versions even for proposed sources absent from the saved policy. Inline
overrides may restart after a title ID instead of reusing an obsolete cursor.
An optional `collectionChange` compares membership before and after an edit
for up to 24 specified titles. Counts in that comparison refer only to the
edited titles. It writes no collection or library changes.

Collection membership writes rotate the selection revision and propagate
through Live rules children. Reordering, changing notes and editing artwork
leave that revision alone. Each audience retains its published generation
until explicit publication. See [collection item mutations](backend-mutations.md#collection-item-mutations).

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

## Live game browser

Admin `GET /api/libraries/{libraryId}/titles` and its `/count` sibling
read a repeatable snapshot per request. These endpoints avoid hydrating the
saved configuration, evaluating Draft and computing preview diagnostics.
They intersect owned published titles with Catalog title and alias search,
system, presented genre, playability and effective shelf membership before
counting or paging. Pages default to 48, with a maximum of 100. Only the
current page gets artwork and shelf IDs. The browser fetches attached shelf
summaries separately. A null publication time sends the curator to Draft.

The observation binds the library, normalized filters, publication and the
committed writer IDs in `romd.library_browse_versions`. Statement triggers
on the publication, shelf, title, lookup, system and metadata input tables
mark the same transaction as the change. Writers reuse unlocked slots or
add a slot on contention. Readers scan this small set instead of computing
a membership fingerprint on every page. A rollback also rolls back the
mark. Invalidation is conservative across libraries, including unrelated
writes to those tables. Keep the trigger list in sync with
`PresentedTitles` and the search predicates.

The cursor also binds the sort and final title ID. Under the same observation
the server looks up that title's seek keys, using the ID to break ties.
A changed query or sort returns 400. A stale continuation returns 409.
The browser accepts a count only for the displayed observation and restarts
once if they disagree. Further conflicts require a manual refresh.

## Individual game picks

Admin `GET /api/libraries/{libraryId}/picks` reads the saved selection and
catalog under one repeatable snapshot. The server uses the stored inclusion
and exclusion IDs to filter before seeking by title name and ID. It resolves
systems and artwork only for the page and returns the pick count without
sending the full configuration. The default page size is 24, with a maximum
of 100. Cursors bind the library, filters, browse versions and library
materialization revision. Live membership and local file indicators are
catalog context. Draft eligibility is evaluated separately.

The revision and response ETag represent the draft for conditional edits.
`PATCH` on the same resource requires `If-Match` and disjoint add and remove
arrays containing 1 to 1,000 distinct title IDs in total. The handler prepares
the proposed selection from the saved configuration, acquires the existing
source and graph locks, and checks the revision again before using the
library update transaction. Stale edits return 412. Individual exclusions
cannot be overridden through this path. Success returns the new revision
and pick count. Publication remains a separate operation.

## Reviewed catalog selections

Admin `GET /api/collections/{collectionId}/picks` and the library picker
return the filtered count, addable count and a capture key for each filter. The key binds the destination, membership or draft revision, catalog
browse versions, filters and addable count. Existing picks and explicit
exclusions are ineligible for bulk addition. The picker sends filters plus
manual changes and exceptions. Only page-sized game details reach the browser.

The same snapshot read supports **Sources** and **Selection**. The
`Selected`, `Handpicked`, `Exceptions`, `Excluded`, `Rule`, `Source`, `Updates`
and `Inspect` scopes separate saved choices from picker availability. A
rule key, source collection ID or single title ID belongs to its specific
scope and cursor. These views report raw rule counts before skips. The
ordinary picker retains its effective counts. Sources resolve the distinct
editorial set before audience checks. Simple unions need IDs only. Advanced
library inputs use the existing Draft evaluator. Page details compare owned
Draft membership with published ownership. Only an explicit title inspection
expands the matching rules inside direct collection inputs.

With `keepUpdated`, the server persists the system ID, genre and local file
condition. Title searches remain one-time. Each destination unions up to
32 filters and records skipped title IDs across those filters. Pinning a
game makes it an individual selection. Skips do not override other sources.
Stopping a filter retains pins and skips. The browser can request automatic
and skipped titles separately.

Library configuration stores these filters separately from handpicks.
Draft evaluation and publication read current matches. Filter matching
uses catalog presentation for genre, while audience policy still uses
authoritative metadata. Libraries with ongoing filters require a reviewed
revision to publish.

Editable collections default to **Curated**. Catalog changes remain suggestions
until an administrator confirms a review. System lists stay read-only.
The directory exposes counts, behavior and refresh state for its current
page. Audience details and private notes stay out of that response.

Admins can request `rules.behavior` in the same reviewed selection flow.
**Smart** requires a rule. Activation reconciles all current matches, pins
and skips against the reviewed membership. A switch back to Curated freezes
the last complete membership and retains rules as suggestions. Removing the
last Smart rule requires a reviewed Curated switch with empty groups. This
converts surviving automatic members to handpicks in place.

The worker compares each Smart collection's stored observation to a
transactional vector of catalog writers. It watches titles, systems,
payload availability and metadata behind presented genres. Changes to a
shelf do not trigger another catalog scan. A worker claims the collection
row for one transaction, rechecks the queued revision and evaluates the
latest rules. Only unpinned followers can leave. Batches of up to 512
changes share one commit with ordering, source invalidation and the new
observation. Catalog writers share advisory guard 79. The worker tries
the exclusive guard and rechecks the vector before commit. A lost race,
shutdown or exception rolls back every batch. Failed attempts are recorded
separately and retried after 30 seconds. A clean empty result can commit.

A pending or failed Smart source blocks Draft review, publication acceptance
and activation for Include, Require, Exclude and Live rules descendants.
Published inputs and shelf-only placements keep using their existing access.
An attached Smart shelf can change immediately for eligible games on refresh.
A new direct placement needs `confirmSmart` for that shelf. A refresh never
publishes a library or adds a shelf.

For a collection, `rules.replaceGroups` proposes the full set of conditions.
Within a group all conditions must match. Groups form a union before skips.
A null key creates a group. Each existing key must belong to this collection
and occur at most once. Omitted groups stop contributing. Older rules retain
their original condition-derived key on first edit. Later changes retain the
stored key. The observed membership revision is a separate precondition.
Editing groups reviews the whole proposed membership, including any pending
updates. Stopping a single rule separately leaves unrelated suggestions
pending. Keep surviving rows and their notes in place. Review departures
in shelf order and append arrivals by title then internal ID. A review can
filter by direction without changing its approval or saving other changes.

Admin `POST /api/game-selections/preview` resolves the union within one read
snapshot. While browsing it returns counts and the intersection with the
visible page. Review computes owned visibility before and after the edit
using the publication policy, with release facts in batches. It compares
these games separately with Live. A collection follows Live rules through
dependent drafts, stopping at published inputs. Shelf-only audiences need
only published ownership. Outcome details page eight games at a time.

Admin `POST /api/game-selections/batch-apply` re-evaluates the review under
the destination collection or source locks and the library graph guard.
The receipt binds the actor, destination, captured selection, ordered title
IDs, audience revisions, publication generations and per-game outcomes. A
changed observation returns 409. Only an explicit reviewed `release` can
remove a manual collection pick here. Matching picks resume following rules
in place, and notes prevent release. A library `exclude` replaces a local
pick and overrides all sources. A `clearExclusion` removes only that block.
A library save updates choices and rules, invalidates dependents and emits the library update through the
outbox. A collection update applies reviewed removals, pins and an ordered
insert under the item mutation lock. Rule changes rotate the membership
revision even if no items move. Both writes commit atomically and neither
publishes a library. A retry after a committed write encounters the changed
revision. Reload and check the saved membership if the response was lost.

## Saved audience previews

Admin callers start with `GET /api/libraries/{libraryId}/preview/stats`.
The default `Draft` view compares saved rules with the published audience
and returns ordered collection counts, coverage, primary hidden reasons
and an opaque `observationId`. A null live count means the library has never
been published. A published empty library has a live count of zero.
The Live view always reads this library's last published audience. It remains
available when a Live rules source cannot currently supply a draft.
`view=Live` omits draft facts and skips the revision claim and game evaluation,
so a catalog rebuild can block Draft while Live stays available.

`GET /api/libraries/{libraryId}/preview` defaults to Live for existing callers.
Use the Draft observation for Draft, Added, Removed, Selected, Playable,
Incomplete, Untracked, Hidden, Uncovered, Overlap and HiddenOnShelf. Either
observation works for Live. Optional `collectionId` restricts results to an
attached shelf and is required for HiddenOnShelf. That view includes every
member absent from Draft, even outside the selection. Hidden, HiddenOnShelf
and Removed accept a primary `reason`. Name search uses `query`. Pages contain
48 titles by default, up to 100, ordered by item position then title ID on a
shelf and by title ID elsewhere. Artwork and system labels resolve at read
time. Collection notes remain private.

Stats and publication review claim the pending input revision before opening
a repeatable-read snapshot. Both use the same saved policy and comparison.
Only review returns a revision usable for publication. Reading pages never
claims inputs, queues work or changes consumer access. Each request checks
the published generation and owned count and streams the ordered keys of attached shelves
and members, including placement flags and collection presentation. Draft
also checks the saved input revision, contributing Live rules revisions,
any terminal source publication generation and tracking state for diagnostics that can change without a new revision. Restart from stats on a 409 expired
observation. A cursor for different filters or a different observation is
invalid and returns 400.

The evaluator reads the saved scope plus formerly visible games in batches of
up to 2,048 titles. It keeps release groups intact and loads ownership even
when metadata-only results are eligible. Selection precedes tracking, rating
and release checks. Draft visibility requires an eligible owned release.
Incomplete games can be visible. Coverage counts each visible title once
across all attached shelves, including nonfeatured shelves. The direct title
visibility query uses the same facts. The separate unsaved comparison below
counts eligibility and retains its deferred ownership optimization.

The [Essentials test](../../tests/Romd.Hosting.IntegrationTests/Endpoints/EssentialsLibraryEndpointsTests.cs)
compares the saved preview, reviewed publication and consumer reads for 67
synthetic games on eight shelves. It also checks that a later one-for-one swap
leaves the published audience unchanged.

The Admin library and collection workspaces share one preview per chosen
audience and view. They key pages by the observation, check time, filters
and shelf. Home requests up to five first pages of 24 games. Expiry discards
the affected group and retries from stats once. A second expiry needs manual
refresh. Library, placement, collection and tracking writes cancel outstanding
stats reads before invalidating them. Publication status polling refreshes
the same data after a job settles. Review checks the latest impact against
the cached Draft observation and requires acknowledgement if it changed.
The reviewed revision remains the publication precondition.

The web apps share curated Home selection, rail and poster presentation,
collection directory and ordered shelf components in `@romd/consumer-ui`.
The Admin device frame is inert. Admin controls handle navigation, inspection
and paging outside the frame. Personal content and consumer actions stay in
the consumer app.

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
