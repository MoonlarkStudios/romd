using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Collections;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Application.Common.Validation;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryExperienceRepository
{
    public async Task<ErrorOr<Page<CollectionLibraryPlacement>>> GetCollectionPlacementsPageAsync(int collectionId, string? cursor, int limit, CancellationToken ct)
    {
        if (!await context.Collections.AnyAsync(c => c.Id == collectionId, ct))
            return CollectionErrors.NotFound();
        if (limit is < 1 or > 100)
            return InvalidLimit();
        string fingerprint = KeysetCursor.Fingerprint("admin.collection.library-placements", collectionId, "libraryId:asc");
        var decoded = KeysetCursor.Decode<IntegerPosition>(cursor, fingerprint, p => p.IsValid);
        if (decoded.IsError)
            return InvalidCursor();
        int after = decoded.Value?.Id ?? 0;
        var draft = context.LibraryCollections.Where(a => a.CollectionId == collectionId);
        var published = context.PublishedLibraryShelves.Where(a => a.CollectionId == collectionId);
        var access = context.EffectiveLibraryCollectionSources.Where(a => a.CollectionId == collectionId);
        var rows = await context.Libraries
            .Where(l => l.Id > after && (draft.Any(a => a.LibraryId == l.Id)
                || published.Any(a => a.LibraryId == l.Id) || access.Any(a => a.LibraryId == l.Id)))
            .OrderBy(l => l.Id).Take(limit + 1)
            .Select(l => new
            {
                l.Id,
                l.Name,
                Direct = l.SelectionSources.Any(a => a.CollectionId == collectionId),
                Draft = draft.Where(a => a.LibraryId == l.Id).Select(a => (bool?)a.IsFeatured).SingleOrDefault(),
                Live = published.Where(a => a.LibraryId == l.Id).Select(a => (bool?)a.IsFeatured).SingleOrDefault(),
                Pending = l.NeedsMaterialization || l.LastMaterializedAt == null || l.UpdatedAt > l.LastMaterializedAt,
                Visible = l.ConfigurationState != "Valid" ? 0 : context.MaterializedLibraryTitles
                    .Count(t => t.LibraryId == l.Id && t.IsOwned &&
                        (published.Any(a => a.LibraryId == l.Id)
                            ? context.PublishedLibraryShelfItems.Any(i => i.LibraryId == l.Id &&
                                i.CollectionId == collectionId && i.TitleId == t.TitleId)
                            : context.CollectionItems.Any(i => i.CollectionId == collectionId && i.TitleId == t.TitleId)))
            }).ToListAsync(ct);

        var libraryIds = rows.Take(limit).Select(l => l.Id).ToArray();
        var paths = await context.LibraryBundles
            .Where(link => libraryIds.Contains(link.LibraryId) && !link.SkippedCollectionIds.Contains(collectionId)
                && link.Bundle.Members.Any(m => m.CollectionId == collectionId))
            .OrderBy(link => link.Bundle.Name).ThenBy(link => link.BundleId)
            .Select(link => new { link.LibraryId, link.Bundle.Name }).ToListAsync(ct);
        var names = paths.ToLookup(x => x.LibraryId, x => x.Name);
        return new Page<CollectionLibraryPlacement>
        {
            Items = rows.Take(limit).Select(l => new CollectionLibraryPlacement(IdCoder.Encode(l.Id), l.Name, l.Draft == true)
            {
                Direct = l.Direct,
                BundleNames = names[l.Id].ToArray(),
                HasShelf = l.Draft.HasValue,
                PublishedShelf = l.Live.HasValue,
                PublishedFeatured = l.Live == true,
                PendingChanges = l.Pending || l.Draft != l.Live,
                LiveVisibleCount = l.Visible
            }).ToArray(),
            HasNextPage = rows.Count > limit,
            NextCursor = rows.Count > limit ? KeysetCursor.Encode(new IntegerPosition(rows[limit - 1].Id), fingerprint) : null
        };
    }

    private static Error InvalidLimit() => FieldErrors.Validation("Libraries.InvalidLimit", "Use a limit between 1 and 100.", "limit");
    private static Error InvalidCursor() => FieldErrors.Validation("Libraries.InvalidCursor", "The cursor is invalid for this query.", "cursor");
}
