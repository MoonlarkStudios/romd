using Romd.Application.Common.ReferenceCatalog;
using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Contracts.Management.Collections;
using Romd.Domain.Collections;

namespace Romd.Admin.Application.Collections.Commands.RemoveTitle;

public sealed record RemoveTitleFromCollectionCommand(
    int CollectionId,
    int TitleId,
    bool ExpectedAutomatic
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

            // Check ownership under the lock so a retried release can never become a skip.
            var item = collection.Items.SingleOrDefault(i => i.TitleId == command.TitleId);
            if (item is null)
                return CollectionErrors.TitleNotInCollection();
            if (item.FollowsRule != command.ExpectedAutomatic)
                return CollectionErrors.MembershipChanged();

            if (item.FollowsRule || collection.Behavior != CollectionBehavior.Smart ||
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
