using Microsoft.EntityFrameworkCore;

namespace Romd.Persistence.Repositories;

/// <summary>Catalog-only observations prevent a shelf refresh from making itself pending.</summary>
internal static class SmartCollectionState
{
    internal sealed record Status(int Id, bool Pending, long? CheckedAt, long? FailedAt)
    {
        public string Label => FailedAt.HasValue ? "Failed" : Pending ? "Pending" : "Current";
        public DateTimeOffset? LastChecked => CheckedAt is long ms ? DateTimeOffset.FromUnixTimeMilliseconds(ms) : null;
    }

    internal static IQueryable<Status> Read(RomdDbContext db) => db.Database.SqlQuery<Status>($"""
        SELECT c."Id", r.checked_at AS "CheckedAt", r.failed_at AS "FailedAt",
            r.observed IS DISTINCT FROM ARRAY(SELECT writer FROM romd.smart_catalog_versions ORDER BY writer)::text AS "Pending"
        FROM romd."Collections" c
        LEFT JOIN romd.smart_collection_refresh r ON r.collection_id = c."Id"
        WHERE c."Behavior" = 'Smart' AND NOT c."IsSystem"
        """);

    internal static Task<string> VersionAsync(RomdDbContext db, CancellationToken ct) =>
        db.Database.SqlQuery<string>($"""
            SELECT ARRAY(SELECT writer FROM romd.smart_catalog_versions ORDER BY writer)::text AS "Value"
            """).SingleAsync(ct);

    // A separate statement after the guard sees the last catalog writer's committed version.
    private static Task<bool> TryGuardAsync(RomdDbContext db, CancellationToken ct) =>
        db.Database.SqlQuery<bool>($"""SELECT pg_try_advisory_xact_lock(1380928836, 79) AS "Value" """).SingleAsync(ct);

    internal static async Task<bool> CanActivateAsync(RomdDbContext db, string version, CancellationToken ct) =>
        await TryGuardAsync(db, ct) && version == await VersionAsync(db, ct);

    internal static Task CompleteAsync(RomdDbContext db, int id, string version, DateTimeOffset now, CancellationToken ct) =>
        db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd.smart_collection_refresh (collection_id, observed, checked_at)
            VALUES ({id}, {version}, {now.ToUnixTimeMilliseconds()})
            ON CONFLICT (collection_id) DO UPDATE SET observed = excluded.observed,
                checked_at = excluded.checked_at, failed_at = NULL
            """, ct);

    internal static Task ClearAsync(RomdDbContext db, int id, CancellationToken ct) =>
        db.Database.ExecuteSqlInterpolatedAsync($"DELETE FROM romd.smart_collection_refresh WHERE collection_id = {id}", ct);

    // Follow Live rules for access. Only the publishing audience's own shelves
    // supply presentation, including Dynamic shelves which grant no access.
    internal static async Task<bool> ReadyAsync(RomdDbContext db, int libraryId, bool guard, CancellationToken ct)
    {
        var ids = await db.Database.SqlQuery<int>($"""
            WITH RECURSIVE inputs(id) AS (
                SELECT {libraryId}
                UNION
                SELECT edge.source_id FROM inputs JOIN (
                    SELECT "LibraryId" AS child_id, "SourceId" AS source_id FROM romd."LibraryDependencies" WHERE "Mode" = 1
                    UNION ALL
                    SELECT "Id", "SourceLibraryId" FROM romd."Libraries"
                    WHERE "SourceLibraryId" IS NOT NULL AND CASE WHEN pg_input_is_valid("ConfigurationJson", 'jsonb')
                        THEN "ConfigurationJson"::jsonb->'SourceMode' = '1'::jsonb ELSE false END
                ) edge ON edge.child_id = inputs.id
            )
            SELECT c."Id" AS "Value" FROM inputs i
            JOIN romd."EffectiveLibraryCollectionSources" s ON s."LibraryId" = i.id
            JOIN romd."Collections" c ON c."Id" = s."CollectionId" WHERE c."Behavior" = 'Smart'
            UNION
            SELECT c."Id" FROM romd."LibraryCollections" p
            JOIN romd."Collections" c ON c."Id" = p."CollectionId"
            WHERE p."LibraryId" = {libraryId} AND c."Behavior" = 'Smart'
            """).ToArrayAsync(ct);
        if (ids.Length == 0)
            return true;
        if (guard && !await TryGuardAsync(db, ct))
            return false;
        return !await Read(db).AnyAsync(r => ids.Contains(r.Id) && (r.Pending || r.FailedAt != null), ct);
    }
}
