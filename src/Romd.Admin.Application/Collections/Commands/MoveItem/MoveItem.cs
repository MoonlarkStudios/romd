using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;

namespace Romd.Admin.Application.Collections.Commands.MoveItem;

public sealed record MoveCollectionItemCommand(int CollectionId, int TitleId, int Position) : ICommand<Updated>;

public sealed class MoveCollectionItemCommandHandler(
    ICollectionRepository collections,
    IUnitOfWork unitOfWork,
    ILogger<MoveCollectionItemCommandHandler> logger
) : ICommandHandler<MoveCollectionItemCommand, Updated>
{
    public Task<ErrorOr<Updated>> HandleAsync(MoveCollectionItemCommand command, CancellationToken ct = default) =>
        unitOfWork.ExecuteInTransactionAsync<Updated>(async token =>
        {
            if (!await collections.LockForAppendStagedAsync(command.CollectionId, token))
                return CollectionErrors.NotFound();
            if (await collections.GetMemberForUpdateAsync(command.CollectionId, command.TitleId, token) is null)
                return CollectionErrors.TitleNotInCollection();
            if (command.Position < 1 || command.Position > await collections.CountItemsAsync(command.CollectionId, token))
                return CollectionErrors.InvalidPosition();

            await collections.MoveItemStagedAsync(command.CollectionId, command.TitleId, command.Position, token);
            return Result.Updated;
        }, logger, ct);
}
