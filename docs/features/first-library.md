# Your first library

This walkthrough takes an administrator from an empty ROMD server to a library
someone in the household can browse and play. First complete
[server installation](../self-hosting/README.md) or
[development setup](../development/getting-started.md), then sign in to the
**admin portal** with the account configured for that installation.

ROMD supplies no games or BIOS files. You provide your own collection. A DAT
catalog describes expected releases and their checksums. Importing a DAT
alone never downloads game files.

On a new server the Dashboard guides the initial administrator through system
setup, catalog readiness, importing and publication. If the catalog is still
processing, let it finish before importing games. You can also include the DAT
in the same upload as your games.

## 1. Add a system and a catalog

Open **Systems → Add system**, search for a system, and choose **Add to your
systems**. Adding a system enables your local workspace. You can choose
a catalog later.

In that system, open **Catalog sources → Add source**. Choose an available
verified subscription or upload a compatible extracted DAT/XML file. Review
the document before approving its import, then watch the accepted work in
**Jobs**. Each source contributes release definitions. A system can use
several sources.

Subscription updates are prepared for review, never silently activated.
For source setup, replacement and removal, see
[Systems and catalog sources](system-setup.md) and
[DAT subscriptions](dat-subscriptions.md).

## 2. Import your games

Use **Import files** on the Dashboard or the import action in **ROMs**. Select
the target system and upload your files or supported ZIP/7z archives. Large
collections can skip the browser transfer. When a drop folder is configured,
Managers can open the **Server folder** tab and choose **Import from server
folder**. ROMD clears stored files from the drop folder and leaves files that
need review. For automatic checks and one-off copies through the Admin API, see
[the server configuration](../self-hosting/configuration.md#path-import).

Follow the import in **Activity** and open its results. ROMD matches content
against the catalog by checksum. The default settings skip unmatched ROMs.
Check the rejected and skipped counts even when the upload completed.

Open **Catalog → Tracked titles** to review your collection. Use **All titles**
to find more games to track. Tracking marks games you want to collect. A
tracked game may still need files. New libraries start with tracked titles only.

See [Importing ROMs](archive-imports.md),
[tracked-title imports](tracked-title-imports.md) and
[disc compression](disc-compression.md) for supported formats and limits.

## 3. Add metadata and artwork

Configure the providers you want under **Integrations**. IGDB supplies game
metadata and artwork. SteamGridDB supplies additional artwork. You can also
inspect imported files and manage your library without a provider.

Open **Catalog → Needs review** to resolve uncertain provider matches and complete
missing metadata or artwork. Review suggested identities before accepting them.
Open a title to edit its description in **Metadata** or curate images in
**Artwork**. **Releases** shows the files and hashes for each release, and
**Ratings** shows the title's official age ratings.

Use [artwork completion](unified-artwork-completion.md) and
[artwork curation](artwork-curation.md) for the detailed workflow.

## 4. Choose the audience's games

On a fresh installation, the initial administrator already has a draft
library named **All Titles**. Its settings allow owned games across all
systems, including untracked and unrated games and refused classifications.
Check **Libraries → All Titles → Preview → Draft** before sharing it.

For a narrower audience, try building a library of SNES games.

1. In **Catalog → All titles**, filter to SNES. Check a game and choose
   **Select all … matches** to include the entire result. Uncheck games
   to skip them.
2. Choose **Add to… → New collection** and name the list. **Curated ·
   Add once** keeps today's games. **Curated · Review suggestions** saves
   the rule for your review. **Dynamic · Update automatically** follows
   new matches and drops games that stop matching. Choose **Review
   collection**, check the games and select **Create collection**.
3. Open **Libraries → New library**, name it **Living room** and choose
   **Create draft**. In **Edit library**, choose **Add collections…**.
   Find and check your SNES collection.
4. Check the predicted game count and choose **Add 1 to draft**.
   To let people browse the SNES collection, drag it to **Shelves** or
   choose **+ Shelf**. Select its star to feature it on Home.
5. Open **Audience limits**. New libraries start with tracked games only.
   Set the maximum age and decide how to handle unrated games. **Flag for
   review** keeps them hidden. Choose the **owned games in draft**
   count to check exclusions and missing files. These edits save
   automatically to Draft.

For a broader lineup, the same picker includes **All tracked games** and
**All titles**. Both follow future additions and respect the limits you
set. To reuse several collections across audiences,
[create a bundle](collection-workspace.md#group-collections-in-a-bundle).

To make a deliberate exception, open **Exceptions → Find a game**.
**Allow** can admit a game outside the collection or above the age limit.
**Exclude** blocks it across all sources here. Review the named game and
audience before confirming. [Library exceptions](library-audience-workspace.md#allow-or-exclude-a-game)
leave global tracking and shared collections unchanged.

## 5. Publish and assign people

Choose **Preview → Draft**, then **Review & publish**. Check games entering
or leaving, allowances that bypass limits and any shelf changes. Confirm
the requested approvals and choose **Publish library**. After later edits
or imports, choose **Publish changes**. People keep their published games
and shelves until the new publication succeeds.

The library list and **Settings** show both games and releases. One game can have
several releases, such as regional versions or revisions.

In **People**, choose **Add person**, select an account and confirm **Add
access**. Use **Manage people and roles** to create accounts. The first
membership sets the starting library. Adding another [keeps the person's
other memberships](library-audience-workspace.md#manage-library-memberships).
Use **Preview → Live** to inspect the audience's published experience.

To offer a library as the default when creating accounts, turn on **Default
library** in its **Library details**. You can choose **All Titles** or a library
with narrower rules for family and guests. This setting leaves existing
assignments in place.

A shared or Dynamic collection can change several drafts. Publish each
library separately to update its games, shelf order, featured collections
and shelf details. See [audience libraries](library-audience-workspace.md)
and [collections](collection-workspace.md) for the details.

## 6. Browse and play

Open the **consumer portal** from the published starter library or the
Dashboard and sign in as the assigned person. **Browse**
searches their library. Open a game to see its details and releases. Choose
**Download**, or **Play Now** when that release supports browser playback.

For a TV and controller, see [Ottercade](../../clients/romd_console/README.md).
Its native builds and emulator/platform combinations remain experimental.

Continue with [Browsing and playing](browsing-and-playing.md),
[downloads and exports](downloads-and-exports.md), or the
[full documentation index](../README.md).

## If the library looks empty

| Check | What to do |
| --- | --- |
| The first library has not been published | Choose **Review & publish**, confirm and inspect the job outcome. |
| The wrong audience is assigned | Check the library's **People** tab and the person's account. |
| Ratings or tracking exclude games | Check exclusion reasons under **Edit library → Audience limits** and review the unrated-game policy. |
| Catalog entries exist but no files are owned | Review import outcomes in **Jobs** and the title's files. |
| Imports or rule edits are newer than publication | After saving and letting the catalog settle, choose **Review & publish**. |
