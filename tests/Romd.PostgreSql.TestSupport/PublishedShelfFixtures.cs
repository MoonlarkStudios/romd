using Microsoft.EntityFrameworkCore;
using Romd.Persistence;
using Romd.Persistence.Entities;

namespace Romd.PostgreSql.TestSupport;

public static class PublishedShelfFixtures
{
    // For fixtures which create materialized titles directly instead of running the worker.
    public static async Task SeedPublishedShelvesAsync(this RomdDbContext db, params int[] libraryIds)
    {
        await db.Libraries.Where(l => libraryIds.Contains(l.Id) && l.LastMaterializedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(l => l.LastMaterializedAt, DateTimeOffset.UnixEpoch));
        await db.PublishedLibraryShelves.Where(s => libraryIds.Contains(s.LibraryId)).ExecuteDeleteAsync();
        var placements = db.LibraryCollections.Where(p => libraryIds.Contains(p.LibraryId));
        db.PublishedLibraryShelves.AddRange(await (
            from p in placements
            join c in db.Collections on p.CollectionId equals c.Id
            select new PublishedLibraryShelfEntity
            {
                LibraryId = p.LibraryId,
                CollectionId = p.CollectionId,
                Name = c.Name,
                Description = c.Description,
                PlatformId = c.PlatformId,
                CoverMediaId = c.CoverMediaId,
                TotalCount = c.Items.Count,
                SortOrder = p.SortOrder,
                IsFeatured = p.IsFeatured
            }).ToListAsync());
        db.PublishedLibraryShelfItems.AddRange(await (
            from p in placements
            join i in db.CollectionItems on p.CollectionId equals i.CollectionId
            where db.MaterializedLibraryTitles.Any(t => t.LibraryId == p.LibraryId && t.TitleId == i.TitleId && t.IsOwned)
            select new PublishedLibraryShelfItemEntity
            {
                LibraryId = p.LibraryId,
                CollectionId = p.CollectionId,
                TitleId = i.TitleId,
                SortOrder = i.SortOrder
            }).ToListAsync());
        await db.SaveChangesAsync();
    }
}
