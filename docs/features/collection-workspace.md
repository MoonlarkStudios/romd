# Collections

Collections are ordered lists you can reuse across audience libraries. Open
**Collections** in the admin app to create one or edit an existing collection.
A collection can supply games to a library, appear as a shelf or do both.
Shelf edits appear immediately for games the audience can already access.
Changes to library access take effect when you publish the library.

Collections created in the directory start **Curated**. You can also
[create a collection from a library](library-audience-workspace.md#create-a-collection-in-a-library)
and choose **Dynamic** or **Curated** during setup. Existing Curated lists stay
Curated until you choose to automate them. Start with handpicks,
rules or both. Catalog changes become suggestions. The directory shows
how many games are arriving and leaving, even when the total stays the
same. Choose those counts to open **Pending updates** in **Selection**.
System collections are read-only. **Selection**, **Audiences** and **Preview**
require Admin access.

## Manage the saved selection

Open **Selection** from the directory or collection to work with existing
games. The directory shortcut skips loading the ordered list in Build.
Choose a view at the left or use **Selection view** on a phone. Search
by name or system and page through the results. **All selected** counts
each member once.
**Handpicked** includes direct additions and pins. **Exceptions** keeps
skipped games even after the last matching rule goes away. Each ongoing
rule shows all current matches before skips. Two matching rules can supply
the same game. A rule with zero matches remains active.

Choose **Why?** beside a game here or in **Build** to see how it joined the
collection. **Pin** keeps a game through future changes. **Unpin** returns
a match to automatic selection in its current position. **Remove pick**
removes an individual game without a matching rule. If a note protects
a pick, choose **Note in Build** to jump to its editor. Remove the note
before releasing the pick. **Skip** affects every ongoing rule in this
collection. **Restore** clears the exception.

Changes stay in the review tray across searches and pages. Undo a row,
clear the tray, or choose **Review changes** to check each affected shelf
and draft. **Keep browsing** leaves edits staged. **Save collection** applies
them to the shared collection. To hide a game for one audience only, use
[the library's Sources](library-audience-workspace.md#manage-sources) instead.

## Choose automatic updates

In **Selection**, choose **Make Dynamic** on a collection with saved rules. For
a handpicked list, choose **Add rule**, set the conditions and check **Make
this a Dynamic collection**. Review the arrivals, departures and affected
libraries. Pin or skip individual games before confirming. If the collection
already appears on shelves, acknowledge the automatic changes even if the
game count is unchanged. **Cancel** keeps the saved collection unchanged.

Choose **Enable Dynamic** to apply the reviewed changes. The worker checks
for catalog changes in the background. Each successful refresh adds new
matches and removes games that stop matching their last rule. Handpicks,
pins, saved skips, notes and the relative order of surviving games stay in
place. New matches append in title order. A successful refresh can have
zero matches.

Check the directory or **Selection** for status. **Waiting for refresh**
keeps the last complete list available. **Refresh failed** keeps it too.
The worker retries automatically. Choose **Review and retry** to inspect
the changes and retry immediately. Publication waits for a current result
when game access depends on this collection. The worker never publishes
access. A shelf alone does not block publication.

Choose **Switch to Curated** and review **Save as Curated** to keep the
last complete list. Rules remain and future changes wait for review. If
you stop the last Dynamic rule instead, review the switch to Curated with
all current games kept as handpicks. Saved skips remain available under
**Exceptions**.

## Edit collection rules

In **Selection**, choose **Add rule** for a manual list or **Edit rules** to
see all its rules. Choose a rule in the selection view and **Edit rule** to
open that one first.

- A game must match every condition in a rule. Choosing SNES, Racing and
  **Local files only** finds SNES racing games with local files. To include
  SNES puzzle games too, choose **Add another rule** and set SNES and Puzzle.
- Each game counts once, even when several rules match it. Check the match
  counts on the rule cards and the combined result below. Choose **Match
  the entire catalog** explicitly to follow all games.
- **Stop following** inside the editor stages removal of a rule. **Restore
  rule** brings it back. **Undo** reverses the last change. You can stop all
  rules and keep handpicks and saved exceptions.

Choose **Review changes** to check the resulting collection, including any
pending updates. Switch between **Arriving** and **Leaving**. **Skip** keeps
an arrival out across all rules. **Pin to keep** turns a departure into a
handpick at its current position. You can save these choices even when the
membership stays the same. Surviving games keep their order and notes.
Arrivals append in title order.

**Edit conditions** returns to the editor with your staged rules. **Cancel**
discards edits from that visit. Clear the tray to abandon the whole review.
If someone else changes the collection, **Check latest rules** lets you
compare your edits with the latest saved rules. Check the pins and skips
again before choosing **Save collection**. This updates the shared list
and any affected shelves. Review library access separately before publishing.

## Add one game from Catalog

As an Admin, open the actions menu on a Catalog row, cover or title page
and choose **Add to…**. The Catalog inspector offers the same action.
It uses that one game, even if you checked other games for tracking.
Search both destinations or select **Collections** or **Libraries**.
Choose a destination to check current membership and review who will see
the game. You can change destinations without losing the search.

- **Add game** appends a handpick to a Curated collection.
- **Pin game** keeps a game in a Dynamic collection even if its rules
  change. **Pin to keep** preserves a rule match in its current position.
- **Restore and add** clears the saved skip and adds a handpick together.
  To let the rules decide instead, restore the game in **Selection**.
- [**Handpick for Draft**](library-audience-workspace.md#add-games-to-a-draft)
  saves a choice in one library.

Check each affected library. A shared shelf can show a game immediately
to people who already have access. A change to draft access waits for
publication. Adding a game leaves its tracking status alone. If a save
is interrupted, choose **Review again** to check membership before retrying.
An existing handpick keeps its order and notes.

## Add games from the catalog

Admins can choose **Add games** on an editable collection in the directory or
its workspace. The directory shortcut opens the [same paged picker as a
library](library-audience-workspace.md#add-games-to-a-draft) without loading
the full ordered collection. Filter by search, system, genre and file
availability. Selecting one new game and choosing **Review changes** opens
the same review with this collection already chosen. For a larger selection,
add a page, choose **Add all … matching**, combine filters,
or skip and restore individual games. **In collection** shows existing games.
Use **Build** to remove or reorder them.

**Add once** adds today's matches. Choose **Keep updated** to remember a
system, genre or local file filter. For example, select all SNES games and
skip a title. That skip applies to all ongoing filters in this collection.
Other collections and libraries keep their own choices. Use **Skipped** to
restore it. Individual additions stay pinned.

**Review changes** shows the impact on each library. A Live shelf can gain
or lose games immediately where the audience already has access. A game
source can change draft access, including losses in a library that excludes
the collection. Choose an outcome to inspect the games behind it. Choose
**Add to collection** for a one-time batch or **Save collection** for rule
changes. New games append in title order. Existing order and notes stay
intact. Publishing a library is a separate step.

### Review future matches in Curated collections

Open **Selection** and choose **Pending updates** to see proposed changes.
**Review updates** shows arrivals and departures together. You
can skip an addition or pin a departing game to keep it. Nothing changes on
shared shelves until you save. **Stop following** also offers a review.
A game covered by another filter stays in place.

In **Selection**, skip an automatic game or pin it individually. Adding
a note in **Build** pins an automatic game. Removing an automatic game in
**Build** records a skip. Adding it back clears the skip.

## Build the collection

In **Build**, search beside the ordered collection, add up to 24 games at a
time, change their order and edit notes. Search starts with local games. Turn
off **Local files only** to search the full catalog. On smaller screens, switch
between **Find games** and **Collection**. Both lists show the title's selected
cover. Edit details and artwork from the workspace header.

Each addition in **Build** saves separately. If a batch stops, successful additions remain
saved and the remaining games stay selected for retry. If a note fails to save,
the editor keeps your text and shows the error beside it.

## Use a collection for games

Admins can select multiple rows across searches and choose **Build library**
to combine their games. The collection workspace also offers **Build library**
to start with just this list. To change an existing library, open **Games**
and choose **Use library builder** if it still uses rules or handpicks.
Overlapping games count once.

Check **Supplies games to**, **Required by** and **Excluded by** before
editing. **Review shared edit** estimates gains, losses and unchanged
eligibility for the games being edited in each affected draft. It follows
Live rules through other libraries and stops at a published selection. An
excluded collection can remove games when you add them. A second inclusion
can keep a game eligible when you remove it here. If some comparisons are
unavailable, retry or explicitly save without a full preview.

Each affected draft needs review and publication to change access.
Remove this source in each library before deleting the
collection. **Shown as a shelf in** lists its separate display placements.

## Attach audiences

To show a shelf, choose **Add to libraries** in **Build**, or open **Audiences**. Search by
library name and select one or more destinations. The workspace confirms how
many libraries were updated. If some fail, check the message for each library
and retry the remaining selection.

**Audiences** lists the attached libraries and shows whether each one features
the collection. Choose **Check visibility** for a library to calculate its
**Draft** and **Live** counts. Open either count to inspect that shelf. The
library name opens placement controls. The unlink icon detaches the collection
from just that library. Other libraries retain their order and featured settings.

## Investigate a missing game

1. In **Preview**, choose an attached **Library**. Use **Draft** to check the
   saved rules before publishing, **Live** for the published audience, or
   **Changes** for games entering or leaving this shelf. The shelf uses the
   current order and artwork. Empty shelves are omitted from the consumer app.
   Notes stay private. **Hidden on this shelf** lists games absent from Draft,
   including those outside the library selection.
2. Under **Game visibility**, choose **Investigate a game**. You can select
   any game in the collection, including one missing from the shelf. Switch
   libraries to compare the same game across audiences.
3. Compare **Published library** with **Current saved rules**. Saved changes
   take effect at publication. An eligible game without owned releases stays
   off the collection shelf, even if the library allows missing games.
4. If an owned game qualifies under the saved rules but is still hidden,
   choose **Review publication**. Check the impact on the whole library before
   confirming. You can close the review without publishing.
5. For exclusions, follow **Open ratings** or **Open releases** when available,
   **Review tracking** for untracked titles, or **Review library policy** to
   check the audience's game rules.
   **Back to collection preview** restores the audience and game.

See [audience libraries](library-audience-workspace.md) for assignment and
publication, or [Your first library](first-library.md) for the complete setup.
