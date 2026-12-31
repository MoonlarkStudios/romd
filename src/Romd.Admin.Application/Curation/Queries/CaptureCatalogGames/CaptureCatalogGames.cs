using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Search;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Pagination;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Application.Common.Security;
using Romd.Application.Common.Validation;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Libraries;

namespace Romd.Admin.Application.Curation.Queries.CaptureCatalogGames;

public sealed record CapturedCatalogGames(int[] Ids, CatalogGameCapture Capture, CatalogFilter? Rule);

/// <summary>Resolve inside the caller's read snapshot or locked write transaction.</summary>
public sealed class CatalogCaptureService(IReferenceCatalogService catalog, ISearchRepository search)
{
    public async Task<ErrorOr<CapturedCatalogGames>> CaptureAsync(CatalogSelectionScope scope, Guid actorId, CancellationToken ct)
    {
        if (scope is null)
            return FieldErrors.Validation("Catalog.InvalidQuery", "Supply a catalog scope.", "scope");
        int? systemId = string.IsNullOrWhiteSpace(scope.SystemKey) ? null : await catalog.ResolveSystemIdAsync(scope.SystemKey, ct);
        var parsed = CatalogScopeParser.Parse(scope, systemId);
        if (parsed.IsError)
            return parsed.Errors;

        var filters = parsed.Value;
        var ids = await search.CaptureTitleIdsAsync(scope.Query, filters, ct);
        var key = KeysetCursor.Fingerprint("catalog.capture.v1", actorId, scope, systemId, ids);
        var reason = OneTimeReason(scope.Query, filters);
        var rule = reason is null ? new CatalogFilter(systemId, filters.Genre, filters.LocalFilesOnly) : null;
        return new CapturedCatalogGames(ids, new CatalogGameCapture(ids.Length, key, rule is not null, reason), rule);
    }

    private static string? OneTimeReason(string? query, TitleSearchFilters filters)
    {
        if (!string.IsNullOrWhiteSpace(query))
            return "Clear the title search to keep this selection updated.";
        if (filters.Tracked != TrackedFilter.All)
            return "Choose All titles to keep this selection updated.";
        if (filters.ReleaseReview is not null || filters.ReleaseCompleteness != ReleaseCompletenessFilter.All)
            return "Clear release filters to keep this selection updated.";
        if (filters.EnrichmentStatus is not null || filters.Enrichment is not null || filters.ArtworkStatus is not null)
            return "Clear enrichment and artwork filters to keep this selection updated.";
        if (filters.Genre is { Length: > 200 })
            return "Choose a shorter genre to keep this selection updated.";
        return null;
    }
}

public sealed record CaptureCatalogGamesQuery(CatalogSelectionScope Scope) : IQuery<CatalogGameCapture>;

public sealed class CaptureCatalogGamesQueryHandler(CatalogCaptureService captures, IAuditContext audit,
    IReadSnapshotTransactionFactory snapshots, ILogger<CaptureCatalogGamesQueryHandler> logger)
    : IQueryHandler<CaptureCatalogGamesQuery, CatalogGameCapture>
{
    public async Task<ErrorOr<CatalogGameCapture>> HandleAsync(CaptureCatalogGamesQuery query, CancellationToken ct = default)
    {
        var result = await snapshots.ExecuteReadSnapshotAsync(token => captures.CaptureAsync(query.Scope, audit.ActorId, token), logger, ct);
        if (result.IsError)
            return result.Errors;
        return result.Value.Capture;
    }
}
