using Microsoft.EntityFrameworkCore;

namespace Romd.Persistence.Catalog;

internal static class TitleSourceLinkLock
{
    /// <summary>
    ///     Locks links against a BIOS unlink and their entries against a new DAT game's foreign key.
    ///     Both can change coverage or ownership without locking the parent title.
    /// </summary>
    public static Task AcquireAsync(RomdDbContext db, int[] titleIds, CancellationToken ct) =>
        titleIds.Length == 0 ? Task.CompletedTask : db.Database.ExecuteSqlAsync(
            $"""
            SELECT 1
            FROM romd."TitleSourceLinks" link
            JOIN romd."SourceEntries" entry ON entry."Id" = link."SourceEntryId"
            WHERE link."TitleId" = ANY({titleIds})
            ORDER BY link."SourceEntryId" FOR UPDATE OF link, entry NOWAIT
            """, ct);
}
