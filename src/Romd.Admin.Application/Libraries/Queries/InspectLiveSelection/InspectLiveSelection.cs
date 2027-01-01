using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Security;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Libraries.Queries.InspectLiveSelection;

public sealed record InspectLiveSelectionQuery(LiveSelectionRead Read) : IQuery<LiveSelectionPage>;

public sealed class InspectLiveSelectionHandler(ILiveCuration store, ICurrentUser actor,
    IReadSnapshotTransactionFactory snapshots, ILogger<InspectLiveSelectionHandler> logger)
    : IQueryHandler<InspectLiveSelectionQuery, LiveSelectionPage>
{
    public async Task<ErrorOr<LiveSelectionPage>> HandleAsync(InspectLiveSelectionQuery input, CancellationToken ct = default)
    {
        if (actor.UserId is not Guid owner)
            return LiveCurationInput.Unauthorized();
        return await snapshots.ExecuteReadSnapshotAsync(token => store.InspectAsync(owner, input.Read, token), logger, ct);
    }
}
