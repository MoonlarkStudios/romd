using ErrorOr;
using Microsoft.EntityFrameworkCore;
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

    public Task<bool> HasDerivedLibrariesAsync(int libraryId, CancellationToken ct) =>
        context.Libraries.AnyAsync(l => l.SourceLibraryId == libraryId, ct);

    public async Task<bool> CanUseSourceAsync(int? libraryId, int sourceId, CancellationToken ct)
    {
        if (sourceId == libraryId || !await context.PublishedLibraries().AnyAsync(l => l.Id == sourceId, ct))
            return false;
        if (libraryId is not int childId)
            return true;

        // UNION terminates even if data was corrupted outside the application.
        return !await context.Database.SqlQuery<int>($"""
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
        // A grandchild still depends on the child's unchanged, published generation.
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

        var now = DateTimeOffset.UtcNow;
        await context.Libraries.Where(l => l.SourceLibraryId == libraryId)
            .ExecuteUpdateAsync(update => update
                .SetProperty(l => l.NeedsMaterialization, true)
                .SetProperty(l => l.MaterializationRevision, _ => Guid.NewGuid())
                .SetProperty(l => l.UpdatedAt, now), ct);
    }
}
