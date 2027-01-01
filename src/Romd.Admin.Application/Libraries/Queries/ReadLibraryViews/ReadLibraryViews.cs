using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Security;
using Romd.Contracts.Management.Libraries;
using Romd.Contracts.Common.Models;

namespace Romd.Admin.Application.Libraries.Queries.ReadLibraryViews;

public sealed record ListLibraryViewsQuery(int LibraryId, string? Cursor, int Limit) : IQuery<Page<SavedLibraryView>>;
public sealed record GetLibraryViewQuery(int Id) : IQuery<SavedLibraryView>;

public sealed class ReadLibraryViewsHandler(ILiveCuration store, ICurrentUser actor, IReadSnapshotTransactionFactory snapshots,
    ILogger<ReadLibraryViewsHandler> logger) : IQueryHandler<ListLibraryViewsQuery, Page<SavedLibraryView>>,
    IQueryHandler<GetLibraryViewQuery, SavedLibraryView>
{
    public async Task<ErrorOr<Page<SavedLibraryView>>> HandleAsync(ListLibraryViewsQuery input, CancellationToken ct = default)
    {
        if (actor.UserId is not Guid owner)
            return LiveCurationInput.Unauthorized();
        return await snapshots.ExecuteReadSnapshotAsync(token =>
            store.ViewsAsync(owner, input.LibraryId, input.Cursor, input.Limit, token), logger, ct);
    }

    public async Task<ErrorOr<SavedLibraryView>> HandleAsync(GetLibraryViewQuery input, CancellationToken ct = default)
    {
        if (actor.UserId is not Guid owner)
            return LiveCurationInput.Unauthorized();
        return await snapshots.ExecuteReadSnapshotAsync(token => store.GetViewAsync(owner, input.Id, token), logger, ct);
    }
}
