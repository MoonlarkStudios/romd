using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Libraries.Queries.ReviewLibraryPublication;

public sealed record ReviewLibraryPublicationQuery(int LibraryId) : IQuery<LibraryPublicationReview>;

public sealed class ReviewLibraryPublicationQueryHandler(ILibraryDraftEvaluator evaluator, ILibraryRepository libraries,
    IReadSnapshotTransactionFactory snapshots, ILogger<ReviewLibraryPublicationQueryHandler> logger)
    : IQueryHandler<ReviewLibraryPublicationQuery, LibraryPublicationReview>
{
    public async Task<ErrorOr<LibraryPublicationReview>> HandleAsync(ReviewLibraryPublicationQuery query, CancellationToken ct = default)
    {
        var claim = await libraries.ClaimMaterializationRevisionAsync(query.LibraryId, ct);
        if (claim.IsError)
            return claim.Errors;

        return await snapshots.ExecuteReadSnapshotAsync(
            token => evaluator.ReviewPublicationAsync(query.LibraryId, claim.Value, token), logger, ct);
    }
}
