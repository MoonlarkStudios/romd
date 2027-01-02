using System.Text.Json;
using ErrorOr;
using Romd.Persistence.Entities;
using Microsoft.EntityFrameworkCore;
using Romd.Domain.Libraries;
using Romd.Persistence.Queries;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryRepository
{
    // Serialize graph edits before reading the old edges. Otherwise two individually valid
    // reparentings could commit a cycle. Shelf replacements use the same transaction guard.
    public async Task LockLibraryGraphAsync(int? proposedSourceId, CancellationToken ct, int[]? otherSources = null)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Library relationship changes require a transaction.");

        await context.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(1380928836, 27)", ct);

        // Order a new edge against publication of this parent only. If the worker already
        // checked for children, wait for its commit before validating the source. Otherwise
        // the worker's activation UPDATE waits and its invalidation sees the new child.
        var ids = (otherSources ?? []).Concat(proposedSourceId is int id ? [id] : Array.Empty<int>()).Distinct().ToArray();
        if (ids.Length > 0)
            await context.Database.ExecuteSqlInterpolatedAsync(
                $"""SELECT "Id" FROM romd."Libraries" WHERE "Id" = ANY({ids}) ORDER BY "Id" FOR SHARE""", ct);
    }

    public async Task LockSelectionSourcesAsync(IReadOnlyList<int> collectionIds, CancellationToken ct)
    {
        if (collectionIds.Count == 0)
            return;
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Source selection requires a transaction.");

        var ids = collectionIds.ToArray();
        await context.Database.ExecuteSqlInterpolatedAsync(
            $"""SELECT "Id" FROM romd."Collections" WHERE "Id" = ANY({ids}) ORDER BY "Id" FOR SHARE""", ct);
    }

    public async Task LockSelectionAudiencesAsync(int targetId, bool collection, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Selection review requires a transaction.");
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            WITH RECURSIVE affected(id) AS (
                (SELECT {targetId} WHERE NOT {collection}
                 UNION SELECT "LibraryId" FROM romd."EffectiveLibraryCollectionSources"
                       WHERE {collection} AND "CollectionId" = {targetId})
                UNION
                SELECT edge.child FROM affected JOIN (
                    SELECT "LibraryId" AS child, "SourceId" AS parent FROM romd."LibraryDependencies" WHERE "Mode" = 1
                    UNION ALL
                    SELECT "Id", "SourceLibraryId" FROM romd."Libraries" WHERE "SourceLibraryId" IS NOT NULL
                ) edge ON edge.parent = affected.id
            )
            SELECT "Id" FROM romd."Libraries"
            WHERE "Id" IN (SELECT id FROM affected)
               OR ({collection} AND "Id" IN (SELECT "LibraryId" FROM romd."LibraryCollections" WHERE "CollectionId" = {targetId}))
            ORDER BY "Id" FOR UPDATE
            """, ct);
    }

    public async Task LockBundlesAsync(IReadOnlyList<int> bundleIds, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Bundle selection requires a transaction.");
        var ids = bundleIds.ToArray();
        await context.Database.ExecuteSqlInterpolatedAsync(
            $"""SELECT "Id" FROM romd."Bundles" WHERE "Id" = ANY({ids}) ORDER BY "Id" FOR SHARE""", ct);
    }

    internal static async Task<bool> BundlesMatchAsync(RomdDbContext db, LibraryConfiguration config, CancellationToken ct)
    {
        if (config.Bundles.Count == 0)
            return true;
        var ids = config.Bundles.Select(b => b.BundleId).ToArray();
        var rows = await db.Bundles.Where(b => ids.Contains(b.Id))
            .Select(b => new { b.Id, b.Name, b.Revision, Members = b.Members.Select(m => m.CollectionId).Order().ToArray() })
            .ToDictionaryAsync(b => b.Id, ct);
        return config.Bundles.All(b => rows.TryGetValue(b.BundleId, out var row) &&
            row.Name == b.Name && row.Revision == b.Revision && row.Members.SequenceEqual(b.CollectionIds.Order()));
    }

    public Task<bool> HasDerivedLibrariesAsync(int libraryId, CancellationToken ct) =>
        context.Libraries.AnyAsync(l => l.SourceLibraryId == libraryId ||
            context.LibraryDependencies.Any(d => d.SourceId == libraryId && d.LibraryId == l.Id), ct);

    // Called under the proposed collections' share locks and the relationship edit guard.
    public async Task<bool> PreservesHandpicksAsync(LibraryConfiguration previous, LibraryConfiguration proposed, CancellationToken ct)
    {
        if (previous.TitleSelectionMode != LibraryTitleSelectionMode.IncludeOnly ||
            proposed.TitleSelectionMode != LibraryTitleSelectionMode.Builder || proposed.IncludeAllTitles || proposed.IncludeAllTrackedGames || proposed.IncludeMatchingGames ||
            previous.CatalogRules.Filters.Count > 0 ||
            proposed.LibraryInputs.Count > 0 || proposed.RequiredCollectionIds.Count > 0 || proposed.ExcludedCollectionIds.Count > 0)
            return false;
        var included = proposed.IncludedCollections();
        var members = await context.CollectionItems.Where(i => included.Contains(i.CollectionId))
            .Select(i => i.TitleId).Distinct().ToArrayAsync(ct);
        var original = previous.IncludeTitleIds.Except(previous.ExcludeTitleIds).ToHashSet();
        return original.Except(members).ToHashSet().SetEquals(proposed.IncludeTitleIds) &&
            members.Except(original).ToHashSet().SetEquals(proposed.ExcludeTitleIds);
    }

    public async Task<bool> CanUseSourceAsync(int? libraryId, int sourceId, LibrarySourceMode mode, CancellationToken ct)
    {
        return await CanUseInputsAsync(libraryId, new LibraryConfiguration { SourceLibraryId = sourceId, SourceMode = mode }, ct);
    }

    public async Task<bool> CanUseInputsAsync(int? libraryId, LibraryConfiguration config, CancellationToken ct)
    {
        if (await LibrarySourcePlan.ResolveAsync(context, libraryId, config, ct) is null)
            return false;
        return libraryId is not int childId || !await WouldCreateCycleAsync(context, childId,
            config.Inputs().Select(i => i.LibraryId).Distinct().ToArray(), ct);
    }

    internal static Task<bool> WouldCreateCycleAsync(RomdDbContext context, int childId, int[] sourceIds, CancellationToken ct)
    {
        // UNION terminates even if data was corrupted outside the application.
        return context.Database.SqlQuery<int>($"""
            WITH RECURSIVE edges AS (
                SELECT "Id", "SourceLibraryId" AS parent FROM romd."Libraries" WHERE "SourceLibraryId" IS NOT NULL
                UNION ALL
                SELECT "LibraryId", "SourceId" FROM romd."LibraryDependencies"
            ), ancestors("Id") AS (
                SELECT unnest({sourceIds}::integer[])
                UNION
                SELECT e.parent FROM edges e JOIN ancestors a ON e."Id" = a."Id"
            )
            SELECT "Id" AS "Value" FROM ancestors
            """).AnyAsync(id => id == childId, ct);
    }

    public Task<ErrorOr<Success>> ResetInheritedShelvesAsync(int libraryId, CancellationToken ct) =>
        new LibraryShelfInheritance(context).ReconcileAsync(libraryId, null, ct);

    private async Task InvalidateDerivedLibrariesAsync(int libraryId, bool withdrawn, CancellationToken ct)
    {
        if (!await HasDerivedLibrariesAsync(libraryId, ct))
            return;

        // Compare keys, not counts. Do this before merging the parent's temporary rows.
        // Only Published links depend on this snapshot. Withdrawal also invalidates Live rules.
        if (!withdrawn && !await context.Database.SqlQuery<bool>($"""
            SELECT EXISTS (
                SELECT 1 FROM (
                    SELECT "TitleId" FROM romd."MaterializedLibraryTitles"
                    WHERE "LibraryId" = {libraryId} AND "IsVisible"
                ) prior
                FULL JOIN pg_temp.romd_publication_titles desired USING ("TitleId")
                WHERE prior."TitleId" IS NULL OR desired."TitleId" IS NULL
            ) AS "Value"
            """).SingleAsync(ct))
            return;

        await InvalidateBranchAsync(libraryId, withdrawn ? null : LibrarySourceMode.Published, ct);
    }

    public Task InvalidateLiveDependentsAsync(int libraryId, LibraryConfiguration previous,
        LibraryConfiguration current, CancellationToken ct)
    {
        // Compare normalized saved policies by value, ignoring placement-only edits.
        var comparable = previous with { InheritCollections = current.InheritCollections };
        return previous.SourceCollectionIds.SequenceEqual(current.SourceCollectionIds) &&
            previous.Bundles.Select(b => (b.BundleId, b.Revision)).SequenceEqual(current.Bundles.Select(b => (b.BundleId, b.Revision))) &&
            previous.RequiredCollectionIds.SequenceEqual(current.RequiredCollectionIds) &&
            previous.ExcludedCollectionIds.SequenceEqual(current.ExcludedCollectionIds) &&
            JsonSerializer.Serialize(comparable) == JsonSerializer.Serialize(current)
            ? Task.CompletedTask : InvalidateBranchAsync(libraryId, LibrarySourceMode.LiveRules, ct);
    }

    private async Task InvalidateBranchAsync(int libraryId, LibrarySourceMode? firstMode, CancellationToken ct)
    {
        // Update each level before reading the next. An editor adding an edge takes FOR
        // SHARE on that level's parent, so a racing edit is either visible to the next
        // read-committed query or validates its inputs after this transaction commits.
        var visited = new HashSet<int> { libraryId };
        var mode = firstMode;
        int[] parents = [libraryId];
        var now = DateTimeOffset.UtcNow;
        while (parents.Length > 0)
        {
            var rows = await context.Libraries.Where(l => l.SourceLibraryId.HasValue && parents.Contains(l.SourceLibraryId.Value))
                .Select(l => new { l.Id, l.ConfigurationJson }).ToListAsync(ct);
            var additional = await context.LibraryDependencies.Where(d => parents.Contains(d.SourceId) &&
                    (mode == null || d.Mode == mode)).Select(d => d.LibraryId).ToArrayAsync(ct);
            var ids = rows.Where(l => (mode is null || LibraryEntity.DeserializeConfig(l.ConfigurationJson).SourceMode == mode)
                    && !visited.Contains(l.Id))
                .Select(l => l.Id).Concat(additional).Where(visited.Add).ToArray();
            if (ids.Length == 0)
                break;
            await context.Libraries.Where(l => ids.Contains(l.Id))
                .ExecuteUpdateAsync(update => update
                    .SetProperty(l => l.NeedsMaterialization, true)
                    .SetProperty(l => l.MaterializationRevision, _ => Guid.NewGuid())
                    .SetProperty(l => l.UpdatedAt, now), ct);

            // A pending child has not published. Only its live dependents see new inputs.
            mode = LibrarySourceMode.LiveRules;
            parents = ids;
        }
    }
}
