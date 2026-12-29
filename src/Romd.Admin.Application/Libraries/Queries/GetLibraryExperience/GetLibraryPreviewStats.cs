using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;

public sealed record GetLibraryPreviewStatsQuery(int LibraryId, LibraryPreviewStatsView View = LibraryPreviewStatsView.Draft)
    : IQuery<LibraryPreviewStats>;

public sealed class GetLibraryPreviewStatsQueryHandler(ILibraryDraftEvaluator evaluator, ILibraryRepository libraries,
    IReadSnapshotTransactionFactory snapshots, ILogger<GetLibraryPreviewStatsQueryHandler> logger)
    : IQueryHandler<GetLibraryPreviewStatsQuery, LibraryPreviewStats>
{
    public async Task<ErrorOr<LibraryPreviewStats>> HandleAsync(GetLibraryPreviewStatsQuery query, CancellationToken ct = default)
    {
        Guid? claimedRevision = null;
        if (query.View == LibraryPreviewStatsView.Draft)
        {
            var claim = await libraries.ClaimMaterializationRevisionAsync(query.LibraryId, ct);
            if (claim.IsError)
                return claim.Errors;
            claimedRevision = claim.Value;
        }

        return await snapshots.ExecuteReadSnapshotAsync(
            token => evaluator.GetPreviewStatsAsync(query, claimedRevision, token), logger, ct);
    }
}
