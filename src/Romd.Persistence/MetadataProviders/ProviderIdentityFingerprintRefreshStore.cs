using System.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Domain.Catalog;

namespace Romd.Persistence.MetadataProviders;

public sealed class ProviderIdentityFingerprintRefreshStore(RomdDbContext db) : IProviderIdentityFingerprintRefreshStore
{
    public Task<ProviderIdentityFingerprintBacklog> ReadBacklogAsync(CancellationToken ct) =>
        db.Database.SqlQuery<ProviderIdentityFingerprintBacklog>($"""
            SELECT (SELECT count(*) FROM romd."TitleIdentityFingerprints" stored
                    WHERE stored."PolicyVersion" IS DISTINCT FROM {ProviderIdentityPolicy.Version}
                       OR EXISTS (SELECT FROM romd."TitleIdentityFingerprintInvalidations" marker
                                  WHERE marker."TitleId" = stored."TitleId")) AS "StaleTitles",
                   EXISTS (SELECT FROM romd."TitleIdentityFingerprintInvalidations" marker
                           WHERE NOT EXISTS (SELECT FROM romd."TitleIdentityFingerprints" stored
                                             WHERE stored."TitleId" = marker."TitleId")) AS "HasOrphanedInvalidations"
            """).SingleAsync(ct);

    public async Task<ProviderIdentityFingerprintBatch?> TryRefreshStagedAsync(int afterTitleId, int limit, CancellationToken ct)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(afterTitleId);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(limit);
        if (db.Database.CurrentTransaction?.GetDbTransaction().IsolationLevel != IsolationLevel.ReadCommitted)
            throw new InvalidOperationException("Fingerprint refresh requires a caller-owned ReadCommitted transaction.");

        // Acquiring the guard and reading facts must use separate ReadCommitted statements. No input or cache
        // rows have been read before this statement. The owning JobRunner already holds its execution claim.
        if (!await db.Database.SqlQuery<bool>($"""SELECT romd.title_identity_try_lock_refresh() AS "Value" """).SingleAsync(ct))
            return null;

        var ids = await db.Database.SqlQuery<int>($"""
            SELECT stored."TitleId" AS "Value" FROM romd."TitleIdentityFingerprints" stored
            WHERE stored."TitleId" > {afterTitleId}
              AND (stored."PolicyVersion" IS DISTINCT FROM {ProviderIdentityPolicy.Version}
                   OR EXISTS (SELECT FROM romd."TitleIdentityFingerprintInvalidations" marker
                              WHERE marker."TitleId" = stored."TitleId"))
            ORDER BY stored."TitleId" LIMIT {limit} FOR UPDATE SKIP LOCKED
            """).ToArrayAsync(ct);
        if (ids.Length == 0)
        {
            int removed = await RemoveOrphansAsync(limit, ct);
            return new(afterTitleId, 0, removed);
        }

        int updated = await db.Database.ExecuteSqlAsync($"""
            UPDATE romd."TitleIdentityFingerprints" stored
            SET "PolicyVersion" = {ProviderIdentityPolicy.Version},
                "Fingerprint" = live."Fingerprint", "HasDatMatches" = live."HasDatMatches"
            FROM romd.provider_identity_fingerprints_live({ids}, {ProviderIdentityPolicy.Version}) live
            WHERE live."TitleId" = stored."TitleId"
            """, ct);
        if (updated != ids.Length)
            throw new InvalidOperationException("Each claimed title must produce a live fingerprint.");

        await db.Database.ExecuteSqlAsync($"""
            DELETE FROM romd."TitleIdentityFingerprintInvalidations" WHERE "TitleId" = ANY({ids})
            """, ct);
        return new(ids.Max(), updated, 0);
    }

    private Task<int> RemoveOrphansAsync(int limit, CancellationToken ct) =>
        db.Database.ExecuteSqlAsync($"""
            DELETE FROM romd."TitleIdentityFingerprintInvalidations" marker
            WHERE (marker."TitleId", marker."WriterXid") IN (
                SELECT orphan."TitleId", orphan."WriterXid"
                FROM romd."TitleIdentityFingerprintInvalidations" orphan
                WHERE NOT EXISTS (SELECT FROM romd."TitleIdentityFingerprints" stored
                                  WHERE stored."TitleId" = orphan."TitleId")
                ORDER BY orphan."TitleId", orphan."WriterXid" LIMIT {limit})
            """, ct);
}
