using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Security;
using Romd.Application.Common.Validation;
using Romd.Contracts.Management.Bundles;

namespace Romd.Admin.Application.Bundles.Queries.PreviewBundle;

public sealed record PreviewBundleQuery(PreviewBundleRequest Request) : IQuery<BundlePreview>;

public sealed class PreviewBundleQueryHandler(IBundlePlanner planner, IAuditContext audit,
    IReadSnapshotTransactionFactory snapshots, ILogger<PreviewBundleQueryHandler> logger)
    : IQueryHandler<PreviewBundleQuery, BundlePreview>
{
    public async Task<ErrorOr<BundlePreview>> HandleAsync(PreviewBundleQuery query, CancellationToken ct = default)
    {
        var request = query.Request;
        int? id = null;
        if (request.BundleId is { } key)
        {
            if (!IdCoder.TryDecode(key, out int decoded))
                return FieldErrors.Validation("Bundles.InvalidId", "Choose an existing bundle.", "bundleId");
            id = decoded;
        }
        var change = BundleChange.Read(id, request.Name, request.CollectionIds);
        if (change.IsError)
            return change.Errors;

        var result = await snapshots.ExecuteReadSnapshotAsync(
            token => planner.PlanBundleAsync(change.Value, audit.ActorId, token), logger, ct);
        return result.IsError ? result.Errors : result.Value.Preview;
    }
}
