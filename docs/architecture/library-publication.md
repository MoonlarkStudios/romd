# Library publication

The admin configures an audience; the worker publishes its consumer snapshot.
See [audience libraries](../features/library-audience-workspace.md) for the UI
and [split-host topology](split-host-topology.md) for process ownership.

## Publication is explicit

Library edits save to Draft. **Review & publish** accepts a materialization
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

New libraries compose collections and flat bundles. The management commands
reject new library dependencies, inherited shelves and library-owned catalog
rules. `LibrarySourcePlan` can still evaluate stored dependency edges. A
Published input uses its last published membership. A Live rules input
evaluates saved settings and contributes its revision to preview and
publication checks. Unavailable inputs defer publication.

Relationship edits and shelf replacements share a transaction advisory lock.
The handler locks proposed collections and bundles before the graph, then
checks the library revision and validates each observed bundle. Membership
changes invalidate dependent drafts without publishing them.

## Collection sources

`Builder` (2) combines distinct titles from the library's direct collections
and the active members of every linked bundle. `IncludeAllTitles` supplies the
catalog, while `IncludeAllTrackedGames` supplies only tracked games, even if
other sources can contribute untracked games. Both respect the library's
limits. An empty lineup supplies no games.

`LibraryCollectionSources` stores direct links. `LibraryBundles` stores
the skipped collection IDs for each library and bundle pair. The
`EffectiveLibraryCollectionSources` view omits those specific paths and
unions the remaining paths. Removing a collection from a shared bundle
clears stale skips on linked drafts. Each library supports up to 100
bundles and 500 distinct effective collection inputs. A member supplied
twice keeps one placement. Adding a collection to a bundle grants no new
shelf placement.

Tracking, system, genre and rating limits apply before individual allowances.
An allowed title can come from outside every collection. An exclusion wins
across all paths. A refused classification blocked by the policy cannot be
overridden by an allowance. Release, disc, file, delivery and authorization
requirements remain in effect.

Admin setup omits individual IDs and returns counts, observed bundle versions
and the ordered local shelves. `PUT /setup` requires `If-Match`, preserves
server-owned choices and stores sources, limits and optional shelves in a
single transaction. The response carries the new validator. Configuration
previews report distinct owned and playable counts and the observed
revision. A shared game contributes once to each source and once overall.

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

Collection membership writes rotate the selection revision. Reordering and
artwork edits invalidate shelf review where applicable. A private note
does not affect placement or selection. Each audience retains its published generation
until explicit publication. See [collection item mutations](backend-mutations.md#collection-item-mutations).

## Counts and collections

Admin library `itemCount` counts releases. One title can have several regional
versions or revisions. Consumer title and availability counts answer different
questions; do not relabel a release count as a game count.

Collection attachments control audience presentation and ordering. They do not
override library access rules or enqueue materialization. Empty collections
after audience filtering stay manageable in the admin but are omitted from
consumer shelves.

`LibraryCollections` holds the draft layout. Publication writes
`PublishedLibraryShelves` and `PublishedLibraryShelfItems` for that library
in the transaction activating its access projection. The snapshot includes
order, feature flags, names, descriptions, cover references and the ordered
intersection of membership with owned published titles. Shelves never grant
access. Shared collection or placement edits update Draft and invalidate
review, including a same-size swap or a copy change. Other published
libraries keep their own snapshots. Consumer reads, Live preview and Live
shelf filters use the published rows. The publication review reports access
gains and losses separately from shelf additions, removals, moves, feature
changes, membership and copy.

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
on the publication, title, lookup, system and metadata input tables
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

### Live selections and collection writes

`/api/me/library-selection` holds one ordered selection per administrator.
An edit locks the user row, checks the strong revision precondition
(`"empty"` for the initial selection) and checks the observed Live scope.
For all matches and ranges, PostgreSQL ranks the browser query in the
requested order and captures distinct title IDs. Explicit additions are
limited to 48 IDs. Exclusions retain their positions. The server rechecks
the generation before committing. A new publication or a change to a
browse input invalidates edits even at the same count. Clearing or
explicitly replacing a stale set is allowed.

Reads check expiry and use a repeatable snapshot. The current filter
determines the outside count across the entire selection. Return checks
for at most 48 supplied IDs and resolve artwork only for a bounded review
page. The cursor binds the owner, revision, filter observation and review
section. A different library can see only the selection summary. After
30 minutes without an edit the set is unusable. The next successful
selection write cleans up expired rows. These resources do not mutate
published membership or enqueue jobs.

The Admin game selection preview and batch apply operations accept a
Live library ID and basket revision as an alternative to explicit IDs or
a catalog capture. The server resolves the caller’s unexpired selection
and verifies its generation. Only collection destinations are valid.
Existing destinations and new Curated collections receive net additions
in basket order. Editing a Dynamic collection this way adds handpicks.

Only a complete all-matches capture with transferable predicates can
create a Dynamic collection. Store its original system and genre with the
selection. Adding a different game or trimming the set makes it explicit.
Excluding or restoring individual games keeps the rule available. Resolve
the full catalog predicate at review and apply, retain exclusions as rule
skips and identify additional matches outside the original selection.
Those matches lead the paged review without changing the collection sort.

At apply, lock the source library and the selection owner, recheck the
review receipt and consume the exact selection in the collection write
transaction. A failed write preserves the selection. A successful creation
can replay its receipt after consumption. Creating a collection leaves
library sources, shelves and publication untouched.

## Individual game picks

Admin `GET /api/libraries/{libraryId}/picks` reads the saved selection and
catalog under one repeatable snapshot. The server uses the stored inclusion
and exclusion IDs to filter before seeking by title name and ID. It resolves
systems and artwork only for the page and returns the pick count without
sending the full configuration. The default page size is 24, with a maximum
of 100. Cursors bind the library, filters, browse versions and library
materialization revision. Live membership and local file indicators are
catalog context. Draft eligibility is evaluated separately.

For Builder libraries, the Exceptions scope combines allowances and exclusions.
The reviewed selection API accepts named games. It binds the change to the
observed draft, affected titles and audience outcomes. The unreviewed picks
endpoint cannot add an allowance. Bulk filter captures go to collections.

The publication review compares current allowance facts with
`PublishedExceptionsJson` from the last successful activation. A newly
crossed limit or stricter rating requires confirmation bound to the library,
revision and reviewed facts. The worker activates that baseline in the same
transaction as access and shelves. Removing an exception returns a game to
the library's ordinary rules and can leave its access unchanged.

## Reviewed catalog selections

Admin `GET /api/collections/{collectionId}/picks` and the library picker
return the filtered count, addable count and a capture key for each filter. The key binds the destination, membership or draft revision, catalog
browse versions, filters and addable count. Existing picks and explicit
exclusions are ineligible for bulk addition. The picker sends filters plus
manual changes and exceptions. Only page-sized game details reach the browser.

The same snapshot read supports **Exceptions** and collection **Rules**. The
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

Curators save ongoing filters in collections. Filter matching uses catalog
presentation for genre, while audience policy uses authoritative metadata.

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
latest rules. One delete removes only unpinned followers that have stopped
matching. The worker compacts the surviving order once if needed. A single
`INSERT … SELECT` wraps the parameterized catalog query and ranks new
matches by name and ID in PostgreSQL. The worker never pages or buffers
the incoming title IDs. Ordering, source invalidation and the observation
share one commit. Catalog writers share advisory guard 79. The worker tries
the exclusive guard and rechecks the vector before commit. A lost race,
shutdown or exception rolls back the whole refresh. Failed attempts are recorded
separately and retried after 30 seconds. A clean empty result can commit.

A pending or failed Smart source blocks Draft review, publication acceptance
and activation for Include, Require, Exclude and Live rules descendants.
A pending or failed Dynamic shelf refresh also blocks publication, including shelf-only use.
A refresh updates drafts and leaves published shelves intact.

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
dependent drafts, stopping at published inputs. Shelf-only audiences use draft access to predict shelf changes. Outcome details page eight games at a time.

Admin `POST /api/game-selections/batch-apply` re-evaluates the review under
the destination collection or source locks and the library graph guard.
The receipt binds the actor, destination, captured selection, ordered title
IDs, audience revisions, publication generations and per-game outcomes. A
changed observation returns 409. Only an explicit reviewed `release` can
remove a manual collection pick here. Matching picks resume following rules
in place. Private notes belong to the item until it leaves. A library `exclude` replaces a local
pick and overrides all sources. A `clearExclusion` removes only that block.
A library save updates choices and rules, invalidates dependents and emits the library update through the
outbox. A collection update applies reviewed removals, pins and an ordered
insert under the item mutation lock. Rule changes rotate the membership
revision even if no items move. Both writes commit atomically and neither
publishes a library. A retry after a committed write encounters the changed
revision. Reload and check the saved membership if the response was lost.

Contributor `DELETE /api/collections/{collectionId}/items/{titleId}` requires
the observed item's quoted `revision` in `If-Match`. It covers the membership
row, ownership, note, order, collection mode and, for rule-driven choices,
the collection's membership revision. The validator excludes title artwork
and other catalog metadata. Under the collection lock the handler returns
404 for an absent item or 412 for a stale validator before writing. A
replayed release cannot skip a matching handpick that became automatic.
Reload and review the current item before choosing another action.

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
