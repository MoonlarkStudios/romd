# Library cutover rehearsal

Use this checklist for the one test installation moving to independent
[libraries](../features/library-audience-workspace.md) and shared
[collections](../features/collection-workspace.md). Keep all inventories,
account mappings and recovery evidence private.

## Prove recovery first

- Run the [integration tests](getting-started.md#tests-and-manual-container-commands)
  on a disposable PostgreSQL fixture. The
  [cutover case](../../tests/Romd.Hosting.IntegrationTests/Endpoints/EssentialsLibraryEndpointsTests.Cutover.cs)
  exercises two synthetic audiences, a missing parent link, an interrupted
  transaction, an obsolete publication job and independent publication.
  Transaction rollback covers the fixture only. Verify installation recovery
  separately.
- Before changing the installation, record each audience's published and
  draft game and release IDs, playable games, blocked examples, source
  paths, filters, skips, picks, exclusions, ratings, shelf order, featured
  flags, assignments and roles. Identify where a parent publication used
  to delay access. Agree on each intended difference.
- Follow [backup and restore](../self-hosting/production-deployment.md#backup-and-restore)
  using the running release. Verify the matching release and backup on
  an isolated, empty target with separate volumes, ports and project name.
  Keep the copy private and prevent outbound jobs from contacting real
  services. Verify sign-in and a known download before upgrading the copy.

## Rebuild and compare on the copy

1. Let the worker apply the schema. Keep existing collections and item
   notes. Put each shared lineup into a flat bundle. Recreate ongoing
   filters and their skips in Dynamic collections. Check the exact games
   before replacing a rule, including any picks that used to bypass limits.
2. Rebuild each draft from its bundles and direct collections. Restore
   local picks, exclusions and audience limits. Recreate shelf placement
   and featuring per library. A shelf change can already affect people
   with access. A missing source or failed refresh must block publication.
3. Compare exact visible and playable IDs, release eligibility, duplicate
   paths, notes and layouts against the inventory. Verify a blocked game
   stays blocked through every path. Check accounts still see their previous
   published games. Investigate every unplanned difference, even when
   counts agree.
4. Publish one reviewed audience at a time. Verify its assigned account
   can open allowed games and cannot download a blocked release. Confirm
   the other audience's published inventory, assignments and layout remain
   unchanged. Repeat for each audience.

## Switch or recover

Repeat the verified procedure only during the agreed maintenance window
with a fresh backup and paused edits. Stop on any unexplained access,
identity, shelf or content difference. Keep the installation offline and
restore the matching backup and release into an empty recovery target.
Verify the private inventory before reopening access. Coordinate any
destructive reset separately and preserve unrelated installation data.
