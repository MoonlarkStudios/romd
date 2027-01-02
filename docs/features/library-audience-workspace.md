# Audience libraries

A library defines what one audience can play and how they find it.
The first library you add becomes the starting library. People with more than one membership
can [switch published libraries on the web](browsing-and-playing.md#switch-libraries).
[Collections](collection-workspace.md) hold the games and ongoing rules.
Bundles group collections you want to reuse together. Each library has its
own audience limits, exceptions, shelf layout and publication.

For example, **Essentials** and **Essentials – Family** can use the same
bundle. Family can skip a collection, set a lower age limit, allow one
game above that limit and feature a different shelf. Publishing Family
leaves Essentials unchanged.

## Create or open a library

Choose **Libraries → New library**, enter a name and choose **Create
draft**. **Edit library** opens with an empty lineup. Start with
**Add collections…**. When you start from selected rows in Collections,
the draft already includes those collections.

**Games** opens the published game list. Before the first publication,
it searches the draft and shows which games qualify. Use **Edit library**
to choose collections, arrange shelves and set limits. Open **People** for
memberships, **Settings** for draft health and **Preview** to see what this
audience can browse. In **Settings**, open **Library actions** to edit the details or export
a ZIP of the published library. The library list and Settings count distinct owned games and
published releases separately. Regional versions can give a game several
releases. See [Your first library](first-library.md) for a walkthrough.

Search by library name or filter by publication status. Choose **Drafts and
unpublished changes** to find libraries awaiting their first publication or an
update. Choose **Invalid library rules** to find libraries that need repair
before publication. The Dashboard links to these same lists. Returning from a
library keeps your search and status filter.

If **Edit library** shows **Rebuild this library**, the draft uses an older
selection model or inherits games or shelves from another library. Choose
**New library** and rebuild the lineup with collections and bundles.
Recreate the shelf order, featured shelves, audience limits and exceptions.
Preview and publish the replacement, then update memberships in **People**.
The original library stays in place until you retire it.

## Browse published games

In **Games**, **Live** shows what people can access now. Use **Preview →
Draft** to see proposed changes or inspect an unpublished library.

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
  **Why is this here?** compares published access with the saved draft,
  including collection and bundle paths. **View releases** opens the title
  editor. **Back to library games**
  returns to the same results.

Browsing never changes a shelf or publishes a draft. If the underlying data
changes between pages, the browser restarts from the first page with your
filters intact. Use **Refresh games** if the results change again.

### Select and review games

- Check individual games in the list or grid. Space toggles a focused
  checkbox. Shift-click another checkbox to include the range across
  pages. On a phone, inspect the first game, choose **Select from here**,
  then inspect the last game and choose **Through this game**.
- **Select games 49–96** adds just that page. **Select all 222 matches**
  uses the entire filtered result in the current sort order. Confirm
  before replacing earlier picks. When one game matches, **Add 1 match**
  keeps earlier picks. **Replace with 1 match** keeps just that game
  after confirmation. There is one private Live selection
  across your libraries. Catalog has a separate selection.
- **Review selection** shows the original order, with new picks appended
  once. Unchecking a game moves it to **Excluded**. **Restore** puts it
  back in its original position. Sorting and narrowing the results leave
  your selection intact. Choose the count outside the filters to see those
  games and optionally keep only the matches.
- If Live changes, review what is still available before starting a new
  selection. **Clear selection** removes the picks and exclusions. The
  selection expires 30 minutes after the last edit.

### Add Live games to a collection

Choose **Add to…** in the selection bar or **Review selection**. Search
for an existing collection or choose **New collection**.

- **Existing collection** appends new handpicks in selection order.
  Existing picks, automatic matches and saved exceptions keep their
  places. Check the impact on other libraries before saving.
- **Curated** keeps a one-time copy of your picks in selection order.
  Use it for individual games, a page or range, or a filtered selection.
- **Dynamic** follows the original system and genre across the full
  catalog. Choose **Select all matches** first. With no filters the rule
  covers the entire catalog. Clear title search, shelf and availability
  filters before selecting all if you want a rule. Editing the search
  after selecting games leaves the original rule intact.

For example, Household may have 222 SNES racing games while Catalog has
223. Exclude one and Curated starts with 221. Dynamic starts with 222,
including the additional game shown first in review. **Skip** it to keep
221. Both exclusions stay with the rule when the collection refreshes.

Closing the dialog preserves your Live selection. Saving clears it. A
new collection starts unattached. Add it in **Edit library** to use it
for access or place it on Shelves. Review and publish library changes
separately.

## Manage sources

In **Edit library**, choose **Add collections**, or **Add** on a phone.
Collections you just used in **Add to…** appear under **Recent** if
they are available to add. You can also search collections and bundles
together. Open the arrow beside a result to inspect it. Check a collection
to see how many of its games qualify for this audience. Keep searching
or choose the selected count to see your choices together.

Two built-in collections supply games without creating shelves.

| Built-in collection | Which games it supplies |
| --- | --- |
| **All tracked games** | Every game you track now or later. Untracked games must come from another source or an exception. |
| **All titles** | Every game in the catalog, including future additions. With the default tracking limit, only tracked games qualify. |

Both respect the library's limits. Selecting **All titles** leaves the
tracking and rating settings in place. A fresh server's starter library
has broader settings. Check [Your first library](first-library.md) before
sharing it.

### Add games and optional shelves

Each new collection supplies eligible games. Check **Also add as a shelf**
to let people browse that collection in order. Expand a bundle to choose
individual members. An existing shelf keeps its position and star, even
when the same collection arrives through several paths.

New shelves start unstarred. You can [arrange and feature them](#arrange-collections)
after adding the collections. Check the change in
eligible games, then choose **Add … to draft**. Each game counts once.
A library supports up to 500 distinct collections, 100 bundles and 500
shelves.

## Combine collections

To share a lineup, [create a bundle](collection-workspace.md#group-collections-in-a-bundle)
and add it to each library. Later additions to the bundle enter each
linked draft as game sources. Existing shelves keep their position and
star. Use **Edit shared bundle** to change the lineup for everyone who
follows it.

Drag the bundle name or cover to a position in **Shelves**. ROMD inserts
the missing shelves in the same order shown in the bundle picker, by
collection name. It skips collections already on Shelves and members
skipped in this library. Existing shelves keep their relative order and
stars. New shelves start unstarred. **Undo**
reverses the whole drop.

To change only this library, use the bundle menu or expand the bundle.

- Choose **Skip here** while adding it, or **Skip from … here** on a
  saved member. **Restore** brings that contribution back. Another bundle
  or a direct link can still supply the same collection. Look for **Also**
  or **Still** to see another path.
- **Add all as shelves** in the bundle menu appends the missing shelves
  in bundle order. It skips excluded members and preserves existing shelves.
- **Stop following bundle** removes this bundle's contribution.
  **Unpack as direct collections** keeps its active members as individual
  links. Future edits to those collections still reach the draft.
- **Remove direct link** leaves any bundle paths in place. When removing
  the last path to a displayed collection, check the impact and choose
  **Keep the shelf** if it should still show games available elsewhere.

To block one game through every path in a library, use
[Exceptions](#allow-or-exclude-a-game).

## Create a collection in a library

Open **New collection…** in the picker. **Start empty** creates a Curated
list and checks it for you. Choose its display, then add it to the draft.
To start with a rule, finish adding any checked entries, then choose
**Filter the catalog…**. Set a system, genre or **Local files only**,
choose **Add all … matching** and skip individual games.

Choose **Dynamic** to update automatically or **Curated** to review future
changes. **Use existing** compares another collection's games, filters,
pins, skips and update behavior. Review the differences and how the
library's limits affect the games. **Create and link** saves the new
collection and links it to the draft. **Link collection** uses an existing
list with its own membership and rules. Check the display in **Edit
library**. For one-time lists you can also
[select games in Catalog](collection-workspace.md#select-all-matches-in-catalog).

## Choose games and ratings

Open **Edit library → Audience limits**. ROMD combines the distinct games
from active collections, checks these limits, then applies individual
allowances and exclusions. Release and file checks still apply.

- **Allowed systems** and **Allowed genres** narrow the lineup. Choose how
  to handle unknown genres when you limit genres.
- **Include untracked titles** lets untracked games from your sources
  qualify. It leaves tracking unchanged. **All tracked games** continues
  to supply tracked titles only.
- In **Content ratings**, set a maximum age. **When a game has no rating**
  defaults to **Flag for review**, which hides unrated games. Choose
  **Show** if they should qualify. ROMD uses the strictest available board
  by default. Review **Rating sources and exceptions** to change how
  ratings are combined. A refused classification stays blocked unless
  the library policy allows it.
- **Include missing games** permits eligible catalog entries without
  downloadable files. Check **Advanced source exclusions** for excluded
  DAT files. For original multi-disc games, check **Disc sets** and the
  eligibility of every member.

## Allow or exclude a game

Open **Edit library → Exceptions → Find a game** to search the catalog,
including games outside the lineup. Use **All**, **Allowed**
or **Excluded** to revisit existing decisions. You can also choose
**Manage exception** from a draft result.

- **Allow** keeps this game even if it leaves every collection. It
  bypasses the library's tracking, system, genre, age and unrated limits.
  Check each restriction shown and confirm **Allow in …** for the named
  audience. An allowance cannot override a blocked refused classification,
  restore an excluded release or make missing files playable.
- **Exclude** keeps the game out of this library through every path, even
  if another collection adds it later.
- **Use library rules** removes the exception. Check whether the remaining
  collections and limits let the game stay.

Each game has one decision per library. Check the warning before replacing
an existing allowance or exclusion. These actions leave shared collections,
tracking and account roles alone. They affect everyone assigned to this
library after publication.

For example, to approve a game rated 12+ in Family with a ceiling of 7,
choose **Allow**, verify the game, audience and age difference, then
choose **Allow in Family**. Check the exception again when publishing.
The age limit still applies to other games.

## Inspect the draft

Choose the **owned games in draft** count to see eligible, visible owned and
playable totals. Use **Matching games**, **Excluded games** or **All
catalog games** to search and inspect reasons. An owned game may lack
files needed to play. An eligible game may have no owned release.

Lineup, display and audience limit edits save automatically to Draft.
Wait for **Saved to draft**. **Undo** reverses the last saved edit where
offered. **Draft not saved** keeps your edit available for **Retry save**
or **Discard edit**.

Saves check the draft version you edited. If someone changes the draft
first, review the new difference. Choose **Apply my edit to the latest
draft** when the changes are compatible. **Reload saved setup** discards
your unsaved edit. Admin API clients use the setup ETag in `If-Match`
when updating setup. Exception decisions require their own review.

## Arrange collections

Open **Edit library**. **Shelves** sits beside **Collections** on a wide
screen and below it on a phone. Drag a collection by its name or cover to
the desired position in **Shelves**, or choose **+ Shelf** to append it.
The collection stays in the source list. Choose its shelf number to find
it in **Shelves**. Dragging it again moves the existing shelf.

**Add shelf** also lets you display a collection using games that the
audience can already access. Adding a shelf alone grants no access.

Drag a numbered handle to the line where the shelf should land. Press
Escape or release outside the list to cancel. Select the handle to enter
a position, or focus it and use the arrow keys, Home or End. Select a star
to feature a shelf on Home. Home shows the first five starred shelves
with visible games, in shelf order. Choose **Remove shelf only** in the
shelf menu to hide it while keeping its game source. Changes save to the draft.
Use **Undo** to reverse the last saved edit.

Use **Show shelves** on longer lists to find empty or newly visible shelves.
Choose **All shelves** to reorder. If another editor changed the layout,
check the latest saved setup before applying another edit.

## Preview an audience

**Settings → Draft health** summarizes selected, visible owned and playable
games. **Without a shelf** finds visible games outside all displayed
collections. Open the **Preview** tab at the end of the library navigation.
Choose the audience view and device width above the window. Scroll inside
the window to browse the audience's shelves without leaving the preview.

- **Draft** shows the saved lineup, audience limits, exceptions and shelves
  as they would appear after publication.
- **Live** shows this audience's last successful publication. It becomes
  available after the first publication.
- **Changes** compares additions, removals and shelf visibility. Before
  first publication the comparison starts with an empty audience.

**Home** uses the first five nonempty featured collections. The spotlight
draws up to three different games from the first three collections.
**Spotlight** identifies the collection each game comes from. The lead
collection moves to the end of the rows below the spotlight. If Draft
Home is empty, choose **Edit shelves** above the preview to check the
stars and visible game counts. **Open collection** shows
a complete shelf in order. Use **Collections** for all visible shelves
or **Games** to search.

Preview shows shared content at desktop, tablet and mobile widths.
Personal history, private notes, bookmarks, downloads and play stay
outside the preview. Availability here does not establish device
compatibility. Use **Refresh** to check again. If the data changes during
browsing, preview starts a fresh check once. Choose **Retry** if needed.

## Publish changes

Choose **Review & publish**. Check the library name, assigned account
count and games entering or leaving. Review any exception warnings and
the **Shelf changes** list, including order, Home placement, lineup and
details. A shelf-only update can show **No change to game access**.

A new allowance that crosses a limit needs approval at publication. A new
restriction, a stricter rating or a lower age ceiling can trigger fresh
review against the last successful publication. Check the named games
and restrictions before selecting **Allow these exceptions for everyone
assigned to …**. If the draft or impact changed, check the updated review
before continuing.

Confirm **Publish library** the first time or **Publish changes** later.
A pending or failed Dynamic refresh blocks publication for both game
sources and shelves. This includes a collection used only as a shelf,
even when game access is unchanged. Wait for a successful refresh or
[review and retry](collection-workspace.md#choose-automatic-updates).
Check the publication job and its outcome.

Access and shelves update together for this library when publication
succeeds. Live retains its published shelf membership, game and shelf
order, featured status, name, description and cover reference until then.
A shared edit or Dynamic refresh can change several drafts. Publish each
audience separately.

## Manage library memberships

Administrators can start from a library or a person.

- In **Libraries → People**, choose **Add person**. Search by email, select
  a person and review their libraries. Existing members appear as **Member**.
- In **Users → Access → Libraries**, choose **Add library**. Search by name
  and choose a library. Each row shows publication status. A **Starting**
  badge marks the library that opens on a new device.

Choose **Add access** to keep existing memberships and add the new one.
A draft becomes available after its first publication. To give selected
accounts their first library in bulk, use **Selection → Assign default
library** in Users. ROMD skips suspended accounts and existing members.

Open the **…** menu on a row to **Make starting library** or **Remove from
this library**. When removing the starting library, choose its replacement
in the same review. ROMD selects the only remaining library automatically.
Removing the final membership ends access to every library.

Saving a change ends the person's active sessions. They must sign in again.
Their admin role stays the same. WebDAV connections stay with the original
library. Removing a membership revokes its connections, even if you later
add that library back. A player can [switch libraries](browsing-and-playing.md#switch-libraries)
without changing their memberships or ending sessions.

If someone else changes the account during review, choose **Review current
access**. Review the updated list and confirm again to save.

## Check what a person can see

Choose **Check access** beside the person in **People** or beside the library
in **Users → Access → Libraries**. This checks only the chosen membership.
The same game can be hidden in Family and visible in Essentials.
The check explains if the account is suspended or awaits activation. It also flags invalid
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
Use **Review tracking** to open the title’s tracking control or **Manage
exception** to change this library’s decision. **Hidden on this shelf**
also includes collection members outside the saved selection.

The signed-in consumer web app updates its library views and restarts paging
when it observes a new publication.

For details on snapshots, counts and concurrency, see
[library publication](../architecture/library-publication.md). Tracking
membership and affected library revisions change atomically in PostgreSQL.
Failed writes leave both unchanged.
See the [database boundary](../self-hosting/configuration.md#database-and-installation-boundary)
for the current fresh baseline.
