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
tracked game may still need files. Most new libraries start with tracked
titles only.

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

On a fresh installation, **All Titles** is already assigned to the initial
administrator as a draft. It includes owned games from every system, even
untracked and unrated games and refused classifications. If that suits your
audience, open **Libraries → All Titles → Preview** and check the games.

For a smaller library, try a collection of SNES games.

1. In **Catalog → All titles**, filter to SNES. Check one game, then
   choose **Select all … matches** to include the whole result. Uncheck
   any games to skip.
2. Choose **Add to… → New collection** and give it a name. Use **Curated ·
   Add once** for today's picks, **Curated · Review suggestions** to
   approve future matches or **Dynamic · Update automatically** to keep
   the selection up to date. Choose **Review collection**, check the
   games and select **Create collection**.
3. Open **Libraries → New library**, name it **Living room** and select
   **Choose collections and bundles**. Pick the collection and set the
   maximum age. **Flag for review** keeps unrated games hidden. Choose
   **Show** only if this audience should see them. Select **Create draft**.
4. In **Composition → Sources**, choose **Games only**, **Browsable shelf**
   or **Featured on Home** for this collection. To add a favorite just
   for this audience, choose **Add individual games**.
5. Open **Audience limits**. Tracking, ratings and other limits also apply
   to handpicks. **Include untracked titles** allows untracked games from
   your sources. **Include missing games** allows eligible games without
   downloadable files. Check **Game results** for exclusion reasons and
   choose **Save and preview** after edits.

You can also start with **Empty library** or **All tracked games**. To
reuse several collections across audiences, [create a bundle](collection-workspace.md#group-collections-in-a-bundle)
and link it to each library. Give each audience its own limits and shelves.

## 5. Publish and assign people

Choose **Review & publish**, check the projected changes and confirm with
**Publish library**. After later edits or imports, confirm with **Publish
changes**. People keep seeing the previous published games until the new
publication succeeds.

The library list and **Settings** show both games and releases. One game can have
several releases, such as regional versions or revisions.

In **People**, use **Assign a person**. Create accounts through **Manage people
and roles** when needed. Each person has one assigned library, wherever they
play. Use **Preview → Live** to inspect the audience's published experience.

To offer a library as the default when creating accounts, turn on **Default
library** in its **Library details**. You can choose **All Titles** or a library
with narrower rules for family and guests. This setting leaves existing
assignments in place.

Changes to shared shelves can appear immediately for games people already
have access to. See [audience libraries](library-audience-workspace.md)
and [collections](collection-workspace.md) for the details. The existing
test installation needs an [isolated cutover rehearsal](../development/library-cutover.md)
before replacing older library dependencies.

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
| Ratings or tracking exclude games | Check exclusion reasons under **Composition → Audience limits** and review the unrated-game policy. |
| Catalog entries exist but no files are owned | Review import outcomes in **Jobs** and the title's files. |
| Imports or rule edits are newer than publication | After saving and letting the catalog settle, choose **Review & publish**. |
