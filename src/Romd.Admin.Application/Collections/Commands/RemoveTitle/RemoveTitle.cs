using Romd.Application.Common.ReferenceCatalog;
using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Cqrs;
using Romd.Contracts.Management.Collections;
using Romd.Domain.Collections;

namespace Romd.Admin.Application.Collections.Commands.RemoveTitle;

public sealed record RemoveTitleFromCollectionCommand(
    int CollectionId,
    int TitleId,
    RevisionPrecondition IfMatch
) : ICommand<CollectionDetail>;

public sealed class RemoveTitleFromCollectionCommandHandler(IReferenceCatalogService referenceCatalog,
    ICollectionRepository collectionRepository,
    IUnitOfWork unitOfWork,
    ILogger<RemoveTitleFromCollectionCommandHandler> logger
) : ICommandHandler<RemoveTitleFromCollectionCommand, CollectionDetail>
{
    public async Task<ErrorOr<CollectionDetail>> HandleAsync(
        RemoveTitleFromCollectionCommand command,
        CancellationToken ct = default)
    {
        var systemKeys = await referenceCatalog.GetSystemKeysAsync(ct);
        return await unitOfWork.ExecuteInTransactionAsync<CollectionDetail>(async token =>
        {
            var collection = await collectionRepository.LockForItemMutationStagedAsync(command.CollectionId, token);
            if (collection is null)
                return CollectionErrors.NotFound();

            // Re-read the observed membership under the lock. A replay must never act
            // on a different handpick, a changed note or a different collection mode.
            var item = await collectionRepository.GetItemDetailAsync(command.CollectionId, command.TitleId, token);
            if (item is null)
                return CollectionErrors.TitleNotInCollection();
            if (!command.IfMatch.IsSatisfiedBy(item.Revision))
                return CollectionErrors.MembershipChanged();

            if (item.IsAutomatic || collection.Behavior != CollectionBehavior.Smart ||
                !await collectionRepository.TryUnpinStagedAsync(command.CollectionId, command.TitleId, token))
            {
                if (!collection.RemoveItem(command.TitleId))
                    return CollectionErrors.TitleNotInCollection();

                await collectionRepository.RemoveItemStagedAsync(command.CollectionId, command.TitleId, token);
                await collectionRepository.ApplyItemOrderStagedAsync(command.CollectionId, collection.Items, token);
            }
            await unitOfWork.FlushAsync(token);

            return await collectionRepository.ReadDetailAsync(command.CollectionId, systemKeys, token);
        }, logger, ct);
    }
}
