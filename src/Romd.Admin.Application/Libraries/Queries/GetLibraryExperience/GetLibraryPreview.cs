using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;

public sealed record GetLibraryPreviewQuery(int LibraryId, int? CollectionId, string? Cursor = null, int Limit = 48,
    LibraryPreviewView View = LibraryPreviewView.Live, string? ObservationId = null, string? Query = null, string? Reason = null)
    : IQuery<Page<LibraryPreviewTitle>>;

public sealed class GetLibraryPreviewQueryHandler(ILibraryDraftEvaluator evaluator,
    IReadSnapshotTransactionFactory snapshots, ILogger<GetLibraryPreviewQueryHandler> logger)
    : IQueryHandler<GetLibraryPreviewQuery, Page<LibraryPreviewTitle>>
{
    public Task<ErrorOr<Page<LibraryPreviewTitle>>> HandleAsync(GetLibraryPreviewQuery query, CancellationToken ct = default) =>
        snapshots.ExecuteReadSnapshotAsync(token => evaluator.GetPreviewPageAsync(query, token), logger, ct);
}
