using ErrorOr;
using Romd.Contracts.Common.Models;
using Romd.Application.Common.Systems;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Collections;
using Romd.Domain.Collections;

using ContractCollectionItem = Romd.Contracts.Management.Collections.CollectionItem;

namespace Romd.Admin.Application.Collections;

public static class CollectionMapping
{
    public static CollectionSummary ToSummary(this CollectionSummaryReadModel model, SystemKeys systemKeys) => new()
    {
        Id = IdCoder.Encode(model.Id),
        Name = model.Name,
        Description = model.Description,
        SystemKey = systemKeys.Optional(model.PlatformId),
        CoverUrl = model.CoverMediaId.HasValue ? $"/media/{IdCoder.Encode(model.CoverMediaId.Value)}" : null,
        ItemCount = model.ItemCount,
        Behavior = model.IsSystem ? null : model.Behavior.ToString(),
        RuleCount = model.RuleCount,
        RefreshState = model.RefreshState,
        LastRefreshedAt = model.LastRefreshedAt,
        PendingAddCount = model.PendingAddCount,
        PendingRemoveCount = model.PendingRemoveCount,
        IsSystem = model.IsSystem,
        SortOrder = model.SortOrder,
        CreatedAt = model.CreatedAt
    };

    public static CollectionSummary ToSummary(this Collection entity, int itemCount, SystemKeys systemKeys) => new()
    {
        Id = IdCoder.Encode(entity.Id),
        Name = entity.Name,
        Description = entity.Description,
        SystemKey = systemKeys.Optional(entity.PlatformId),
        CoverUrl = entity.CoverMediaId.HasValue ? $"/media/{IdCoder.Encode(entity.CoverMediaId.Value)}" : null,
        ItemCount = itemCount,
        Behavior = entity.IsSystem ? null : entity.Behavior.ToString(),
        IsSystem = entity.IsSystem,
        SortOrder = entity.SortOrder,
        CreatedAt = entity.CreatedAt
    };

    internal static async Task<ErrorOr<CollectionDetail>> ReadDetailAsync(
        this ICollectionRepository repository, int collectionId, SystemKeys systemKeys, CancellationToken ct)
    {
        var entity = await repository.GetByIdAsync(collectionId, ct);
        if (entity is null)
            return CollectionErrors.NotFound();
        var page = await repository.GetItemPageAsync(collectionId, null, 50, ct);
        if (page.IsError)
            return page.Errors;
        return new CollectionDetail
        {
            Id = IdCoder.Encode(entity.Id),
            Name = entity.Name,
            Description = entity.Description,
            SystemKey = systemKeys.Optional(entity.PlatformId),
            CoverUrl = entity.CoverMediaId.HasValue ? $"/media/{IdCoder.Encode(entity.CoverMediaId.Value)}" : null,
            ItemCount = await repository.CountItemsAsync(collectionId, ct),
            IsSystem = entity.IsSystem,
            Behavior = entity.IsSystem ? null : entity.Behavior.ToString(),
            SortOrder = entity.SortOrder,
            CreatedAt = entity.CreatedAt,
            Items = new Page<ContractCollectionItem>
            {
                Items = page.Value.Items.ToItemDtos(systemKeys),
                HasNextPage = page.Value.HasNextPage,
                NextCursor = page.Value.NextCursor
            }
        };
    }

    public static ContractCollectionItem ToItemDto(this CollectionItemReadModel model, SystemKeys systemKeys) => new()
    {
        TitleId = IdCoder.Encode(model.TitleId),
        TitleName = model.TitleName,
        SystemKey = systemKeys.Required(model.PlatformId),
        CoverUrl = model.CoverMediaId.HasValue ? $"/media/{IdCoder.Encode(model.CoverMediaId.Value)}" : null,
        PosterUrl = model.PosterUrl,
        IsAutomatic = model.IsAutomatic,
        IsDynamic = model.IsDynamic,
        Revision = model.Revision,
        Note = model.Note,
        SortOrder = model.SortOrder,
        AddedAt = model.AddedAt
    };

    public static IReadOnlyList<ContractCollectionItem> ToItemDtos(
        this IReadOnlyList<CollectionItemReadModel> models, SystemKeys systemKeys) =>
        models.Select(m => m.ToItemDto(systemKeys)).ToList();
}
