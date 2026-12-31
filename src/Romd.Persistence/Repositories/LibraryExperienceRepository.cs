using ErrorOr;
using Romd.Application.Common.Concurrency;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.Queries;
using Romd.Domain.Collections;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryExperienceRepository(RomdDbContext context) : ILibraryExperienceRepository
{
    public async Task<IReadOnlyDictionary<int, int>> GetPublishedGameCountsAsync(
        IReadOnlyList<int> libraryIds, CancellationToken ct)
    {
        if (libraryIds.Count == 0)
        {
            return new Dictionary<int, int>();
        }

        return await context.MaterializedLibraryTitles
            .Where(title => title.IsOwned && libraryIds.Contains(title.LibraryId))
            .GroupBy(title => title.LibraryId)
            .Select(group => new { LibraryId = group.Key, Count = group.Count() })
            .ToDictionaryAsync(group => group.LibraryId, group => group.Count, ct);
    }

    public async Task<IReadOnlyDictionary<int, IReadOnlyList<string>>> GetCollectionIdsByLibraryAsync(CancellationToken ct, IReadOnlyList<int>? libraryIds = null)
    {
        var rows = await context.LibraryCollections.Where(a => libraryIds == null || libraryIds.Contains(a.LibraryId)).OrderBy(a => a.SortOrder).ThenBy(a => a.CollectionId)
            .Select(a => new { a.LibraryId, a.CollectionId }).ToListAsync(ct);
        return rows.GroupBy(a => a.LibraryId).ToDictionary(g => g.Key,
            g => (IReadOnlyList<string>)g.Select(a => IdCoder.Encode(a.CollectionId)).ToList());
    }

    public async Task<IReadOnlyList<CollectionLibraryPlacement>> GetCollectionPlacementsAsync(int collectionId, CancellationToken ct)
    {
        var rows = await context.LibraryCollections.Where(a => a.CollectionId == collectionId)
            .Join(context.Libraries, a => a.LibraryId, l => l.Id, (a, l) => new { l.Id, l.Name, a.IsFeatured })
            .OrderBy(l => l.Name).ToListAsync(ct);
        return rows.Select(l => new CollectionLibraryPlacement(IdCoder.Encode(l.Id), l.Name, l.IsFeatured)).ToList();
    }

    public async Task<IReadOnlyList<LibraryAttachment>> GetAttachmentsAsync(int libraryId, CancellationToken ct)
    {
        var live = context.PublishedShelfItems(libraryId);
        var rows = await context.LibraryCollections.Where(x => x.LibraryId == libraryId)
            .Join(context.Collections, a => a.CollectionId, c => c.Id, (a, c) => new { Attachment = a, Collection = c })
            .OrderBy(x => x.Attachment.SortOrder).ThenBy(x => x.Collection.Id)
            .Select(x => new
            {
                x.Collection.Id,
                x.Collection.Name,
                x.Collection.Behavior,
                x.Collection.Description,
                x.Collection.CoverMediaId,
                x.Attachment.SortOrder,
                x.Attachment.IsFeatured,
                x.Attachment.IsInherited,
                Total = context.CollectionItems.Count(i => i.CollectionId == x.Collection.Id),
                Visible = live.Count(i => i.CollectionId == x.Collection.Id),
                Libraries = context.LibraryCollections.Count(a => a.CollectionId == x.Collection.Id)
            }).ToListAsync(ct);
        return rows.Select(x => new LibraryAttachment(IdCoder.Encode(x.Id), x.Name, x.Description,
            x.CoverMediaId is int cover ? $"/media/{IdCoder.Encode(cover)}" : null,
            x.SortOrder, x.IsFeatured, x.Visible, x.Total, x.Libraries, x.IsInherited, x.Behavior == CollectionBehavior.Smart)).ToList();
    }

    public async Task<ErrorOr<Success>> SetAttachmentsAsync(int libraryId, IReadOnlyList<(int CollectionId, bool IsFeatured)> items,
        RevisionPrecondition setupPrecondition, CancellationToken ct, IReadOnlyList<int>? confirmedSmart = null)
    {
        if (items.Count > 500 || items.Select(x => x.CollectionId).Distinct().Count() != items.Count)
            return Error.Validation("Libraries.InvalidAttachments", "Choose each collection once, up to 500 collections.");
        var ids = items.Select(x => x.CollectionId).ToList();
        var libraries = new LibraryRepository(context);
        await libraries.LockSelectionSourcesAsync(ids, ct);
        await libraries.LockLibraryGraphAsync(null, ct);
        await libraries.LockSelectionAudiencesAsync(libraryId, false, ct);
        var revision = await context.Libraries.Where(l => l.Id == libraryId)
            .Select(l => (Guid?)l.MaterializationRevision).SingleOrDefaultAsync(ct);
        if (revision is null)
            return LibraryErrors.NotFound();
        if (!setupPrecondition.IsSatisfiedBy(revision.Value))
            return Error.Custom(412, "Libraries.PreconditionFailed", "This draft changed. Reload the saved setup before continuing.");
        var uncheckedIds = ids.Except(confirmedSmart ?? []).ToArray();
        if (await context.Collections.AnyAsync(c => uncheckedIds.Contains(c.Id) && c.Behavior == CollectionBehavior.Smart &&
            !context.LibraryCollections.Any(s => s.LibraryId == libraryId && s.CollectionId == c.Id), ct))
            return Error.Validation("Libraries.ConfirmSmartShelf", "Review the automatic shelf updates before attaching a Dynamic collection.");
        if (await context.Collections.CountAsync(c => ids.Contains(c.Id), ct) != ids.Count)
            return Error.Validation("Libraries.CollectionNotFound", "One or more collections no longer exist.");
        return await new LibraryShelfInheritance(context).ReconcileAsync(libraryId, items, ct);
    }
}
