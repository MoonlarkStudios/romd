using System.Runtime.CompilerServices;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Libraries;
using Romd.Persistence.Entities;
using Romd.Persistence.Queries;
using Library = Romd.Domain.Libraries.Library;
using SelectionMode = Romd.Domain.Libraries.LibraryTitleSelectionMode;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private sealed record TitleFact(int Id, string Name, int Order, bool Published, bool Tracked, bool? Selected,
        bool Eligible, bool Owned, bool Playable, string? Reason, int Coverage, RatingVerdict? Rating = null,
        LibraryExceptionReview? Exception = null);

    private sealed record AudiencePosition(int Order, int Id, string ObservationId);

    private IQueryable<TitleEntity> SavedScope(Library library, LibrarySourcePlan source)
    {
        var config = library.Configuration;
        var published = PublishedTitles(library);
        var titles = context.Titles.AsNoTracking();
        if (config.CanBoundSelection())
        {
            var selected = LibrarySourcePlan.ExplicitTitles(context, config);
            titles = titles.Where(t => selected.Contains(t.Id) || published.Any(p => p.TitleId == t.Id));
        }
        else if (config.TitleSelectionMode == SelectionMode.IncludeOnly && !config.HasOpenSelection())
            titles = titles.Where(t => config.IncludeTitleIds.Contains(t.Id) || published.Any(p => p.TitleId == t.Id));
        else if (config.TitleSelectionMode != SelectionMode.IncludeOnly && config.AllowedPlatformIds.Count > 0)
            titles = titles.Where(t => config.AllowedPlatformIds.Contains(t.PlatformId) ||
                config.TitleSelectionMode == SelectionMode.Builder && config.IncludeTitleIds.Contains(t.Id) ||
                published.Any(p => p.TitleId == t.Id));

        return source.Restrict(context, titles, config, published.Select(p => p.TitleId));
    }

    // Read the entire saved scope plus prior members. A shelf drill also needs members
    // outside that scope, and a direct lookup must work for any catalog title.
    private async IAsyncEnumerable<TitleFact[]> ReadFactsAsync(Library library, LibrarySourcePlan source, int? collectionId,
        string? term, AudiencePosition? after, int? singleTitleId, [EnumeratorCancellation] CancellationToken ct)
    {
        var config = library.Configuration;
        var published = PublishedTitles(library);
        var titles = context.Titles.AsNoTracking();
        var members = context.CollectionItems.Where(i => i.CollectionId == collectionId);
        if (singleTitleId is int titleId)
            titles = titles.Where(t => t.Id == titleId);
        else if (collectionId.HasValue)
            titles = titles.Where(t => members.Any(i => i.TitleId == t.Id));
        else
            titles = SavedScope(library, source);

        if (term is not null)
            titles = titles.Where(t => t.Name.ToLower().Contains(term));

        var ordered = titles.Select(t => new
        {
            Title = t,
            Order = collectionId.HasValue ? members.Where(i => i.TitleId == t.Id).Select(i => i.SortOrder).First() : 0
        });
        int order = after?.Order ?? int.MinValue;
        int lastId = after?.Id ?? 0;
        int size = Math.Min(titleBatchSize, DefaultTitleBatchSize);
        while (true)
        {
            var rows = await ordered.Where(x => x.Order > order || x.Order == order && x.Title.Id > lastId)
                .OrderBy(x => x.Order).ThenBy(x => x.Title.Id).Take(size).AsSingleQuery()
                .Select(x => new
                {
                    x.Title.Id,
                    x.Title.Name,
                    x.Title.PlatformId,
                    x.Title.Genre,
                    x.Title.HasLocalPayload,
                    x.Order,
                    Published = published.Any(p => p.TitleId == x.Title.Id),
                    // Probe the unique index rather than rebuilding a hash of all tracked titles per batch.
                    Tracked = context.TrackedTitles.Where(t => t.TitleId == x.Title.Id)
                        .Select(t => (int?)t.TitleId).FirstOrDefault() != null,
                    Ratings = x.Title.ContentRatings.Select(r => new ContentRating
                    {
                        Board = (RatingBoard)r.Board,
                        Code = r.Code,
                        Designation = (RatingDesignation)r.Designation,
                        MinimumAge = r.MinimumAge,
                        SourceId = r.SourceId
                    }).ToArray()
                }).ToListAsync(ct);
            if (rows.Count == 0)
                yield break;

            var ids = rows.Select(t => t.Id).ToArray();
            var memberships = await LibrarySourcePlan.ReadMembershipsAsync(context, source.CollectionInputs(config), ids, ct);
            var snapshot = await source.ReadPublishedMembersAsync(context, ids, ct);
            var genres = await LibrarySourcePlan.ReadRuleGenresAsync(context, source.UsesCatalogGenre(config), ids, ct);
            var batch = rows.Select(r => new TitleCandidates(r.Id, r.PlatformId, r.Genre, r.Ratings, [], r.Tracked)
            {
                HasLocalPayload = r.HasLocalPayload,
                CatalogGenre = genres.GetValueOrDefault(r.Id),
                CollectionIds = memberships.GetValueOrDefault(r.Id) ?? [],
                PublishedLibraryIds = snapshot.GetValueOrDefault(r.Id) ?? []
            }).ToArray();
            var metadata = batch.Select(t => source.Apply(t, metadataOnly: true)).ToArray();
            // A live parent's ownership can also affect the editorial selection count
            // for a locally blocked title, even when that title will not be playable.
            var gameIds = metadata.Where(t => source.NeedsReleases(t, config,
                    MaterializedLibraryProjectionBuilder.GetTitleBlockReason(t, config), countSelection: true))
                .Select(t => t.TitleId).ToArray();
            var games = gameIds.Length > 0 ? await dataProvider.GetPreviewGamesAsync(gameIds, ct) : null;
            var candidates = batch.Select(t => source.Apply(t with { Candidates = games?.GetValueOrDefault(t.TitleId) ?? [] })).ToArray();
            var projection = MaterializedLibraryProjectionBuilder.Build(library.Id, candidates, config)
                .Titles.ToDictionary(t => t.TitleId);
            var coverage = await CoverageAsync(library.Id, rows.Select(r => r.Id).ToArray(), ct);

            var facts = new TitleFact[rows.Count];
            for (int i = 0; i < rows.Count; i++)
            {
                var row = rows[i];
                var candidate = candidates[i];
                var title = projection.GetValueOrDefault(row.Id);
                var reason = title?.IsOwned == true ? null :
                    MaterializedLibraryProjectionBuilder.GetExclusionReason(candidate, config) ?? "MissingRom";
                facts[i] = new(row.Id, row.Name, row.Order, row.Published, row.Tracked,
                    MaterializedLibraryProjectionBuilder.IsSelected(candidate, config), title is not null,
                    title?.IsOwned == true, title?.IsPlayable == true, reason, coverage.GetValueOrDefault(row.Id),
                    singleTitleId.HasValue ? ContentRatingPolicyEvaluator.Evaluate(config.ContentRatingPolicy, row.Ratings) : null,
                    singleTitleId.HasValue && MaterializedLibraryProjectionBuilder.IsAllowance(row.Id, config)
                        ? LibraryExceptionPublication.Describe(row.Name, candidate, config) : null);
            }
            yield return facts;
            if (rows.Count < size)
                yield break;
            order = rows[^1].Order;
            lastId = rows[^1].Id;
        }
    }

    private Task<Dictionary<int, int>> CoverageAsync(int libraryId, int[] ids, CancellationToken ct) =>
        context.CollectionItems.Where(i => ids.Contains(i.TitleId) &&
            context.LibraryCollections.Any(a => a.LibraryId == libraryId && a.CollectionId == i.CollectionId))
            .GroupBy(i => i.TitleId).Select(g => new { Id = g.Key, Count = g.Count() })
            .ToDictionaryAsync(g => g.Id, g => g.Count, ct);

    public async Task<ErrorOr<LibraryTitleVisibility>> GetTitleVisibilityAsync(int libraryId, int titleId, CancellationToken ct)
    {
        var library = await libraries.GetByIdAsync(libraryId, ct);
        if (library is null)
            return LibraryErrors.NotFound();
        if (!library.HasValidConfiguration)
            return Error.Conflict("Libraries.InvalidBaseline", "Repair the saved library rules before inspecting game visibility.");
        var source = await LibrarySourcePlan.ResolveAsync(context, libraryId, library.Configuration, ct);
        if (source is null)
            return LibraryErrors.SourceUnavailable();
        var systemId = await context.Titles.Where(t => t.Id == titleId).Select(t => (int?)t.PlatformId).SingleOrDefaultAsync(ct);
        if (systemId is null)
            return CatalogErrors.TitleNotFound();
        if ((await catalog.GetPlatformIdsNeedingRebuildAsync(ct)).Contains(systemId.Value))
            return Error.Conflict("Libraries.CatalogUpdating", "This system's catalog is updating. Try inspecting again when it finishes.");

        await foreach (var batch in ReadFactsAsync(library, source, null, null, null, titleId, ct))
        {
            var fact = batch.Single();
            var basis = fact.Rating?.Basis;
            return new LibraryTitleVisibility(IdCoder.Encode(titleId), fact.Name, library.LastMaterializedAt.HasValue,
                fact.Published, library.NeedsRefresh, fact.Eligible, fact.Owned, fact.Reason,
                basis?.Board.ToString(), basis?.Code, basis?.MinimumAge)
            { Exception = fact.Exception };
        }
        return CatalogErrors.TitleNotFound();
    }
}
