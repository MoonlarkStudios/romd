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
        var rows = await context.LibraryCollections.Where(a => a.CollectionId == collectionId && a.LibraryId > after)
            .Join(context.Libraries, a => a.LibraryId, l => l.Id, (a, l) => new { l.Id, l.Name, a.IsFeatured }).OrderBy(l => l.Id).Take(limit + 1).ToListAsync(ct);
        return new Page<CollectionLibraryPlacement> { Items = rows.Take(limit).Select(l => new CollectionLibraryPlacement(IdCoder.Encode(l.Id), l.Name, l.IsFeatured)).ToArray(), HasNextPage = rows.Count > limit, NextCursor = rows.Count > limit ? KeysetCursor.Encode(new IntegerPosition(rows[limit - 1].Id), fingerprint) : null };
    }

    private static Error InvalidLimit() => FieldErrors.Validation("Libraries.InvalidLimit", "Use a limit between 1 and 100.", "limit");
    private static Error InvalidCursor() => FieldErrors.Validation("Libraries.InvalidCursor", "The cursor is invalid for this query.", "cursor");
}
