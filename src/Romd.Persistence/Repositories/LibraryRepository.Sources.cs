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
    public async Task LockLibraryGraphAsync(int? proposedSourceId, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Library relationship changes require a transaction.");

        await context.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(1380928836, 27)", ct);

        // Order a new edge against publication of this parent only. If the worker already
        // checked for children, wait for its commit before validating the source. Otherwise
        // the worker's activation UPDATE waits and its invalidation sees the new child.
        if (proposedSourceId is int sourceId)
            await context.Database.ExecuteSqlInterpolatedAsync(
                $"""SELECT "Id" FROM romd."Libraries" WHERE "Id" = {sourceId} FOR SHARE""", ct);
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

    public Task<bool> HasDerivedLibrariesAsync(int libraryId, CancellationToken ct) =>
        context.Libraries.AnyAsync(l => l.SourceLibraryId == libraryId, ct);

    public async Task<bool> CanUseSourceAsync(int? libraryId, int sourceId, LibrarySourceMode mode, CancellationToken ct)
    {
        if (await LibrarySourcePlan.ResolveAsync(context, libraryId, sourceId, mode, ct) is null)
            return false;
        if (libraryId is not int childId)
            return true;

        return !await WouldCreateCycleAsync(context, childId, sourceId, ct);
    }

    internal static Task<bool> WouldCreateCycleAsync(RomdDbContext context, int childId, int sourceId, CancellationToken ct)
    {
        // UNION terminates even if data was corrupted outside the application.
        return context.Database.SqlQuery<int>($"""
            WITH RECURSIVE ancestors AS (
                SELECT "Id", "SourceLibraryId" FROM romd."Libraries" WHERE "Id" = {sourceId}
                UNION
                SELECT parent."Id", parent."SourceLibraryId" FROM romd."Libraries" parent
                JOIN ancestors child ON parent."Id" = child."SourceLibraryId"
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
            var ids = rows.Where(l => (mode is null || LibraryEntity.DeserializeConfig(l.ConfigurationJson).SourceMode == mode)
                    && visited.Add(l.Id))
                .Select(l => l.Id).ToArray();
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
