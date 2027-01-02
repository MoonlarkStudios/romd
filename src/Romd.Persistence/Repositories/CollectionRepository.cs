using ErrorOr;
using System.Text.Json;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Romd.Application.Common.Pagination;
using Romd.Application.Common.Validation;
using Romd.Application.Common.Systems;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Collections;
using Romd.Consumer.Application.Browse;
using Romd.Consumer.Application.Browse.ReadModels;
using Romd.Consumer.Application.Collections;
using Romd.Consumer.Application.Libraries;
using Romd.Domain.Collections;
using Romd.Persistence.Entities;
using Romd.Persistence.Queries;

namespace Romd.Persistence.Repositories;

public sealed partial class CollectionRepository(
    RomdDbContext context,
    IConsumerReleaseSelector releaseSelector) : ICollectionRepository, IConsumerCollectionReadRepository
{
    private readonly LiveConsumerLibraryQuery _liveConsumerLibrary = new(context);

    public async Task<ErrorOr<PagedList<CollectionSummaryReadModel>>> GetPageAsync(int? platformId, string? query, string? cursor, int limit, CancellationToken ct)
    {
        if (limit is < 1 or > 100)
            return FieldErrors.Validation("Collections.InvalidLimit", "Use a limit between 1 and 100.", "limit");
        string? term = query?.Trim().ToLowerInvariant();
        string fingerprint = KeysetCursor.Fingerprint("admin.collections", platformId, term, "sortOrder,name,id:asc");
        var decoded = KeysetCursor.Decode<CollectionPosition>(cursor, fingerprint, p => p.Id > 0 && p.Name is not null);
        if (decoded.IsError)
            return FieldErrors.Validation("Collections.InvalidCursor", "The cursor is invalid for this query.", "cursor");
        var rows = context.Collections.AsNoTracking();
        if (platformId.HasValue)
            rows = rows.Where(c => c.PlatformId == platformId || c.PlatformId == null);
        if (!string.IsNullOrEmpty(term))
            rows = rows.Where(c => c.Name.ToLower().Contains(term));
        if (decoded.Value is { } position)
            rows = rows.Where(c => c.SortOrder > position.Order || c.SortOrder == position.Order && (string.Compare(c.Name, position.Name) > 0 || c.Name == position.Name && c.Id > position.Id));
        var page = await rows.OrderBy(c => c.SortOrder).ThenBy(c => c.Name).ThenBy(c => c.Id)
            .Select(c => new
            {
                Summary = new CollectionSummaryReadModel(c.Id, c.Name, c.Description, c.CoverMediaId, c.PlatformId,
                    c.IsSystem, c.SortOrder, c.CreatedAt, c.Items.Count)
                { Behavior = c.Behavior },
                c.CatalogRulesJson
            }).Take(limit + 1).ToListAsync(ct);
        var summaries = page.Take(limit).Select(row => row.Summary).ToArray();
        var groups = page.Take(limit).Where(row => !row.Summary.IsSystem && row.CatalogRulesJson is not null)
            .ToDictionary(row => row.Summary.Id, row => CollectionEntity.ReadRules(row.CatalogRulesJson));
        // Only aggregate the rule-bearing rows of this page. Keep membership,
        // notes and audience details out of the directory.
        foreach (var batch in groups.Where(g => g.Value.Filters.Count > 0).Chunk(8))
        {
            var counts = await batch.Select(group =>
            {
                var id = group.Key;
                var skipped = group.Value.Skipped.ToArray();
                var matches = group.Value.Filters.Select(f => context.MatchingTitles(f).Select(t => t.Id))
                    .Aggregate((left, right) => left.Union(right)).Where(key => !skipped.Contains(key));
                return context.Collections.Where(c => c.Id == id).Select(c => new
                {
                    c.Id,
                    Arriving = matches.Count(key => !c.Items.Any(i => i.TitleId == key)),
                    Leaving = c.Items.Count(i => i.FollowsRule && !matches.Contains(i.TitleId))
                });
            }).Aggregate((left, right) => left.Concat(right)).ToDictionaryAsync(row => row.Id, ct);
            for (int i = 0; i < summaries.Length; i++)
                if (counts.TryGetValue(summaries[i].Id, out var row))
                    summaries[i] = summaries[i] with
                    {
                        RuleCount = groups[row.Id].Filters.Count,
                        PendingAddCount = row.Arriving,
                        PendingRemoveCount = row.Leaving
                    };
        }
        var smart = summaries.Where(c => c.Behavior == CollectionBehavior.Smart).Select(c => c.Id).ToArray();
        if (smart.Length > 0)
        {
            var states = await SmartCollectionState.Read(context).Where(s => smart.Contains(s.Id)).ToDictionaryAsync(s => s.Id, ct);
            for (int i = 0; i < summaries.Length; i++)
                if (states.TryGetValue(summaries[i].Id, out var state))
                    summaries[i] = summaries[i] with { RefreshState = state.Label, LastRefreshedAt = state.LastChecked };
        }
        return new PagedList<CollectionSummaryReadModel>(summaries, page.Count > limit ? KeysetCursor.Encode(
            new CollectionPosition(summaries[^1].SortOrder, summaries[^1].Name, summaries[^1].Id), fingerprint) : null, page.Count > limit);
    }

    public async Task<ErrorOr<PagedList<CollectionItemReadModel>>> GetItemPageAsync(int collectionId, string? cursor, int limit, CancellationToken ct, string? search = null, bool? automatic = null)
    {
        if (!await context.Collections.AnyAsync(c => c.Id == collectionId, ct))
            return CollectionErrors.NotFound();
        if (limit is < 1 or > 100)
            return FieldErrors.Validation("Collections.InvalidLimit", "Use a limit between 1 and 100.", "limit");
        var term = string.IsNullOrWhiteSpace(search) ? null : search.Trim().ToLowerInvariant();
        string fingerprint = KeysetCursor.Fingerprint("admin.collection.items", collectionId, term, automatic, "sortOrder,titleId:asc");
        var decoded = KeysetCursor.Decode<CollectionItemPosition>(cursor, fingerprint, p => p.TitleId > 0);
        if (decoded.IsError)
            return FieldErrors.Validation("Collections.InvalidCursor", "The cursor is invalid for this collection.", "cursor");
        var query = context.CollectionItems.AsNoTracking().Where(i => i.CollectionId == collectionId);
        if (term is not null)
            query = query.Where(i => context.Titles.Any(t => t.Id == i.TitleId && t.Name.ToLower().Contains(term)));
        if (automatic is { } followsRule)
            query = query.Where(i => i.FollowsRule == followsRule);
        if (decoded.Value is { } position)
            query = query.Where(i => i.SortOrder > position.SortOrder || i.SortOrder == position.SortOrder && i.TitleId > position.TitleId);
        var page = await ItemDetails(query, take: limit + 1).ToListAsync(ct);
        var items = await WithPostersAsync(page.Take(limit).ToArray(), ct);
        return new PagedList<CollectionItemReadModel>(items, page.Count > limit ? KeysetCursor.Encode(new CollectionItemPosition(page[limit - 1].SortOrder, page[limit - 1].TitleId), fingerprint) : null, page.Count > limit);
    }

    public async Task<CollectionItemReadModel?> GetItemDetailAsync(int collectionId, int titleId, CancellationToken ct)
    {
        var item = await ItemDetails(context.CollectionItems.AsNoTracking()
            .Where(i => i.CollectionId == collectionId && i.TitleId == titleId)).SingleOrDefaultAsync(ct);
        return item is null ? null : (await WithPostersAsync([item], ct)).Single();
    }

    public Task<int> CountItemsAsync(int collectionId, CancellationToken ct) => context.CollectionItems.CountAsync(i => i.CollectionId == collectionId, ct);

    private IQueryable<CollectionItemReadModel> ItemDetails(IQueryable<CollectionItemEntity> query, int? take = null)
    {
        var rows = query
            .Join(context.Titles, item => item.TitleId, title => title.Id, (item, title) => new { Item = item, Title = title })
            .Join(context.Collections, row => row.Item.CollectionId, c => c.Id,
                (row, c) => new { row.Item, row.Title, c.Behavior, RulesRevision = c.CatalogRulesJson == null ? (Guid?)null : c.MembershipRevision })
            .OrderBy(row => row.Item.SortOrder).ThenBy(row => row.Item.TitleId);
        return (take is { } count ? rows.Take(count) : rows)
            .Select(row => new CollectionItemReadModel(row.Item.TitleId, row.Title.Name, row.Title.PlatformId,
                row.Title.Media.Where(media => media.Type == "Cover" && media.IsPrimary).Select(media => (int?)media.Id).FirstOrDefault(),
                row.Item.Note, row.Item.SortOrder, row.Item.AddedAt)
            {
                IsAutomatic = row.Item.FollowsRule,
                IsDynamic = row.Behavior == CollectionBehavior.Smart,
                // A replacement has a new item id. Direct unpins and notes do not rotate
                // MembershipRevision. Only rule-driven decisions depend on the parent revision.
                Revision = KeysetCursor.Fingerprint("collection-item", row.Item.CollectionId, row.Item.Id, row.Item.TitleId,
                    row.Item.FollowsRule, row.Item.Note, row.Item.SortOrder, row.Behavior, row.RulesRevision)
            });
    }

    private async Task<CollectionItemReadModel[]> WithPostersAsync(
        IReadOnlyCollection<CollectionItemReadModel> items, CancellationToken ct)
    {
        var posters = await new ArtworkReader(context).ResolvePosterUrlsAsync(items.Select(item => item.TitleId).ToArray(), ct);
        return items.Select(item => item with
        {
            PosterUrl = posters.GetValueOrDefault(item.TitleId)
        }).ToArray();
    }

    private sealed record CollectionPosition(int Order, string Name, int Id);

    public async Task<Collection?> GetByIdAsync(int id, CancellationToken ct = default)
    {
        var entity = await context.Collections
            .AsNoTracking()
            .FirstOrDefaultAsync(c => c.Id == id, ct);

        return entity?.ToDomain();
    }

    public async Task<Collection?> GetWithItemsAsync(int id, CancellationToken ct = default)
    {
        var entity = await context.Collections
            .AsNoTracking()
            .Include(c => c.Items.OrderBy(i => i.SortOrder))
            .FirstOrDefaultAsync(c => c.Id == id, ct);

        return entity?.ToDomainWithItems();
    }

    public async Task<IReadOnlyList<CollectionSummaryReadModel>> GetAllAsync(
        int? platformId = null,
        CancellationToken ct = default)
    {
        var query = context.Collections.AsNoTracking();

        if (platformId.HasValue)
            query = query.Where(c => c.PlatformId == platformId.Value || c.PlatformId == null);

        return await query
            .OrderBy(c => c.SortOrder)
            .ThenBy(c => c.Name)
            .Select(c => new CollectionSummaryReadModel(
                c.Id,
                c.Name,
                c.Description,
                c.CoverMediaId,
                c.PlatformId,
                c.IsSystem,
                c.SortOrder,
                c.CreatedAt,
                c.Items.Count)
            { Behavior = c.Behavior })
            .ToListAsync(ct);
    }

    public async Task<IReadOnlyList<CollectionItemReadModel>> GetItemDetailsAsync(
        int collectionId,
        CancellationToken ct = default)
    {
        var items = await ItemDetails(context.CollectionItems.AsNoTracking().Where(i => i.CollectionId == collectionId))
            .ToListAsync(ct);
        return await WithPostersAsync(items, ct);
    }

    public Task<ConsumerLibraryReadResult<ConsumerCollectionReadModel>> GetCollectionByIdAsync(
        ConsumerLibraryScope scope,
        int collectionId,
        CancellationToken ct = default) =>
        _liveConsumerLibrary.ReadAsync<ConsumerCollectionReadModel>(
            scope,
            (libraryId, token) => GetCollectionByIdForLibraryAsync(libraryId, collectionId, token),
            ct);

    private async Task<ConsumerLibraryProjectionResult<ConsumerCollectionReadModel>> GetCollectionByIdForLibraryAsync(
        int libraryId,
        int collectionId,
        CancellationToken ct)
    {
        var collection = await GetConsumerCollectionSummaries(libraryId, collectionId: collectionId)
            .FirstOrDefaultAsync(ct);
        if (collection?.PlatformId is { } id)
        {
            var systems = await new SystemSummaryReader(context).ReadAsync([id], ct);
            collection = collection with { System = systems[id] };
        }
        return collection is null
            ? new ConsumerLibraryProjectionResult<ConsumerCollectionReadModel>.ItemNotFound()
            : new ConsumerLibraryProjectionResult<ConsumerCollectionReadModel>.Found(collection);
    }

    public Task<IStagedCollectionCreation> AddStagedAsync(Collection collection, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        if (collection.Id != 0)
            throw new ArgumentException("Collection creation requires a new collection without an identity.", nameof(collection));
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Collection creation requires the caller's transaction.");

        var entity = CollectionEntity.FromDomain(collection);
        context.Collections.Add(entity);
        return Task.FromResult<IStagedCollectionCreation>(new StagedCollectionCreation(entity));
    }

    private sealed class StagedCollectionCreation(CollectionEntity entity) : IStagedCollectionCreation
    {
        public Collection ReadAfterFlush() => entity.Id > 0
            ? entity.ToDomainWithItems()
            : throw new InvalidOperationException("Flush staged collection creation before reading its identity.");
    }

    public async Task<CollectionSummaryReadModel?> UpdateDetailsStagedAsync(
        Collection collection,
        CancellationToken ct = default)
    {
        var row = await context.Collections
            .AsTracking()
            .Where(c => c.Id == collection.Id && !c.IsSystem)
            .Select(c => new { Entity = c, ItemCount = c.Items.Count })
            .SingleOrDefaultAsync(ct);
        if (row is null)
            return null;

        row.Entity.Name = collection.Name;
        row.Entity.Description = collection.Description;
        row.Entity.CoverMediaId = collection.CoverMediaId;
        row.Entity.PlatformId = collection.PlatformId;

        return new CollectionSummaryReadModel(
            row.Entity.Id, row.Entity.Name, row.Entity.Description,
            row.Entity.CoverMediaId, row.Entity.PlatformId, row.Entity.IsSystem,
            row.Entity.SortOrder, row.Entity.CreatedAt, row.ItemCount)
        { Behavior = row.Entity.Behavior };
    }

    public async Task<Collection?> LockForItemMutationStagedAsync(
        int collectionId,
        CancellationToken ct = default)
    {
        if (!await LockForAppendStagedAsync(collectionId, ct))
            return null;

        var entity = await context.Collections
            .AsNoTracking()
            .Include(c => c.Items.OrderBy(i => i.SortOrder))
            .SingleAsync(c => c.Id == collectionId, ct);
        return entity.ToDomainWithItems();
    }

    public async Task<bool> LockForAppendStagedAsync(int collectionId, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Collection item mutations must lock the collection in the caller's transaction.");

        var locked = await context.Database
            .SqlQuery<int>($"""SELECT "Id" AS "Value" FROM romd."Collections" WHERE "Id" = {collectionId} AND NOT "IsSystem" FOR UPDATE""")
            .ToListAsync(ct);
        return locked.Count > 0;
    }

    public Task<bool> CanActivateSmartAsync(string observation, CancellationToken ct) =>
        SmartCollectionState.CanActivateAsync(context, observation, ct);

    // Called under the same row lock as single-item edits. Only rule-owned
    // items may leave during reconciliation. Releasing a manual pick requires
    // an explicit reviewed choice. Private notes do not change membership.
    public async Task<Guid> AppendStagedAsync(int collectionId, SelectionWrite write, Guid actorId, DateTimeOffset now, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Changing a selection requires an active transaction.");
        var items = context.CollectionItems.Where(i => i.CollectionId == collectionId);
        if (write.Pin.Length > 0)
            await items.Where(i => write.Pin.Contains(i.TitleId)).ExecuteUpdateAsync(
                setters => setters.SetProperty(i => i.FollowsRule, false), ct);
        if (write.Release.Length > 0)
        {
            int released = await items.Where(i => !i.FollowsRule && write.Release.Contains(i.TitleId))
                .ExecuteUpdateAsync(setters => setters.SetProperty(i => i.FollowsRule, true), ct);
            if (released != write.Release.Length)
                throw new InvalidOperationException("Reviewed handpicks changed under the item lock.");
        }
        if (write.Remove.Length > 0)
        {
            int removed = await items.Where(i => i.FollowsRule && write.Remove.Contains(i.TitleId))
                .ExecuteDeleteAsync(ct);
            if (removed != write.Remove.Length)
                throw new InvalidOperationException("Reviewed collection membership changed under the item lock.");
            await CompactOrderAsync(collectionId, ct);
        }
        if (write.Add.Length > 0)
            await InsertMembersAsync(collectionId, write.Add, write.Add.Select(write.Automatic.ToHashSet().Contains).ToArray(), actorId, now, ct);

        // Rule-only edits also invalidate another curator's outstanding review.
        var revision = Guid.NewGuid();
        string? json = write.Rules.Filters.Count == 0 && write.Rules.Skipped.Count == 0
            ? null : JsonSerializer.Serialize(write.Rules);
        var behavior = write.Behavior == "Smart" ? CollectionBehavior.Smart : CollectionBehavior.Curated;
        await context.Collections.Where(c => c.Id == collectionId).ExecuteUpdateAsync(setters => setters
            .SetProperty(c => c.CatalogRulesJson, json).SetProperty(c => c.MembershipRevision, revision)
            .SetProperty(c => c.Behavior, behavior), ct);
        if (behavior == CollectionBehavior.Curated)
            await SmartCollectionState.ClearAsync(context, collectionId, ct);
        else if (write.SmartObservation is { } version)
            await SmartCollectionState.CompleteAsync(context, collectionId, version, now, ct);
        return revision;
    }

    private Task InsertMembersAsync(int collectionId, int[] ids, bool[] flags, Guid actorId, DateTimeOffset now, CancellationToken ct)
    {
        long timestamp = now.ToUnixTimeMilliseconds();
        return context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."CollectionItems" ("CollectionId", "TitleId", "SortOrder", "AddedAt", "CreatedAt", "CreatedByUserId", "FollowsRule")
            SELECT {collectionId}, item.title, last_item.position + item.ordinality::integer, {timestamp}, {timestamp}, {actorId},
                   item.automatic
            FROM unnest({ids}, {flags}) WITH ORDINALITY AS item(title, automatic, ordinality)
            CROSS JOIN (SELECT COALESCE(MAX("SortOrder"), -1) AS position FROM romd."CollectionItems"
                        WHERE "CollectionId" = {collectionId}) AS last_item
            ORDER BY item.ordinality
            """, ct);
    }

    private Task CompactOrderAsync(int collectionId, CancellationToken ct) =>
        context.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE romd."CollectionItems" i SET "SortOrder" = ranked.position
            FROM (SELECT "Id", (row_number() OVER (ORDER BY "SortOrder", "Id") - 1)::integer AS position
                  FROM romd."CollectionItems" WHERE "CollectionId" = {collectionId}) ranked
            WHERE i."Id" = ranked."Id" AND i."SortOrder" <> ranked.position
            """, ct);

    private async Task SetRuleExceptionAsync(int collectionId, int titleId, bool skip, CancellationToken ct)
    {
        var row = await context.Collections.AsTracking()
            .SingleOrDefaultAsync(c => c.Id == collectionId && c.CatalogRulesJson != null, ct);
        if (row is null)
            return;
        var rules = CollectionEntity.ReadRules(row.CatalogRulesJson);
        var skipped = skip ? rules.Skipped.Add(titleId) : rules.Skipped.Remove(titleId);
        if (skipped != rules.Skipped)
            row.CatalogRulesJson = JsonSerializer.Serialize(rules with { Skipped = skipped });
    }

    public async Task AddItemStagedAsync(CollectionItem item, CancellationToken ct = default)
    {
        await SetRuleExceptionAsync(item.CollectionId, item.TitleId, false, ct);
        await context.CollectionItems.AddAsync(CollectionItemEntity.FromDomain(item), ct);
    }

    public async Task<bool> TryUnpinStagedAsync(int collectionId, int titleId, CancellationToken ct)
    {
        var item = await FindItemForUpdateAsync(collectionId, titleId, ct);
        if (item is null || item.FollowsRule)
            return false;

        var rules = CollectionEntity.ReadRules(await context.Collections.Where(c => c.Id == collectionId)
            .Select(c => c.CatalogRulesJson).SingleAsync(ct));
        if (rules.Skipped.Contains(titleId) || rules.Filters.Count == 0)
            return false;

        var matches = rules.Filters.Select(f => context.MatchingTitles(f).Select(t => t.Id))
            .Aggregate((left, right) => left.Union(right));
        if (!await matches.AnyAsync(id => id == titleId, ct))
            return false;

        item.FollowsRule = true;
        return true;
    }

    public async Task RemoveItemStagedAsync(int collectionId, int titleId, CancellationToken ct = default)
    {
        var entity = await FindItemForUpdateAsync(collectionId, titleId, ct);
        if (entity is null)
            return;
        if (entity.FollowsRule)
            await SetRuleExceptionAsync(collectionId, titleId, true, ct);
        context.CollectionItems.Remove(entity);
    }

    public async Task UpdateItemNoteStagedAsync(CollectionItem item, CancellationToken ct = default)
    {
        var entity = await FindItemForUpdateAsync(item.CollectionId, item.TitleId, ct);
        if (entity is not null)
            entity.Note = item.Note;
    }

    public async Task<CollectionItem?> GetMemberForUpdateAsync(int collectionId, int titleId, CancellationToken ct) =>
        (await FindItemForUpdateAsync(collectionId, titleId, ct))?.ToDomain();

    public Task MoveItemStagedAsync(int collectionId, int titleId, int position, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Moving a collection item requires a transaction.");

        // Rank the remaining items exactly as the paged view does. This also
        // closes gaps left by merged titles without loading any members into memory.
        return context.Database.ExecuteSqlInterpolatedAsync($"""
            WITH remaining AS (
                SELECT "TitleId", row_number() OVER (ORDER BY "SortOrder", "TitleId")::integer AS ordinal
                FROM romd."CollectionItems" WHERE "CollectionId" = {collectionId} AND "TitleId" <> {titleId}
            ), ordered AS (
                SELECT "TitleId", CASE WHEN ordinal < {position} THEN ordinal - 1 ELSE ordinal END AS destination
                FROM remaining
                UNION ALL SELECT {titleId}, {position - 1}
            )
            UPDATE romd."CollectionItems" i SET "SortOrder" = ordered.destination
            FROM ordered WHERE i."CollectionId" = {collectionId} AND i."TitleId" = ordered."TitleId"
                AND i."SortOrder" <> ordered.destination
            """, ct);
    }

    public async Task ApplyItemOrderStagedAsync(
        int collectionId,
        IReadOnlyCollection<CollectionItem> items,
        CancellationToken ct = default)
    {
        var sortOrders = items.ToDictionary(i => i.TitleId, i => i.SortOrder);
        var titleIds = sortOrders.Keys.ToList();
        var entities = await context.CollectionItems
            .AsTracking()
            .Where(i => i.CollectionId == collectionId && titleIds.Contains(i.TitleId))
            .ToListAsync(ct);
        foreach (var entity in entities)
        {
            entity.SortOrder = sortOrders[entity.TitleId];
        }
    }

    private Task<CollectionItemEntity?> FindItemForUpdateAsync(int collectionId, int titleId, CancellationToken ct) =>
        context.CollectionItems
            .AsTracking()
            .SingleOrDefaultAsync(i => i.CollectionId == collectionId && i.TitleId == titleId, ct);

    public async Task<ErrorOr<Deleted>> DeleteAsync(int id, CancellationToken ct = default)
    {
        try
        {
            // Reject normal conflicts without attempting cascading deletes. The restrictive
            // FK also protects against a new source committed after this statement's snapshot.
            // Unlinked bundles still own their references to a member.
            var references = context.LibraryCollectionSources.Select(link => link.CollectionId)
                .Concat(context.BundleCollections.Select(link => link.CollectionId));
            int deleted = await context.Collections.Where(c => c.Id == id && !c.IsSystem && !references.Contains(c.Id)).ExecuteDeleteAsync(ct);
            if (deleted == 0 && await references.ContainsAsync(id, ct))
                return CollectionErrors.UsedForSelection();
            return deleted == 0 ? CollectionErrors.NotFound() : Result.Deleted;
        }
        catch (Npgsql.PostgresException ex) when (ex.SqlState == Npgsql.PostgresErrorCodes.ForeignKeyViolation &&
            ex.ConstraintName is "FK_LibraryCollectionSources_Collection" or "FK_BundleCollections_Collection")
        {
            return CollectionErrors.UsedForSelection();
        }
    }


}
