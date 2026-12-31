using System.Buffers.Binary;
using System.Security.Cryptography;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.Entities;
using Romd.Persistence.Queries;
using Library = Romd.Domain.Libraries.Library;
using SelectionMode = Romd.Domain.Libraries.LibraryTitleSelectionMode;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private sealed record Shelf(int Id, string Name, string? Description, int? CoverMediaId,
        int? PlatformId, int SortOrder, bool IsFeatured);

    private sealed record Audience(Library Library, List<Shelf> Shelves, Dictionary<int, int> Totals,
        int? LiveCount, string LiveId, string DraftId, LibrarySourcePlan Source);

    private async Task<ErrorOr<Audience>> ObserveAsync(int libraryId, Guid? claimedRevision, bool draft, CancellationToken ct)
    {
        var library = await libraries.GetByIdAsync(libraryId, ct);
        if (library is null)
            return LibraryErrors.NotFound();
        if (claimedRevision.HasValue && claimedRevision.Value != library.MaterializationRevision)
            return LibraryErrors.PublicationReviewExpired();
        if (!library.HasValidConfiguration)
            return Error.Conflict("Libraries.InvalidBaseline", "Repair the saved library rules before inspecting this library.");

        var source = new LibrarySourcePlan();
        if (draft)
        {
            if (!await SmartCollectionState.ReadyAsync(context, libraryId, false, ct))
                return Error.Conflict("Libraries.SmartRefreshPending", "Draft is waiting for a Dynamic collection to refresh. Check its Selection before publishing.");
            var config = library.Configuration;
            source = await LibrarySourcePlan.ResolveAsync(context, libraryId, config, ct);
            if (source is null)
                return LibraryErrors.SourceUnavailable();
            if (await libraries.ValidateConfigurationReferencesAsync(config, ct, libraryId) is not null)
                return Error.Conflict("Libraries.InvalidBaseline", "Repair missing or invalid references in the saved library rules.");
            var dirty = await catalog.GetPlatformIdsNeedingRebuildAsync(ct);
            if (dirty.Count > 0)
            {
                bool explicitSelection = !config.HasOpenSelection();
                var systems = explicitSelection
                    ? await libraries.GetSelectedPlatformIdsAsync(config, ct)
                    : config.AllowedPlatformIds;
                if ((!explicitSelection && (systems.Count == 0 || config.TitleSelectionMode == SelectionMode.IncludeOnly)) || systems.Any(dirty.Contains))
                    return Error.Conflict("Libraries.CatalogUpdating", "A system used by this library is updating. Try again when it finishes.");
            }
        }

        var shelves = await context.LibraryCollections.Where(a => a.LibraryId == libraryId)
            .Join(context.Collections, a => a.CollectionId, c => c.Id, (a, c) => new { Placement = a, Collection = c })
            .OrderBy(x => x.Placement.SortOrder).ThenBy(x => x.Collection.Name).ThenBy(x => x.Collection.Id)
            .Select(x => new Shelf(x.Collection.Id, x.Collection.Name, x.Collection.Description, x.Collection.CoverMediaId,
                x.Collection.PlatformId, x.Placement.SortOrder, x.Placement.IsFeatured)).ToListAsync(ct);

        // A placement edit or a shared collection reorder need not change the library revision.
        // Stream fixed-width keys in a deterministic order without keeping the shelf contents.
        var totals = shelves.ToDictionary(s => s.Id, _ => 0);
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        if (shelves.Count != 0)
        {
            var ids = totals.Keys.ToArray();
            var members = context.CollectionItems.Where(i => ids.Contains(i.CollectionId))
                .OrderBy(i => i.CollectionId).ThenBy(i => i.SortOrder).ThenBy(i => i.TitleId)
                .Select(i => new { i.CollectionId, i.SortOrder, i.TitleId });
            byte[] key = new byte[12];
            await foreach (var item in members.AsAsyncEnumerable().WithCancellation(ct))
            {
                BinaryPrimitives.WriteInt32LittleEndian(key, item.CollectionId);
                BinaryPrimitives.WriteInt32LittleEndian(key.AsSpan(4), item.SortOrder);
                BinaryPrimitives.WriteInt32LittleEndian(key.AsSpan(8), item.TitleId);
                hash.AppendData(key);
                totals[item.CollectionId]++;
            }
        }

        // Hard deletion can cascade an unshelved title out of an active generation.
        int? liveCount = library.LastMaterializedAt.HasValue ? await PublishedTitles(library).CountAsync(ct) : null;
        string liveId = "L" + KeysetCursor.Fingerprint("library.live.v1", library.Id,
            library.MaterializationGeneration, library.LastMaterializedAt, liveCount, shelves, hash.GetHashAndReset());
        string draftId = draft
            ? "D" + KeysetCursor.Fingerprint("library.draft.v1", liveId, library.MaterializationRevision,
                source.Inputs, await TrackingSignatureAsync(library, source, totals.Keys.ToArray(), ct))
            : string.Empty;
        return new Audience(library, shelves, totals, liveCount, liveId, draftId, source);
    }

    // Tracking-independent rules do not rotate the publication revision when a title is
    // tracked. Health still changes. Shelved and formerly published games can also change
    // their primary hidden reason even when they are outside the current selection.
    private async Task<byte[]> TrackingSignatureAsync(Library library, LibrarySourcePlan source, int[] shelves, CancellationToken ct)
    {
        var ids = library.Configuration.IncludeUntrackedTitles
            ? SavedScope(library, source).Select(t => t.Id)
            : PublishedTitles(library).Select(t => t.TitleId);
        if (shelves.Length > 0)
            ids = ids.Concat(context.CollectionItems.Where(i => shelves.Contains(i.CollectionId)).Select(i => i.TitleId));
        var tracked = context.TrackedTitles.Where(t => ids.Contains(t.TitleId))
            .OrderBy(t => t.TitleId).Select(t => t.TitleId);
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        byte[] key = new byte[4];
        await foreach (int titleId in tracked.AsAsyncEnumerable().WithCancellation(ct))
        {
            BinaryPrimitives.WriteInt32LittleEndian(key, titleId);
            hash.AppendData(key);
        }
        return hash.GetHashAndReset();
    }

    private IQueryable<MaterializedLibraryTitleEntity> PublishedTitles(Library library) =>
        context.MaterializedLibraryTitles.Where(t => t.LibraryId == library.Id && library.LastMaterializedAt.HasValue && t.IsOwned);

    private static LibraryPreviewCollection DescribeShelf(Shelf shelf, int total, int? live, int? draft) =>
        new(IdCoder.Encode(shelf.Id), shelf.Name, shelf.Description,
            shelf.CoverMediaId is int cover ? $"/media/{IdCoder.Encode(cover)}" : null,
            shelf.SortOrder, shelf.IsFeatured, total, live, draft);
}
