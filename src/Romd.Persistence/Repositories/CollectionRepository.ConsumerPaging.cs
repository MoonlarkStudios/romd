using Microsoft.EntityFrameworkCore;
using Romd.Application.Common.Pagination;
using Romd.Application.Common.Systems;
using Romd.Consumer.Application.Browse;
using Romd.Consumer.Application.Browse.ReadModels;
using Romd.Consumer.Application.Collections;
using Romd.Consumer.Application.Libraries;
using Romd.Persistence.MetadataProviders;
using Romd.Persistence.Queries;

namespace Romd.Persistence.Repositories;

public sealed partial class CollectionRepository
{
    public Task<ConsumerLibraryReadResult<PagedList<ConsumerCollectionReadModel>>> GetCollectionsPageAsync(
        ConsumerLibraryScope scope, int? platformId, string? cursor, int limit, CancellationToken ct = default) =>
        _liveConsumerLibrary.ReadAsync<PagedList<ConsumerCollectionReadModel>>(scope, async (libraryId, token) =>
        {
            string fingerprint = KeysetCursor.Fingerprint("consumer.collections", scope.UserId, libraryId, platformId);
            var decoded = KeysetCursor.Decode<ConsumerCollectionPosition>(cursor, fingerprint,
                value => value.Id > 0 && value.Name is not null);
            if (decoded.IsError)
                return new ConsumerLibraryProjectionResult<PagedList<ConsumerCollectionReadModel>>.Rejected(decoded.FirstError);
            var query = context.PublishedShelfSummaries(libraryId).Where(s => s.ItemCount > 0 &&
                (platformId == null || s.Shelf.PlatformId == platformId || s.Shelf.PlatformId == null));
            if (decoded.Value is { } position)
                query = query.Where(s => s.Shelf.SortOrder > position.SortOrder
                    || s.Shelf.SortOrder == position.SortOrder && (s.Shelf.Name.CompareTo(position.Name) > 0
                        || s.Shelf.Name == position.Name && s.Shelf.CollectionId > position.Id));
            var rows = await query.OrderBy(s => s.Shelf.SortOrder).ThenBy(s => s.Shelf.Name).ThenBy(s => s.Shelf.CollectionId)
                .Select(s => new
                {
                    Id = s.Shelf.CollectionId,
                    s.Shelf.Name,
                    s.Shelf.Description,
                    s.Shelf.CoverMediaId,
                    s.Shelf.PlatformId,
                    s.Shelf.SortOrder,
                    s.Shelf.IsFeatured,
                    s.ItemCount
                })
                .Take(limit + 1).ToListAsync(token);
            bool more = rows.Count > limit;
            rows = rows.Take(limit).ToList();
            var systems = await new SystemSummaryReader(context).ReadAsync(rows.Where(x => x.PlatformId.HasValue).Select(x => x.PlatformId!.Value), token);
            var items = rows.Select(x => new ConsumerCollectionReadModel(x.Id, x.Name, x.Description,
                x.CoverMediaId, x.PlatformId, x.PlatformId is { } id ? systems[id] : null, x.ItemCount, x.IsFeatured)
            { SortOrder = x.SortOrder }).ToArray();
            string? next = more ? KeysetCursor.Encode(new ConsumerCollectionPosition(rows[^1].SortOrder, rows[^1].Name, rows[^1].Id), fingerprint) : null;
            return new ConsumerLibraryProjectionResult<PagedList<ConsumerCollectionReadModel>>.Found(new(items, next, more));
        }, ct);

    public Task<ConsumerLibraryReadResult<PagedList<ConsumerCollectionTitleReadModel>>> GetCollectionTitlesPageAsync(
        ConsumerLibraryScope scope, int collectionId, string? cursor, ConsumerReleasePreference releasePreference,
        int limit, CancellationToken ct = default) =>
        _liveConsumerLibrary.ReadAsync<PagedList<ConsumerCollectionTitleReadModel>>(scope, async (libraryId, token) =>
        {
            string fingerprint = KeysetCursor.Fingerprint("consumer.collection-titles", scope.UserId, libraryId, collectionId);
            var decoded = KeysetCursor.Decode<ConsumerCollectionTitleCursor>(cursor, fingerprint, value => value.TitleId > 0);
            if (decoded.IsError)
                return new ConsumerLibraryProjectionResult<PagedList<ConsumerCollectionTitleReadModel>>.Rejected(decoded.FirstError);
            var result = await GetCollectionTitlesForLibraryAsync(libraryId, collectionId, decoded.Value, releasePreference, limit + 1, token);
            if (result is not ConsumerLibraryProjectionResult<IReadOnlyList<ConsumerCollectionTitleReadModel>>.Found found)
                return new ConsumerLibraryProjectionResult<PagedList<ConsumerCollectionTitleReadModel>>.ItemNotFound();
            bool more = found.Value.Count > limit;
            var rows = found.Value.Take(limit).ToArray();
            string? next = more ? KeysetCursor.Encode(new ConsumerCollectionTitleCursor(rows[^1].SortOrder, rows[^1].TitleId), fingerprint) : null;
            return new ConsumerLibraryProjectionResult<PagedList<ConsumerCollectionTitleReadModel>>.Found(new(rows, next, more));
        }, ct);

    private sealed record ConsumerCollectionPosition(int SortOrder, string Name, int Id);
    private async Task<ConsumerLibraryProjectionResult<IReadOnlyList<ConsumerCollectionTitleReadModel>>>
        GetCollectionTitlesForLibraryAsync(
        int libraryId,
        int collectionId,
        ConsumerCollectionTitleCursor? cursor,
        ConsumerReleasePreference releasePreference,
        int limit,
        CancellationToken ct)
    {
        bool collectionExists = await GetConsumerCollectionSummaries(
                libraryId,
                collectionId: collectionId)
            .AnyAsync(ct);
        if (!collectionExists)
        {
            return new ConsumerLibraryProjectionResult<IReadOnlyList<ConsumerCollectionTitleReadModel>>.ItemNotFound();
        }

        var query = context.PublishedShelfItems(libraryId)
            .Where(i => i.CollectionId == collectionId)
            .Join(
                context.PresentedTitles(),
                i => i.TitleId,
                t => t.Id,
                (i, t) => new { Item = i, Title = t })
            .Join(
                context.Platforms.AsNoTracking(),
                x => x.Title.PlatformId,
                p => p.Id,
                (x, p) => new { x.Item, x.Title, Platform = p });

        if (cursor is not null)
        {
            query = query.Where(x =>
                x.Item.SortOrder > cursor.SortOrder
                || (x.Item.SortOrder == cursor.SortOrder && x.Item.TitleId > cursor.TitleId));
        }

        var titleRows = await query
            .OrderBy(x => x.Item.SortOrder)
            .ThenBy(x => x.Item.TitleId)
            .Select(x => new ConsumerCollectionTitleReadModel(
                x.Item.TitleId,
                x.Title.Name,
                x.Title.PlatformId,
                new SystemSummaryData(x.Platform.CanonicalKey ?? x.Platform.ShortName, x.Platform.Name, x.Platform.Name, null),
                x.Title.Media
                    .Where(m => m.Type == "Cover" && m.IsPrimary)
                    .Select(m => (int?)m.Id)
                    .FirstOrDefault(),
                x.Title.Genre,
                x.Title.ReleaseDate,
                x.Title.Rating,
                0,
                null,
                x.Item.SortOrder))
            .Take(limit)
            .ToListAsync(ct);

        var releaseCandidatesByTitleId = await ConsumerReleaseProjection.LoadByTitleIdsAsync(
            context,
            libraryId,
            titleRows.Select(item => item.TitleId).ToList(),
            ct);

        var artwork = await new ArtworkReader(context).ResolveAsync(
            titleRows.Select(item => item.TitleId).ToArray(), ct);

        var systems = await new SystemSummaryReader(context).ReadAsync(titleRows.Select(x => x.PlatformId), ct);

        return new ConsumerLibraryProjectionResult<IReadOnlyList<ConsumerCollectionTitleReadModel>>.Found(
            titleRows
                .Select(item => AddReleaseSummary(item, releaseCandidatesByTitleId, releasePreference) with
                {
                    Artwork = artwork[item.TitleId],
                    System = systems[item.PlatformId]
                })
                .ToList());
    }


    private IQueryable<ConsumerCollectionReadModel> GetConsumerCollectionSummaries(int libraryId, int collectionId) =>
        context.PublishedShelfSummaries(libraryId)
            .Where(s => s.Shelf.CollectionId == collectionId && s.ItemCount > 0)
            .Select(s => new ConsumerCollectionReadModel(
                s.Shelf.CollectionId, s.Shelf.Name, s.Shelf.Description, s.Shelf.CoverMediaId, s.Shelf.PlatformId,
                null, s.ItemCount, s.Shelf.IsFeatured)
            { SortOrder = s.Shelf.SortOrder });

    private ConsumerCollectionTitleReadModel AddReleaseSummary(
        ConsumerCollectionTitleReadModel item,
        IReadOnlyDictionary<int, IReadOnlyList<ConsumerReleaseSelectionCandidate>> releaseCandidatesByTitleId,
        ConsumerReleasePreference releasePreference)
    {
        var releaseCandidates = releaseCandidatesByTitleId.GetValueOrDefault(item.TitleId, []);
        var releases = releaseCandidates
            .Select(candidate => candidate.Release)
            .ToList();
        var defaultRelease = releaseSelector.SelectDefault(releaseCandidates, releasePreference);

        return item with
        {
            ReleaseCount = releases.Count,
            DefaultReleaseId = defaultRelease?.Id
        };
    }
}
