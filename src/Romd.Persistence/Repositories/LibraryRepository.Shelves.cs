using Microsoft.EntityFrameworkCore;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryRepository
{
    // The revision check already locked this audience. Draft changes invalidate
    // that same row. Capture presentation and visible membership in the same
    // transaction as the newly merged access projection, without loading games.
    private async Task PublishShelvesAsync(int libraryId, CancellationToken ct)
    {
        await context.PublishedLibraryShelves.Where(s => s.LibraryId == libraryId).ExecuteDeleteAsync(ct);
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."PublishedLibraryShelves"
                ("LibraryId", "CollectionId", "Name", "Description", "CoverMediaId", "PlatformId",
                 "SortOrder", "IsFeatured", "TotalCount")
            SELECT p."LibraryId", p."CollectionId", c."Name", c."Description", c."CoverMediaId", c."PlatformId",
                   p."SortOrder", p."IsFeatured",
                   (SELECT COUNT(*) FROM romd."CollectionItems" i WHERE i."CollectionId" = p."CollectionId")
            FROM romd."LibraryCollections" p
            JOIN romd."Collections" c ON c."Id" = p."CollectionId"
            WHERE p."LibraryId" = {libraryId};

            INSERT INTO romd."PublishedLibraryShelfItems" ("LibraryId", "CollectionId", "TitleId", "SortOrder")
            SELECT s."LibraryId", s."CollectionId", i."TitleId", i."SortOrder"
            FROM romd."PublishedLibraryShelves" s
            JOIN romd."CollectionItems" i ON i."CollectionId" = s."CollectionId"
            JOIN romd."MaterializedLibraryTitles" t
              ON t."LibraryId" = s."LibraryId" AND t."TitleId" = i."TitleId" AND t."IsOwned"
            WHERE s."LibraryId" = {libraryId}
            """, ct);
    }
}
