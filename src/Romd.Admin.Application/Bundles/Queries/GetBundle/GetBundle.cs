using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Contracts.Management.Bundles;

namespace Romd.Admin.Application.Bundles.Queries.GetBundle;

public sealed record GetBundleQuery(int Id) : IQuery<BundleDetail>;

public sealed class GetBundleQueryHandler(IBundleRepository bundles,
    IReadSnapshotTransactionFactory snapshots, ILogger<GetBundleQueryHandler> logger)
    : IQueryHandler<GetBundleQuery, BundleDetail>
{
    public Task<ErrorOr<BundleDetail>> HandleAsync(GetBundleQuery query, CancellationToken ct = default) =>
        snapshots.ExecuteReadSnapshotAsync(token => bundles.GetAsync(query.Id, token), logger, ct);
}
