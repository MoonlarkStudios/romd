using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;
using Romd.Admin.Application.Collections;
using Romd.Domain.Catalog;
using Romd.Domain.Collections;
using Romd.Domain.Identity;
using Romd.Persistence.Entities;
using Romd.Persistence.Queries;

namespace Romd.Persistence.Repositories;

public sealed partial class CollectionRepository : ISmartCollectionRefreshStore
{
    public async Task<IReadOnlyList<SmartRefreshRequest>> PendingAsync(DateTimeOffset now, int afterId, CancellationToken ct)
    {
        long retry = now.AddSeconds(-30).ToUnixTimeMilliseconds();
        var pending = SmartCollectionState.Read(context).Where(r => r.Pending && (r.FailedAt == null || r.FailedAt <= retry));
        return await (from state in pending
                      join collection in context.Collections on state.Id equals collection.Id
                      orderby state.Id <= afterId, state.Id
                      select new SmartRefreshRequest(state.Id, collection.MembershipRevision)).Take(16).ToListAsync(ct);
    }

    public async Task<bool> StageRefreshAsync(SmartRefreshRequest request, DateTimeOffset now, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("A refresh needs a worker transaction.");

        // The row lock is the execution claim. A crashed worker loses both claim and staged batch.
        int id = request.Id;
        var claim = await context.Database.SqlQuery<int>($"""
            SELECT "Id" AS "Value" FROM romd."Collections"
            WHERE "Id" = {id} AND "Behavior" = 'Smart' AND NOT "IsSystem"
              AND "MembershipRevision" = {request.Revision} FOR UPDATE SKIP LOCKED
            """).ToListAsync(ct);
        if (claim.Count == 0 || !await SmartCollectionState.Read(context).AnyAsync(s => s.Id == id && s.Pending, ct))
            return false;
        string version = await SmartCollectionState.VersionAsync(context, ct);
        var rules = CollectionEntity.ReadRules(await context.Collections.Where(c => c.Id == id)
            .Select(c => c.CatalogRulesJson).SingleAsync(ct));
        if (rules.Filters.Count == 0)
            throw new InvalidDataException("A Smart collection requires at least one rule.");
        var systems = rules.Filters.Select(f => f.PlatformId).OfType<int>().ToArray();
        bool unrestricted = rules.Filters.Any(f => f.PlatformId == null);
        if (await context.Platforms.AnyAsync(p => p.CatalogRebuildState != CatalogRebuildState.Clean &&
            (unrestricted || systems.Contains(p.Id)), ct))
            return false;

        var skipped = rules.Skipped.ToArray();
        var matches = rules.Filters.Select(f => context.MatchingTitles(f).Select(t => t.Id))
            .Aggregate((left, right) => left.Union(right)).Where(key => !skipped.Contains(key));
        var members = context.CollectionItems.Where(i => i.CollectionId == id);
        var leaving = members.Where(i => i.FollowsRule && !matches.Contains(i.TitleId));
        if (await leaving.ExecuteDeleteAsync(ct) > 0)
            await CompactOrderAsync(id, ct);

        var arriving = context.Titles.Where(t => matches.Contains(t.Id) && !members.Any(i => i.TitleId == t.Id));
        await InsertArrivalsAsync(id, arriving, now, ct);

        // The entire diff and dependent draft invalidations roll back together on a lost race.
        if (!await SmartCollectionState.CanActivateAsync(context, version, ct))
            return false;
        await SmartCollectionState.CompleteAsync(context, id, version, now, ct);
        return true;
    }

    private async Task InsertArrivalsAsync(int id, IQueryable<TitleEntity> arriving, DateTimeOffset now, CancellationToken ct)
    {
        // Keep the catalog predicate and its parameters together. PostgreSQL can rank
        // all arrivals once without paging the same rule or fetching the IDs into the worker.
        await using var command = arriving.Select(t => new { t.Id, t.Name }).CreateDbCommand();
        command.Transaction = context.Database.CurrentTransaction!.GetDbTransaction();
        command.Parameters.Add(new NpgsqlParameter("romd_collection", id));
        command.Parameters.Add(new NpgsqlParameter("romd_now", now.ToUnixTimeMilliseconds()));
        command.Parameters.Add(new NpgsqlParameter("romd_actor", SystemActor.UserId));
        command.CommandText = $"""
            INSERT INTO romd."CollectionItems" ("CollectionId", "TitleId", "SortOrder", "AddedAt", "CreatedAt", "CreatedByUserId", "FollowsRule")
            SELECT @romd_collection, item."Id",
                last_item.position + (row_number() OVER (ORDER BY item."Name", item."Id"))::integer,
                @romd_now, @romd_now, @romd_actor, true
            FROM ({command.CommandText}) AS item
            CROSS JOIN (SELECT COALESCE(MAX("SortOrder"), -1) AS position FROM romd."CollectionItems"
                        WHERE "CollectionId" = @romd_collection) AS last_item
            """;
        await command.ExecuteNonQueryAsync(ct);
    }

    public async Task RecordFailureAsync(SmartRefreshRequest request, DateTimeOffset now, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Refresh failure recording needs a transaction.");
        if (!await LockForAppendStagedAsync(request.Id, ct) ||
            !await context.Collections.AnyAsync(c => c.Id == request.Id && c.MembershipRevision == request.Revision &&
                c.Behavior == CollectionBehavior.Smart, ct) ||
            !await SmartCollectionState.Read(context).AnyAsync(s => s.Id == request.Id && s.Pending, ct))
            return;
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd.smart_collection_refresh (collection_id, failed_at)
            VALUES ({request.Id}, {now.ToUnixTimeMilliseconds()})
            ON CONFLICT (collection_id) DO UPDATE SET failed_at = excluded.failed_at
            """, ct);
    }
}
