# Collections

A collection is a shared, ordered list of games. Use it to supply games
to a library, show a shelf or both. Editing the collection updates the
drafts that use it. Each audience keeps its published games and shelves
until an administrator [publishes that library](library-audience-workspace.md#publish-changes).

- **Curated** collections change when you edit them. You can add rules and
  review suggested arrivals and departures.
- **Dynamic** collections apply rule matches automatically. You can still
  pin or skip individual games.
- A [bundle](#group-collections-in-a-bundle) groups whole collections for
  reuse across libraries.

Open **Collections → New collection** to start a Curated list. You can
also start [in Catalog](#select-all-matches-in-catalog) or
[inside a library](library-audience-workspace.md#create-a-collection-in-a-library).
System collections are read-only. Administrators have additional controls
for rules, audience impact, library placement and preview.

## Manage the saved selection

Open a collection in **Games**. The list loads up to 50 games at a time.
Search by title or filter **Membership** to **Handpicked** or **Rule match**.
**Why?** explains how a game joined. **Edit details & artwork** changes the
collection's name, description and cover for drafts using it.

- **Pin** keeps an automatic game when it stops matching. **Skip** keeps
  it out of all current and future rules in this collection. Use **Rules →
  Exceptions → Restore** to let rules include it again.
- In a Dynamic collection, releasing a handpick returns it to automatic
  membership if it still matches a rule. It keeps its position and note.
  Choose **Skip** on the automatic game to keep it out. A handpick that
  no longer matches leaves the collection when you release it.
  If another editor changed the membership, choose **Refresh collection**
  and check the new status before deciding whether to skip the game.
- A **Note** is private to the admin workspace. Writing a note leaves
  automatic membership unchanged. The note goes away if the game leaves,
  including during a Dynamic refresh. Pin the game explicitly to keep it
  and its note.
- Choose **Arrange** to drag a numbered grip on this page. The line marks
  where the game will land. Press Escape or release outside the list to
  cancel. With the grip focused, use the arrow keys, Home or End within
  the page. The up and down buttons also work across page boundaries.
- Select the grip to enter a position in the entire collection or choose
  **First** or **Last**. When a search or filter hides games, choose
  **Move** beside a result to set its position in the full collection.
  Confirm with **Move game**. Each move saves immediately and updates
  draft shelves. **Done** leaves Arrange.

Open **Rules** to review all selected games, handpicks, exceptions,
pending updates and matches for each saved rule. Search by name or system.
On a phone, use **Selection view**. Changes stay in the review tray across
searches and pages. **Review changes** shows affected drafts and shelves.
**Keep browsing** retains your changes. **Save collection** applies the
shared edit.

To hide a game from just one audience, use
[library exceptions](library-audience-workspace.md#allow-or-exclude-a-game).

## Choose automatic updates

In **Rules**, choose **Make Dynamic** on a collection with saved rules. For
a handpicked list, choose **Add rule**, set the conditions and check **Make
this a Dynamic collection**. Review the arrivals, departures and affected
libraries. Pin or skip individual games before confirming. If the collection
already appears on shelves, acknowledge the automatic changes even if the
game count is unchanged. **Cancel** keeps the saved collection unchanged.

Choose **Enable Dynamic** to apply the reviewed changes. The worker checks
for catalog changes in the background. Each successful refresh adds new
matches and removes games that stop matching their last rule. Handpicks,
pins and saved skips stay in place. Surviving games keep their order and
notes. New matches append in title order. A successful refresh can have
zero matches.

Check the directory or **Rules** for status. **Waiting for refresh**
keeps the last complete list available. **Refresh failed** keeps it too.
The worker retries automatically. While a system rebuild blocks some
collections, it continues refreshing collections on healthy systems.
Choose **Review and retry** to inspect the changes and retry immediately.
A pending or failed refresh blocks publication for any library that uses
this collection for game access or as a shelf, even if the shelf grants no
access. Once the refresh succeeds, review and publish each library. Live
stays unchanged until you publish.

Choose **Switch to Curated** and review **Save as Curated** to keep the
last complete list. Rules remain and future changes wait for review. If
you stop the last Dynamic rule instead, review the switch to Curated with
all current games kept as handpicks. Saved skips remain available under
**Exceptions**.

## Edit collection rules

In **Rules**, choose **Add rule** for a manual list or **Edit rules** to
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
and any affected draft shelves. Review each library before publishing.

## Add one game from Catalog

As an Admin, choose **Add to…** on a Catalog row, cover, in the inspector
or on a title page. This action uses that one game even if you checked
other games. Search collections, choose a recent destination or select
**New collection** to start a Curated list.

- **Add game** appends a handpick to a Curated collection.
- **Pin game** keeps a game in a Dynamic collection. **Pin to keep**
  preserves an automatic match in its current position.
- **Restore and add** clears a saved skip and adds a handpick. To let
  the rules decide, restore the game under **Rules → Exceptions**.

Check each affected library's draft access and shelf impact before saving.
If a save is interrupted, **Review again** checks the current membership.
An existing handpick keeps its position and note.

For a local decision, choose **Make a library exception…**, find the
audience and review the limits the game will bypass. Confirm **Allow in …**
only if everyone assigned to that library should get the game after
publication. This can replace an existing exclusion. See
[Allow or exclude a game](library-audience-workspace.md#allow-or-exclude-a-game).

## Select all matches in Catalog

As an Admin, open **Catalog** and filter by system, for example SNES.
Choose **Select all … matches** to include the full result across pages.
For a smaller selection, check individual games or use **Select loaded
titles** to check only the games already loaded.

Uncheck a game to skip it. Check it again to restore it, or choose
**Restore skipped** to clear every skip. The bar shows the count you
will take into **Add to…**. Changing filters clears the selection. You
can pick up to 1,000 games individually or skip up to 1,000 games from
all matches. The full result can be larger.

Choose **Add to…**. All matches go to a collection.

- Choose an existing collection to append new games once in title order.
  Existing games, notes, order, rule matches and saved exceptions stay
  in place.
- Choose **New collection → Curated** for a list you edit yourself.
  With a supported filter in **All titles**, check **Keep this filter for
  suggestions** to review future matches before adding them.
- Choose **New collection → Dynamic** to let games join or leave as
  matches change. From a tracked or untracked selection, choosing Dynamic
  rechecks the same filters across **All titles**. Check the updated count
  before saving. Your skips carry forward. Switching back to Curated
  restores the original selection and its skips.

With individual games checked, **Make a library exception…** is available.
Review games grouped by the limits they bypass. Existing exclusions stay
in place for a batch. Use **Edit library → Exceptions** to change one.

To follow future SNES matches, use **Select all … matches** with the system
filter. You can also specify a genre. Clear title searches, release,
enrichment and artwork filters before selecting all matches for a rule.

Review the affected audiences, existing picks and blocked games.
Use **Skip** or **Restore** in review, then choose **Add games** or
**Create collection**. Tracking stays unchanged. If the matches have changed,
**Check matches again and clear skips** starts a fresh selection. If
creation is unconfirmed, choose **Retry save** in the same dialog to
recover the result.

## Add games from the catalog

Choose **Add games** on a collection to open the picker with that
destination selected. As an Admin you can search by title or alias and
filter by system, genre and local files. Choose individual games, add
a page or select **Add all … matching** across pages. Combine filters,
skip individual games and undo choices. Overlaps count once.

**Add once** adds today's matches. **Keep updated** saves a system, genre
or local file filter. A skip on an ongoing filter applies to every rule
in this collection. Title searches are one-time additions. Individual
additions stay pinned.

Choose **Review changes**. Check games entering or leaving each affected
draft and shelf, including games hidden by audience limits. Choose
**Add to collection** for a one-time batch or **Save collection** for
rule changes. New games append in title order.

Collection editors without Admin access can add games from the collection
itself. Their picker starts with local files. If a batch stops, check the
saved additions and retry the remaining games.

### Review future matches in Curated collections

Choose **Rules → Pending updates** or the arriving and leaving counts
in the directory. **Review updates** shows both groups, even when the
total stays the same. Skip an arrival or pin a departure before saving.
The shared list stays unchanged until you confirm.

## Use a collection for games

As an Admin, open **Used in** to see each library once. **Supplies games**
shows direct and bundle paths. **Shelf only** means the audience can
browse games it gets elsewhere. Check display and the Live count alongside
**Unpublished changes**. A shelf removed from Draft can still appear in
Live. Use **Check visibility** on a draft shelf to compare the two.

Choose **Use in library…** and search by name. This opens **Edit library**
with the collection ready to add, or opens the existing lineup when the
library already uses it. Check the game count and
[choose whether to add a shelf](library-audience-workspace.md#add-games-and-optional-shelves).
For a new draft choose **New library…**.
You can also select multiple rows in **All collections** and choose
**Build library from …**.

Before deleting a collection, remove it as a direct game source and from
every bundle, including unused bundles. Deleting it removes remaining
shelf placements from drafts. Published shelves remain until their
libraries publish again.

## Group collections in a bundle

In **Collections → Bundles**, choose **New bundle**. You can also check
rows in **All collections** and choose **Create bundle**. Name the bundle
and choose 1 to 500 distinct collections. Bundles contain collections only.
Choose **Review bundle**, check the game count and select **Create bundle**.
[Link the bundle](library-audience-workspace.md#combine-collections) in
each library that should follow it.

Open the bundle to change its membership. **Review bundle** shows added
and removed collections, games gained or lost per draft, games kept through
other sources and collections kept as shelves only. **Save bundle** updates
every linked draft. Shelf placement, audience limits and publication
remain independent. Reload and review again if another editor changed it.

Unlink a bundle from every library before deleting it. Deleting the bundle
keeps its collections and games.

## Investigate a missing game

1. In **Preview**, choose an attached **Library**. Use **Draft** to check the
   saved rules before publishing, **Live** for the published audience, or
   **Changes** for games entering or leaving this shelf. The shelf uses the
   draft order and details in Draft and the last published lineup in Live.
   Empty shelves are omitted from the consumer app.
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
