using System.ComponentModel.DataAnnotations;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Application.Common.Systems;
using Romd.Admin.Application.Catalog;
using Microsoft.AspNetCore.Mvc;
using Romd.Admin.Application.Catalog.Queries.GetCatalogFilters;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Security;
using Romd.Admin.Application.Search;
using Romd.Admin.Application.Search.ReadModels;
using Romd.Admin.Application.Curation.Queries.CaptureCatalogGames;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Identity;
using Romd.Host.Authorization;
using Models = Romd.Contracts.Management.Models;

namespace Romd.Host.Endpoints;

/// <summary>
///     Endpoint definitions for catalog operations (Title search).
/// </summary>
public static class CatalogEndpoints
{
    /// <summary>
    ///     Maps all catalog-related endpoints to the application.
    /// </summary>
    public static IEndpointRouteBuilder MapCatalogEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/game-selections/catalog/preview", async (CaptureCatalogGamesRequest request,
            IQueryHandler<CaptureCatalogGamesQuery, CatalogGameCapture> handler, CancellationToken ct) =>
            (await handler.HandleAsync(new(request.Scope), ct)).Match(Results.Ok, errors => errors.ToProblem()))
            .WithName("CaptureCatalogGames").WithTags("Game selections")
            .Produces<CatalogGameCapture>().ProducesProblems(400)
            .RequireAuthorization(AuthorizationPolicies.RequireAdmin);

        var group = app.MapGroup("/catalog")
            .WithTags("Catalog");

        group.MapGet("", SearchCatalog)
            .WithName("ListCatalogTitles")
            .WithDescription("Search titles for catalog display with DAT release-completeness filter")
            .Produces<Romd.Contracts.Common.Models.Page<Models.CatalogTitle>>().ProducesProblems(400)
            .RequireAuthorization(AuthorizationPolicies.RequireUser);

        group.MapGet("stats", CountCatalog)
            .WithName("GetCatalogStats")
            .WithDescription("Count matching catalog titles without fetching results or artwork")
            .Produces<Models.CatalogCount>().ProducesProblems(400)
            .RequireAuthorization(AuthorizationPolicies.RequireUser);

        group.MapGet("filters", GetFilters)
            .WithName("GetCatalogFilters")
            .WithDescription("Get aggregated filter facets with counts")
            .Produces<Models.CatalogFilters>()
            .RequireAuthorization(AuthorizationPolicies.RequireUser);

        return app;
    }

    private static Task<IResult> SearchCatalog([FromServices] IReferenceCatalogService referenceCatalog,
        ISearchRepository searchRepository,
        ICurrentUser currentUser,
        string? query = null,
        SystemKeyParameter? systemKey = null,
        string? genre = null,
        [ClosedValues("all", "complete", "partial", "none")] string? releaseCompleteness = null,
        [ClosedValues("all", "missing", "upgrades")] string? releaseReview = null,
        [ClosedValues("None", "Pending", "Completed", "Failed", "NotFound", "LowConfidence")] string? enrichmentStatus = null,
        string[]? enrichment = null,
        [ClosedValues("Poster", "Backdrop", "Logo", "Hero", "NeedsMatch")] string? artworkStatus = null,
        [ClosedValues("all", "tracked", "untracked")] string? tracked = null,
        bool localFilesOnly = false,
        [ClosedValues("name", "rating", "relevance")] string? sortBy = null,
        string? cursor = null,
        [Range(1, MaxLimit)] int limit = 50,
        CancellationToken cancellationToken = default)

        => ReadCatalog(referenceCatalog, searchRepository, currentUser, query, systemKey, genre, releaseCompleteness, releaseReview, enrichmentStatus, enrichment, artworkStatus, tracked, localFilesOnly, sortBy, cursor, limit, cancellationToken, false);

    private static Task<IResult> CountCatalog([FromServices] IReferenceCatalogService referenceCatalog,
        ISearchRepository searchRepository, ICurrentUser currentUser,
        string? query = null, SystemKeyParameter? systemKey = null, string? genre = null,
        [ClosedValues("all", "complete", "partial", "none")] string? releaseCompleteness = null, [ClosedValues("all", "missing", "upgrades")] string? releaseReview = null,
        [ClosedValues("None", "Pending", "Completed", "Failed", "NotFound", "LowConfidence")] string? enrichmentStatus = null, string[]? enrichment = null,
        [ClosedValues("Poster", "Backdrop", "Logo", "Hero", "NeedsMatch")] string? artworkStatus = null, [ClosedValues("all", "tracked", "untracked")] string? tracked = null,
        bool localFilesOnly = false, CancellationToken cancellationToken = default)
        => ReadCatalog(referenceCatalog, searchRepository, currentUser, query, systemKey, genre,
            releaseCompleteness, releaseReview, enrichmentStatus, enrichment, artworkStatus, tracked,
            localFilesOnly, null, null, 50, cancellationToken, true);

    private static async Task<IResult> ReadCatalog([FromServices] IReferenceCatalogService referenceCatalog,
        ISearchRepository searchRepository,
        ICurrentUser currentUser,
        string? query = null,
        SystemKeyParameter? systemKey = null,
        string? genre = null,
        [ClosedValues("all", "complete", "partial", "none")] string? releaseCompleteness = null,
        [ClosedValues("all", "missing", "upgrades")] string? releaseReview = null,
        [ClosedValues("None", "Pending", "Completed", "Failed", "NotFound", "LowConfidence")] string? enrichmentStatus = null,
        string[]? enrichment = null,
        [ClosedValues("Poster", "Backdrop", "Logo", "Hero", "NeedsMatch")] string? artworkStatus = null,
        [ClosedValues("all", "tracked", "untracked")] string? tracked = null,
        bool localFilesOnly = false,
        [ClosedValues("name", "rating", "relevance")] string? sortBy = null,
        string? cursor = null,
        int limit = 50,
        CancellationToken cancellationToken = default,
        bool countOnly = false)
    {
        var scope = new CatalogSelectionScope(query, systemKey?.Key, genre, releaseCompleteness, releaseReview,
            enrichmentStatus, enrichment, artworkStatus, tracked, localFilesOnly);
        var filters = CatalogScopeParser.Parse(scope, systemKey?.SystemId);
        if (filters.IsError)
            return filters.Errors.ToProblem();
        if (ParseSortField(sortBy) is not { } sortField)
            return ProblemResults.ValidationProblem("Catalog.InvalidQuery", "sortBy", "Choose name, rating, or relevance.");

        // Validate relevance sort requires a query
        if (sortField == TitleSortField.Relevance && string.IsNullOrWhiteSpace(query))
        {
            return ProblemResults.ValidationProblem(
                "Catalog.RelevanceSortRequiresQuery",
                "sortBy",
                "Relevance sorting requires a search query.");
        }

        // Resolve library ID for user (Contributors+ bypass filtering)
        int? libraryId = currentUser.HasRole(RomdRoleType.Contributor) ? null : currentUser.LibraryId;

        var result = await searchRepository.SearchTitlesAsync(
            query,
            filters.Value,
            sortField,
            cursor,
            limit,
            libraryId,
            cancellationToken, includeTotal: countOnly, countOnly: countOnly);

        if (result.IsError)
            return result.Errors.ToProblem();
        if (countOnly)
            return Results.Ok(new Models.CatalogCount(result.Value.TotalCount ?? 0));
        return Results.Ok(result.Value.ToContract(await referenceCatalog.GetSystemKeysAsync(cancellationToken)));
    }

    /// <summary>The largest catalog page; the repository serves whatever the endpoint admits.</summary>
    private const int MaxLimit = SearchCursors.MaxLimit;

    private static TitleSortField? ParseSortField(string? value)
    {
        if (value is null)
        {
            return TitleSortField.Name; // documented default when absent
        }

        return value.ToLowerInvariant() switch
        {
            "name" => TitleSortField.Name,
            "rating" => TitleSortField.Rating,
            "relevance" => TitleSortField.Relevance,
            _ => null
        };
    }

    /// <summary>
    ///     Maps PagedList of CatalogTitleData to Page of CatalogTitle contract.
    /// </summary>
    private static Romd.Contracts.Common.Models.Page<Models.CatalogTitle> ToContract(this CatalogSearchPage pagedList, SystemKeys systemKeys)
    {
        return new Romd.Contracts.Common.Models.Page<Models.CatalogTitle>
        {
            Items = pagedList.Items.Select(item => item.ToContract(systemKeys)).ToList(),
            NextCursor = pagedList.NextCursor,
            HasNextPage = pagedList.HasNextPage
        };
    }

    private static async Task<IResult> GetFilters(IQueryHandler<GetCatalogFiltersQuery, Models.CatalogFilters> handler,
        CancellationToken ct)
    {
        var result = await handler.HandleAsync(new GetCatalogFiltersQuery(), ct);

        return result.Match(
            filters => Results.Ok(filters),
            errors => errors.ToProblem());
    }
}
