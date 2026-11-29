using Microsoft.EntityFrameworkCore;

namespace Romd.Persistence.Realtime;

/// <summary>
///     Stages a payload-less admin realtime signal in the caller's open transaction unless an
///     unclaimed, claimable row of the same type and schema already exists. The reused row is
///     locked FOR UPDATE until the caller's transaction ends, so a relay claim waits and delivers
///     it after the caller's mutation. SKIP LOCKED never waits: a row being claimed or held by
///     another writer leads to a new row instead.
/// </summary>
public static class AdminRealtimeSignalCoalescing
{
    private const string EmptyPayloadJson = "{}";

    public static async Task StageAsync(RomdDbContext context, string eventType, DateTimeOffset now, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Coalesced outbox signals require a caller-owned transaction.");

        long nowMilliseconds = now.ToUnixTimeMilliseconds();
        int schemaVersion = AdminRealtimeSchemaVersions.CurrentFor(eventType);
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."AdminRealtimeOutboxEvents"
                ("EventType", "PayloadJson", "SchemaVersion", "CreatedAtUtc", "AvailableAtUtc", "Attempts")
            SELECT {eventType}, {EmptyPayloadJson}, {schemaVersion}, {nowMilliseconds}, {nowMilliseconds}, 0
            WHERE NOT EXISTS (
                SELECT 1 FROM romd."AdminRealtimeOutboxEvents" pending
                WHERE pending."EventType" = {eventType}
                  AND pending."SchemaVersion" = {schemaVersion}
                  AND pending."ProcessedAtUtc" IS NULL
                  AND pending."ClaimId" IS NULL
                  AND pending."AvailableAtUtc" <= {nowMilliseconds}
                LIMIT 1
                FOR UPDATE SKIP LOCKED)
            """, ct);
    }
}
