using Microsoft.EntityFrameworkCore;

namespace Romd.Persistence.Catalog;

internal static class TitleSourceLinkLock
{
    /// <summary>A BIOS unlink can lock a link without locking its parent title. Freeze the existing links after locking their titles.</summary>
    public static Task AcquireAsync(RomdDbContext db, int[] titleIds, CancellationToken ct) =>
        titleIds.Length == 0 ? Task.CompletedTask : db.Database.ExecuteSqlAsync(
            $"""
            SELECT 1 FROM romd."TitleSourceLinks" WHERE "TitleId" = ANY({titleIds})
            ORDER BY "SourceEntryId" FOR UPDATE NOWAIT
            """, ct);
}
