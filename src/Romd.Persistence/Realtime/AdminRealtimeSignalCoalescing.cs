using Microsoft.EntityFrameworkCore;

namespace Romd.Persistence.Realtime;

/// <summary>
///     Stages payload-less admin realtime signals in the caller's open transaction with one
///     statement. Each requested type is skipped when an unclaimed, claimable row of the same type
///     and schema already exists. The reused row is locked FOR UPDATE until the caller's
///     transaction ends, so a relay claim waits and delivers it after the caller's mutation.
///     SKIP LOCKED never waits: a row being claimed or held by another writer leads to a new row
///     instead. Types are evaluated independently and inserted in request order.
/// </summary>
public static class AdminRealtimeSignalCoalescing
{
    private const string EmptyPayloadJson = "{}";

    public static async Task StageAsync(RomdDbContext context, IReadOnlyCollection<string> eventTypes,
        DateTimeOffset now, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Coalesced outbox signals require a caller-owned transaction.");

        // One statement cannot see its own inserts, so a repeated type would insert twice.
        string[] types = eventTypes.Distinct(StringComparer.Ordinal).ToArray();
        int[] schemaVersions = types.Select(AdminRealtimeSchemaVersions.CurrentFor).ToArray();
        long nowMilliseconds = now.ToUnixTimeMilliseconds();
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."AdminRealtimeOutboxEvents"
                ("EventType", "PayloadJson", "SchemaVersion", "CreatedAtUtc", "AvailableAtUtc", "Attempts")
            SELECT signal.event_type, {EmptyPayloadJson}, signal.schema_version, {nowMilliseconds}, {nowMilliseconds}, 0
            FROM unnest({types}::text[], {schemaVersions}::integer[]) WITH ORDINALITY
                AS signal(event_type, schema_version, position)
            WHERE NOT EXISTS (
                SELECT 1 FROM romd."AdminRealtimeOutboxEvents" pending
                WHERE pending."EventType" = signal.event_type
                  AND pending."SchemaVersion" = signal.schema_version
                  AND pending."ProcessedAtUtc" IS NULL
                  AND pending."ClaimId" IS NULL
                  AND pending."AvailableAtUtc" <= {nowMilliseconds}
                LIMIT 1
                FOR UPDATE SKIP LOCKED)
            ORDER BY signal.position
            """, ct);
    }
}
