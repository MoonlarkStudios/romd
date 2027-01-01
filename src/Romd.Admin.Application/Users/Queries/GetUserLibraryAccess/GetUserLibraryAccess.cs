using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Contracts.Management.Users;

namespace Romd.Admin.Application.Users.Queries.GetUserLibraryAccess;

public sealed record GetUserLibraryAccessQuery(Guid UserId) : IQuery<UserLibraryAccess>;

public sealed class GetUserLibraryAccessQueryHandler(IUserLibraryAccessStore store, IReadSnapshotTransactionFactory snapshots,
    ILogger<GetUserLibraryAccessQueryHandler> logger) : IQueryHandler<GetUserLibraryAccessQuery, UserLibraryAccess>
{
    public Task<ErrorOr<UserLibraryAccess>> HandleAsync(GetUserLibraryAccessQuery query, CancellationToken ct = default) =>
        snapshots.ExecuteReadSnapshotAsync<ErrorOr<UserLibraryAccess>>(async token =>
        {
            var result = await store.ReadAsync(query.UserId, false, token);
            return result.IsError ? result.Errors : result.Value.ToResponse();
        }, logger, ct);
}
