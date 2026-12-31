# Audience libraries

A library determines which games an audience can access. Each person can have
one assigned library wherever they play. Use [collections](collection-workspace.md)
for game lists and ongoing rules. Group collections into a bundle to share
a lineup across libraries. Each library has its own handpicks, exclusions,
audience limits, shelves and publication. See [Your first library](first-library.md)
for a walkthrough.

## Create or open a library

Choose **Libraries → New library**, name the audience and pick a starting point.

| Starting point | What the draft includes |
| --- | --- |
| **Empty library** | Start with optional handpicks and add sources later. |
| **Choose collections and bundles** | Combine selections you already maintain in Collections. |
| **All tracked games** | Follow the games you track now and in the future. |
| **All Titles** | Include owned games across all systems, including untracked and unrated games and refused classifications. |

The first three options start with tracked games only. Set a maximum age
and decide how to handle unrated games. **Create draft** opens **Composition**.
Use **Sources** to choose games, **Audience limits** to decide which games
qualify and **Shelves** to arrange collections for this audience.

The library list and **Settings** show distinct owned games alongside
published releases. Regional versions and revisions can give one game
several releases.

Search by library name or filter by publication status. Choose **Drafts and
unpublished changes** to find libraries awaiting their first publication or an
update. Choose **Invalid library rules** to find libraries that need repair
before publication. The Dashboard links to these same lists. Returning from a
library keeps your search and status filter.

## Browse published games

Open **Games** in a published library to browse **All games**. **Live**
shows what people can access now. Before first publication you can inspect
the Draft preview. Choose **Composition** to edit the lineup, **People** to
assign accounts and **Settings** for draft health, library details and exports.

- Press `/` to search by title or alternate name. Combine system, genre and
  availability filters. Type a system abbreviation such as `SNES` in the
  system picker. Remove a filter with its chip. The game search is independent
  of the search you used to find the library.
- Choose **Without a shelf** or **On multiple shelves** to check coverage.
  A shelf opens in its own order with covers. Switch between list and grid
  without losing your filters. ROMD remembers the layout for shelves and
  the general game list separately. Use **Also on other shelves** within a
  shelf to find games that appear elsewhere in this library. On a phone,
  choose a view above the list.
- Each page shows up to 48 games. A game with several releases counts once.
  Open a row to inspect its shelves and availability. Use the arrow keys on
  a preview button to move between rows. Escape closes the inspector.
  **View releases** opens the title editor. **Back to library games**
  returns to the same results.

Browsing never changes a shelf or publishes a draft. If the underlying data
changes between pages, the browser restarts from the first page with your
filters intact. Use **Refresh games** if the results change again.

## Manage sources

In **Composition → Sources**, choose **Add collection** for a direct link
or **Add bundle** to follow a shared group. A library can use up to 100
bundles and 500 distinct collections in total. Each card shows how many games
qualify under the current settings. A game can count toward several sources
and still appear only once in the library.

**Direct** and **Via** show how a collection reaches the draft. Removing a
direct link leaves bundle links in place. Open a collection by name to see
its shared selection. **Games here** inspects it in this library.

Save the draft before choosing how a new source appears.

- **Games only** supplies games without adding a shelf.
- **Browsable shelf** lets people open the collection and browse games they
  already have access to.
- **Featured on Home** also promotes the shelf. Home shows the first five
  populated featured shelves in order. Set the order in **Shelves**.

Confirming **Change shelf now** updates display immediately. Removing a game
source leaves its shelf in place. Removing a shelf preserves the source.
A [Dynamic collection](collection-workspace.md#choose-automatic-updates)
can update a shelf automatically for games people already have access to.
Confirm automatic updates when adding the shelf. Publication waits for any
pending refresh that affects game access.

**All tracked games** follows tracking changes into the draft. Allowing
untracked titles can admit games from other sources. The built-in source
itself always supplies only tracked games. Removing the last source and all
picks leaves the draft empty. The editor warns before you save.

Switch between **Sources** and **Audience limits** while editing. Check
**Game results** for the combined effect, then **Save draft** or **Save and
preview**. Both actions keep published access unchanged. If another editor
changes this draft, reload saved setup and reapply your edits.

Choose **Inspect selected games** to see the saved Draft selection. Use the
list at the left or **Source view** on a phone. Search within a view by
name or system. **All selected** counts games once before tracking, rating
and release checks. **Handpicked** includes direct picks and pins.
**Exceptions** shows skips from older library rules.
**Excluded here** lists games blocked across all inputs in this library.

Choose **Why?** on a row or **Why is this here?** in a Live game preview.
Compare published access with the saved Draft and see matching collections,
rules, individual choices and audience limits. Reasons describe the Draft.
A rating block is separate from a skip. Choose **Open shared Selection**
to [manage the collection](collection-workspace.md#manage-the-saved-selection)
for every audience that uses it. Collections used only as shelves stay in
**Shelves**.

Choose **Remove pick** or **Unpin** to let other sources decide. **Exclude
here** blocks the game in this library only and replaces any individual
pick. **Clear exclusion** lets the remaining sources decide again. It does
not recreate a replaced pick. Choose **Review changes** for the audience
impact. **Keep browsing** retains staged changes, **Undo** reverses a row
and **Clear selection** discards all staged edits. **Save to draft** leaves
Live access unchanged until publication.

## Combine collections

For example, create an [Essentials bundle](collection-workspace.md#group-collections-in-a-bundle)
containing **First Picks** and **Family Night**. In each library, choose
**Add bundle**, find **Essentials**, inspect the collections and choose
**Link bundle**. Save the draft.

- In **Essentials**, feature **First Picks** on Home.
- In **Essentials – Family**, set a lower age limit, exclude any individual
  games and feature **Family Night**. Add a family-only favorite as a handpick.

Changing the bundle changes both drafts. Each library keeps its own limits,
shelves and handpicks. Review and publish each audience separately.

Expand a linked bundle to choose **Remove from this library** or **Unpack**.
Unpacking replaces the bundle with direct links to its current collections.
Edits to those collections still reach the draft. Later additions to the
bundle only reach libraries that keep following it. If another editor
changes a bundle, check the new lineup and choose **Use updated bundle**
before saving.

## Create a collection in a library

Save any draft edits, then choose **Composition → Sources → Create
collection**. Filter by system, genre or local files. **Add all … matching**
starts a collection with **Keep updated** selected. Select a highlighted
game to skip it. You can combine multiple filters in one collection.

- **New collection** suggests a name from the filters. Choose **Dynamic** for
  automatic additions and removals, or **Curated** to review future changes.
  The collection uses the full catalog. A game hidden here by an audience
  limit or a local exclusion can still belong to it.
- **Use existing** lets you compare another collection against the filters,
  membership, pins, skips and update behavior you want. Confirm any differences
  before linking. The shared collection keeps its own games and rules.
- **Review collection** shows the membership and the effect of this library's
  limits. For example, you can follow SNES racing games, skip one racer, then
  pick a Genesis game individually. The Genesis pick stays in this library.
  **Keep browsing** returns to your selection without saving anything.
- **Create and link** saves the collection and the draft together. A new
  source starts as **Games only**. **Link collection** keeps any existing
  shelf display. Neither action tracks games or publishes access. If a save
  is interrupted, check **Sources** before starting another collection.

## Add games to a draft

From a game in Catalog or on a title page, an Admin can choose
[**Add to…**](collection-workspace.md#add-one-game-from-catalog),
select **Libraries** and search by name. Choose **Handpick for Draft**
to save that game locally. **Keep as a handpick** retains a game supplied
by another source even if that source later drops it. **Restore and add**
clears a saved skip or exclusion for this game and saves the handpick
in one step.

Review the result before saving. A rating limit or missing release can
keep a handpick hidden. Saving leaves tracking, collection membership,
shelf placement and Live access unchanged.

For a batch, [select games in Catalog](collection-workspace.md#select-all-matches-in-catalog),
choose **Add to… → Libraries**, review the audience impact and choose
**Add to draft**. These are one-time handpicks. Saved exclusions stay in
place. Use a collection to follow future matches.

Under **Sources → Only in this library**, choose **Add individual games**
for one-time additions. Save edits to sources or limits first.
The handpicked and excluded counts open the corresponding saved games.

- **Not picked** shows catalog games you can add individually. A game marked
  **Live** is already published and may come from a rule or collection.
  **Handpicked** shows saved individual picks. **All games** also shows
  individual exclusions, which you can change in the editor.
- Search by title or alias, filter by system or genre, or choose **Local files
  only**. Switch between covers and a list, then choose games across
  searches and pages.
- Use **Add … on page** for the remaining choices on one page of up to 24.
  **Add all … matching** captures every available match across pages.
  For example, filter to SNES, choose all matches, then clear the filter and
  add a second system. Overlaps count once. A saved handpick or individual
  exclusion cannot be added again. A Live game supplied by another source
  can still be handpicked.
- **Add once** is the default here. Choose **Keep updated** on a filter to
  [create or compare a collection](#create-a-collection-in-a-library).
  Title and alias searches are always one-time selections.
- Choose a highlighted game to skip it. Use **skipped** in the bottom bar
  to undo that choice. Skips on one-time matches last for this edit. A skip
  on an ongoing match stays in effect across the new collection's filters.
  Individual picks and other sources can still supply that game.
- **Review changes** compares the selected titles against the saved draft
  and Live. Inspect a result such as **Above rating limit** to see those
  games and undo individual edits. The review shows the audience's rating
  settings. A hidden pick stays selected and can qualify later.
- **Save to draft** saves the reviewed selection.
  You can combine up to 32 filters, 1,000 manual edits and 1,000 skipped
  matches per save. The manual limit does not cap games captured by a filter.
  If the review changes, review again. If the saved selection or captured
  catalog changes, clear and reselect from the current games.

A pick alone does not guarantee access. **Preview draft** shows how tracking,
ratings, file policy and other limits affect the audience. Saving picks leaves
the published games and shelves unchanged.

## Reuse handpicks as a collection

In **Composition → Sources**, open the **handpicked** count and choose
**Create collection from handpicks**. Name the new Curated collection.
**This page** copies the visible handpicks. **All … handpicks** includes
every page, even games outside the current search or hidden by audience
limits. Check the scope before reviewing.

- **Copy only** creates a separate collection and leaves every pick in place.
- **Replace these picks with the collection** links the new collection to
  this draft and removes only the copied handpicks. Future collection edits
  affect the draft. Older setups may offer only a copy.

Choose **Review handpicks**. Check **Hidden in this library** and skip
any games to keep local. Changing scope resets your skips. Choose **Create
collection** or **Create and replace**. Shelf placement and Live access
stay the same. If creation is unconfirmed, use **Retry save** in the same
dialog to recover the result.

## Work with an older setup

Create new ongoing filters in [Collections](collection-workspace.md#edit-collection-rules).
Existing library filters can still affect the draft. Use **Inspect selected
games** to review their matches and exceptions. **Stop following** removes
an existing rule after review. Check every added and removed game before
publishing.

For an older handpicked library with no ongoing rules, **Review conversion**
opens **Use library builder**. Select collections and choose **Compare
handpicks**. **Keep exact selection** keeps unmatched picks and excludes
extra games at conversion time. Later collection edits can change the
draft. **Start from collections only** clears both individual lists.

New libraries cannot inherit games or shelf layouts from another library.
If a library still depends on a parent, rebuild the shared selection with
collections or a bundle and set up each audience separately. Older rules
can let a handpick bypass a genre or parent limit. Check those games
carefully. The existing test installation requires an
[isolated cutover rehearsal](../development/library-cutover.md) before
any change to that deployment.

## Choose games and ratings

Open **Audience limits**. Settings and results sit side by side on wide
screens. Use **Results** on smaller screens. Eligible games pass the current
policies. **Visible owned** counts the eligible games the library owns.
**Playable** counts games with a playable release.

In **Content ratings**, set the maximum age and choose what to do **When a
game has no rating**. The default, **Flag for review**, keeps unrated games hidden. The
strictest available rating board is used unless you choose another basis under
**Rating sources and exceptions**. Imported files do not establish a reviewed
age rating.

In the library builder, every game must pass the audience limits, including
handpicks and games from bundles. A game can stay in the selection while
a rating or file policy hides it from this audience.

For original multi-disc games, **Disc sets** chooses accepted sets. Every member
still follows the audience rules. Resolve selection issues, then save and publish
the chosen membership.

## Tracking and ownership

Most libraries start with tracked titles. Track a title from the catalog when you
want it in your collection. Enable **Include untracked titles** only to consider
the wider catalog under the other rules. Handpicked games obey tracking too.

Tracking and ownership are separate. A tracked game may have no files or fail
another audience rule. **Include missing games** permits eligible catalog entries
without downloadable files. Untracking deletes neither stored ROMs nor catalog
metadata. The **Untracked** exclusion reason identifies the tracking gate.
Changing pins alone leaves tracking membership unchanged.

## Inspect the draft

**Game results** compares saved and draft rules against the same current
catalog snapshot. Inspect matching, added, removed or excluded games, or search
for a specific title. Results explain the primary exclusion and relevant ratings.
Evaluation saves no rules, starts no publication and changes no consumer access.

Each results page evaluates again, so concurrent catalog changes can alter
totals between pages. **Compared with saved rules** describes your unsaved
edits. Choose **Save and preview** to save them and open the audience preview.
If saving fails, your edits stay in the editor. Use **Save draft** to keep
editing. Leaving with unsaved edits asks whether to keep or discard them.

## Preview an audience

Start in **Settings → Draft health**. The check uses the saved configuration.
Select a count to see its games or collections. **Selected games** counts the
selection before all eligibility checks. **Visible owned games** includes
incomplete games with an owned release. **Owned and playable** excludes those
with incomplete files. A game can appear on multiple shelves and still count
only once. **Without a shelf** finds visible games missing from every attached
collection. Choose **Build collections** to place them.

Use **Preview draft** or open **Preview → Audience shelves and games**.

- **Draft** shows the owned games that would be visible after publishing the
  saved rules. It opens by default before first publication and while changes
  are pending.
- **Live** shows this audience’s last successful publication. It opens by
  default for a current publication. Before the first publication, Live
  is disabled. If Draft is unavailable during a
  rebuild, you can still switch to Live for a published audience.
- **Changes** compares the two sets. Check additions and removals separately
  and see which shelves would appear or become empty. Before first publication
  the comparison starts from an empty audience. Both views use today’s shelf
  placements, order, membership and artwork.

**Home** uses the first five nonempty featured collections in placement
order. The spotlight draws up to three different games from the first three
collections. The lead collection moves to the end of the rails. Use **Open
collection** to see a complete shelf in play order, **Collections** for every
visible shelf, or **Games** to search and inspect individual games. An empty
shelf stays available for inspection from the library’s **Shelves** tab.

The preview shows shared audience content at desktop, tablet and mobile
widths. It leaves out personal history, private notes, bookmarks, downloads
and play. Availability here does not indicate device compatibility. Use
**Refresh** to check again. If the results change while you browse, the
preview starts a fresh check once. Choose **Retry** if it changes again.

## Publish changes

Choose **Review & publish** to check the saved draft. Confirm with
**Publish library** for the first publication or **Publish changes**
after later edits, imports or tracking changes. People keep their
previous published games until publication succeeds.

Review the change in owned games, assigned account count, and shelves that will
become empty before confirming publication. Review checks the saved rules again.
If the audience has changed since preview, check the updated impact and tick
the acknowledgement before publishing. Closing review leaves access unchanged.
The library shows the latest publication job and its outcome. Repair invalid
rules or wait for a catalog rebuild, then review and publish when prompted.

## Arrange collections

Use **Shelves** to attach, detach, reorder and feature shared collections.
Attachment controls placement for this audience. Editing a shared collection
changes it for all attached libraries. A newly added game that people can
already access can appear on a shelf immediately. Removing it from the shelf
can leave it in Browse. Select a **Draft** or **Live** count to open that shelf.
Use **Show collections** to find empty or newly visible shelves. Choose **All
attached collections** to reorder them. See [Collections](collection-workspace.md).

Set shelf order and featured status in each library. Linking a bundle
leaves the layout alone. A shelf can show only games available to this
audience.

## Assign or move an account

Administrators can change an assignment from either workspace.

- In a library's **People** tab, use **Assign a person** to search by email.
  Select the account and choose **Assign**, or choose **Unassign** beside a
  current member. **Manage people and roles** opens the user directory.
- In **Users**, open the account and choose **Access → Consumer library**.
  Select or clear **Assigned library**, then choose **Save library**.

Check the account and libraries in the confirmation. Changing the assignment
ends active sessions and requires the person to sign in again. Assigning a
draft leaves them waiting for its first publication. Unassigning removes
consumer catalog access. The account's admin role stays the same.

If someone else changes the assignment, choose **Review current assignment**.
Check the refreshed account or search again in **People** before making a new
selection. Admin API clients send the account ETag in `If-Match` on assignment
writes.

## Check what a person can see

Choose **Check access** beside a member in **People** or under **Overview →
Effective access** on the user's account. The check explains if the account is
suspended, awaits activation or has no assigned library. It also flags invalid
rules and libraries awaiting their first publication. For an available library,
it shows when the library was published and how many owned games are visible.
Use **Check a game** to verify a specific title, then
**Inspect game visibility** to see the rules that apply.

In **Preview → Game visibility**, compare **Published library** with **Current
saved rules**. A game can still be visible while a saved exclusion awaits
publication. The check also distinguishes an eligible game with no owned files
from an excluded game. Review the exclusion reason and any rating details. Use
**Open ratings** or **Open releases** when offered, then **Back to library
preview** to return to the same game. Expand **Published release rules** to see
which releases the last publication exposed or excluded.

From a title or **Catalog → Needs review**, administrators can choose **Inspect
in a library**. Pick a library, then use **Choose another library** to compare
the same game across audiences. **Back to title** or **Back to review** returns
to where you started.

From a result, choose **Why hidden?** to check its current eligibility.
Use **Review tracking** to open the title’s tracking control or **Review game
selection** to inspect this library’s rules. **Hidden on this shelf** also
includes collection members outside the saved selection.

The signed-in consumer web app updates its library views and restarts paging
when it observes a new publication.

For details on snapshots, counts and concurrency, see
[library publication](../architecture/library-publication.md). Tracking
membership and affected library revisions change atomically in PostgreSQL.
Failed writes leave both unchanged.
See the [database boundary](../self-hosting/configuration.md#database-and-installation-boundary)
for the current fresh baseline.
