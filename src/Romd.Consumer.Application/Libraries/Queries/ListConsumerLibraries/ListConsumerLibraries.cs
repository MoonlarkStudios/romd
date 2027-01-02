using ErrorOr;
using Romd.Application.Common.Configuration;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Application.Common.Security;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Consumer.Libraries;

namespace Romd.Consumer.Application.Libraries.Queries.ListConsumerLibraries;

public sealed record ListConsumerLibrariesQuery(string? Cursor, int Limit) : IQuery<LibraryDirectory>;

public sealed class ListConsumerLibrariesQueryHandler(
    ICurrentUser user, IServerInstanceIdentity server, IConsumerLibraryDirectoryReader repository)
    : IQueryHandler<ListConsumerLibrariesQuery, LibraryDirectory>
{
    private sealed record Position(int Id, bool Starting);

    public async Task<ErrorOr<LibraryDirectory>> HandleAsync(ListConsumerLibrariesQuery query, CancellationToken ct = default)
    {
        if (!user.IsAuthenticated || user.UserId is not { } userId)
            return ConsumerErrors.CurrentUserRequired();

        string fingerprint = KeysetCursor.Fingerprint("consumer.libraries", userId);
        var cursor = KeysetCursor.Decode<Position>(query.Cursor, fingerprint, row => row.Id > 0);
        if (cursor.IsError)
            return cursor.FirstError;

        var page = await repository.ListLibrariesAsync(userId, cursor.Value?.Id, cursor.Value?.Starting == true, query.Limit + 1, ct);
        bool more = page.Items.Count > query.Limit;
        var items = page.Items.Take(query.Limit).ToArray();
        return new LibraryDirectory(server.InstanceId, page.HasMembership, new Page<LibraryChoice>
        {
            Items = items.Select(item => new LibraryChoice(IdCoder.Encode(item.Id), item.Name, item.IsStarting)).ToArray(),
            HasNextPage = more,
            NextCursor = more ? KeysetCursor.Encode(new Position(items[^1].Id, items[^1].IsStarting), fingerprint) : null
        });
    }
}
