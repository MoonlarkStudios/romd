# Audience libraries

A library determines which games a person can access, which rating policy
applies and which collections they see. Each account can have one assigned
library, wherever the person plays. Collections organize games without granting
additional access. Start with [Your first library](first-library.md) for a
complete walkthrough.

## Create or open a library

Use **Libraries → New library** to name the library and set a maximum
content-rating age. Choose **Select with rules** to set systems or **Handpick
games** to pick individual titles, then choose **Create draft**. The library
list and **Overview** show distinct owned games alongside published releases.
Regional versions and revisions can give one game several releases.

Search by library name or filter by publication status. Choose **Drafts and
unpublished changes** to find libraries awaiting their first publication or an
update. Choose **Invalid library rules** to find libraries that need repair
before publication. The Dashboard links to these same lists. Returning from a
library keeps your search and status filter.

## Start from another library

In **New library** or **Games**, choose how to read another library under
**Source mode**, then select it under **Game source**.

- **Published** is the default. It uses the games from the source's last
  publication. Saving changes to the source leaves that selection intact.
- **Live rules** uses the source's saved settings, even before its first
  publication. Unsaved edits have no effect. Choose a library to continue,
  or select **Entire catalog** to remove the source.

For example, choose **Live rules** and an unpublished Essentials draft as
the source for Family. Use **Select with rules**, leave untracked games off
and set a lower maximum age. Check **Game results**, save and review the
publication. You can publish Family while Essentials is still a draft.
Publishing Family only updates Family's game access.

Each library follows its own source mode. If Essentials uses the published
games from Tracked, Family sees saved Essentials changes applied to that
published selection. Edits to Tracked enter the selection when Tracked
publishes. Family still applies its own tracking, rating, system and file
settings. **Handpick games** can narrow the source selection. In **Select
with rules**, **Include specific games** can also add games outside the
source. Those additions must pass the other restrictions, including age.

A change to the source selection flags dependent libraries for review.
Each keeps its previous games until you publish it separately, including
when you remove games. **Game results** compares the form with its saved
settings. **Review publication** compares the saved result with what players
can access. **Inherit collections** is independent of the game source mode
and updates shelf placement on save.

A library cannot use itself or a descendant as a source. Change the source
of every dependent library before deleting its parent.

## Choose games and ratings

In **Games**, rules and results sit side by side on wide screens. Use the
**Game selection / Results** switch on smaller screens.

In **Content ratings**, set the maximum age and choose what to do **When a
game has no rating**. The default, **Flag for review**, keeps unrated games hidden. The
strictest available rating board is used unless you choose another basis under
**Rating sources and exceptions**. Imported files do not establish a reviewed
age rating. Ratings apply to handpicked games and attached collections too.

**Select with rules** builds an audience from systems and genres. Explicit
inclusions bypass genre rules, while tracking, ratings and system scope still
apply. Explicit exclusions stay excluded. **Handpick games** starts from an
explicit list. An empty list creates an empty library under the same restrictions.

For original multi-disc games, **Disc sets** chooses accepted sets. Every member
still follows the audience rules. Resolve selection issues, then save and publish
the chosen membership.

## Tracking and ownership

New libraries consider tracked titles. Track a title from the catalog when you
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

Each result page evaluates again, so concurrent catalog changes can alter totals
between pages. Choose **Save changes** when the draft is right. The save bar
shows when your changes are saved. Unsaved edits require a decision before
leaving the workspace. Use **Preview** to check the published audience.

## Publish changes

**Save changes** records configuration. Choose **Publish library** for the first
publication and **Publish changes** after later imports, policy edits, or tracking
changes. Consumers keep the previous published snapshot until publication succeeds.

Review the change in owned games, assigned account count, and shelves that will
become empty before confirming publication. If the inputs change, review the new
impact before trying again. The library shows the latest publication job and its
outcome. Repair invalid rules or wait for a catalog rebuild, then review and publish
again when prompted.

## Arrange collections

Use **Collections** to attach, detach, reorder and feature shared collections.
Attachment controls placement for this audience. Editing a shared collection
changes it for all attached libraries. Empty filtered collections remain manageable
here and are omitted from consumer shelves. See [Collections](collection-workspace.md).

Turn on **Inherit collections** alongside **Game source** to follow the
source's shelves. This takes effect when you save. Collections already attached
locally stay local. Hide an inherited shelf in **Collections** and attach it
again to restore it. Rearranging or featuring shelves here preserves your
layout as the source adds new shelves at the end. Removing a shelf from the
source removes its inherited placements. Changing sources or turning off
inheritance clears inherited placements and overrides, keeping local shelves.
A shelf can only show games available to that audience.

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

**Preview** shows owned games in the published audience, including collection
order. Use **Filter by collection** to see an attached collection. The game
picker, **Game results**, and **Preview** use the title's selected cover.
Preview does not simulate a device or promise emulator compatibility.

The signed-in consumer web app updates its library views and restarts paging
when it observes a new publication.

For details on snapshots, counts and concurrency, see
[library publication](../architecture/library-publication.md). Tracking
membership and affected library revisions change atomically in PostgreSQL.
Failed writes leave both unchanged.
See the [database boundary](../self-hosting/configuration.md#database-and-installation-boundary)
for the current fresh baseline.
