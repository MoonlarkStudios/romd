using Microsoft.EntityFrameworkCore;

namespace Romd.Persistence.Catalog;

public static class TitleSourceUnlink
{
    /// <summary>Removes the BIOS links and returns each entry's title at the moment of deletion.</summary>
    public static Task<Dictionary<int, int>> ForBiosAsync(RomdDbContext db, int[] entryIds, CancellationToken ct) =>
        db.Database.SqlQuery<RemovedLink>($"""
            DELETE FROM romd."TitleSourceLinks"
            WHERE "SourceEntryId" = ANY({entryIds})
            RETURNING "SourceEntryId", "TitleId"
            """).ToDictionaryAsync(link => link.SourceEntryId, link => link.TitleId, ct);

    private sealed record RemovedLink(int SourceEntryId, int TitleId);
}
