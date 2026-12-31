using Microsoft.EntityFrameworkCore;
using Romd.Domain.Libraries;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Queries;

internal static class PublishedShelfQueries
{
    private static readonly string Valid = LibraryConfigurationState.Valid.ToString();

    internal sealed class Summary
    {
        public required PublishedLibraryShelfEntity Shelf { get; init; }
        public int ItemCount { get; init; }
    }

    // A saved shelf is presentation only. It never authorizes access to a title.
    internal static IQueryable<PublishedLibraryShelfItemEntity> PublishedShelfItems(this RomdDbContext db, int libraryId) =>
        db.PublishedLibraryShelfItems.AsNoTracking().Where(i => i.LibraryId == libraryId &&
            db.Libraries.Any(l => l.Id == libraryId && l.ConfigurationState == Valid && l.LastMaterializedAt != null) &&
            db.MaterializedLibraryTitles.Any(t => t.LibraryId == libraryId && t.IsOwned && t.TitleId == i.TitleId));

    internal static IQueryable<Summary> PublishedShelfSummaries(this RomdDbContext db, int libraryId)
    {
        var items = db.PublishedShelfItems(libraryId);
        return db.PublishedLibraryShelves.AsNoTracking().Where(s => s.LibraryId == libraryId)
            .Select(s => new Summary { Shelf = s, ItemCount = items.Count(i => i.CollectionId == s.CollectionId) });
    }
}
