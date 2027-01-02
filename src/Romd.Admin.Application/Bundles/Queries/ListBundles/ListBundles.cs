using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Validation;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Bundles;

namespace Romd.Admin.Application.Bundles.Queries.ListBundles;

public sealed record ListBundlesQuery(string? Query, string? Cursor, int Limit) : IQuery<Page<BundleSummary>>;

public sealed class ListBundlesQueryHandler(IBundleRepository bundles,
    IReadSnapshotTransactionFactory snapshots, ILogger<ListBundlesQueryHandler> logger)
    : IQueryHandler<ListBundlesQuery, Page<BundleSummary>>
{
    public async Task<ErrorOr<Page<BundleSummary>>> HandleAsync(ListBundlesQuery query, CancellationToken ct = default)
    {
        if (query.Query is { Length: > 200 })
            return FieldErrors.Validation("Bundles.InvalidQuery", "Use at most 200 characters.", "query");
        if (query.Limit is < 1 or > 100)
            return FieldErrors.Validation("Bundles.InvalidLimit", "Use a limit between 1 and 100.", "limit");
        return await snapshots.ExecuteReadSnapshotAsync(
            token => bundles.ListAsync(query.Query, query.Cursor, query.Limit, token), logger, ct);
    }
}
