using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Collections;
using Romd.Domain.Catalog;
using Romd.Domain.Collections;
using Romd.Domain.Identity;
using Romd.Persistence.Entities;
using Romd.Persistence.Queries;

namespace Romd.Persistence.Repositories;

public sealed partial class CollectionRepository : ISmartCollectionRefreshStore
{
    public async Task<IReadOnlyList<SmartRefreshRequest>> PendingAsync(DateTimeOffset now, CancellationToken ct)
    {
        long retry = now.AddSeconds(-30).ToUnixTimeMilliseconds();
        var pending = SmartCollectionState.Read(context).Where(r => r.Pending && (r.FailedAt == null || r.FailedAt <= retry));
        return await (from state in pending
                      join collection in context.Collections on state.Id equals collection.Id
                      orderby state.CheckedAt ?? 0, state.Id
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

        const int batchSize = 512;
        var skipped = rules.Skipped.ToArray();
        var matches = rules.Filters.Select(f => context.MatchingTitles(f).Select(t => t.Id))
            .Aggregate((left, right) => left.Union(right)).Where(key => !skipped.Contains(key));
        var members = context.CollectionItems.Where(i => i.CollectionId == id);
        var leaving = members.Where(i => i.FollowsRule && i.Note == null && !matches.Contains(i.TitleId));
        bool compact = false;
        while (true)
        {
            var batch = await leaving.OrderBy(i => i.Id).Select(i => i.Id).Take(batchSize).ToArrayAsync(ct);
            if (batch.Length == 0)
                break;
            int removed = await members.Where(i => batch.Contains(i.Id) && i.FollowsRule && i.Note == null).ExecuteDeleteAsync(ct);
            if (removed != batch.Length)
                return false;
            compact = true;
            if (batch.Length < batchSize)
                break;
        }
        if (compact)
            await CompactOrderAsync(id, ct);

        var arriving = context.Titles.Where(t => matches.Contains(t.Id) && !members.Any(i => i.TitleId == t.Id))
            .OrderBy(t => t.Name).ThenBy(t => t.Id).Select(t => t.Id);
        while (true)
        {
            var batch = await arriving.Take(batchSize).ToArrayAsync(ct);
            if (batch.Length > 0)
                await InsertMembersAsync(id, batch, Enumerable.Repeat(true, batch.Length).ToArray(), SystemActor.UserId, now, ct);
            if (batch.Length < batchSize)
                break;
        }

        // Every batch and every dependent draft invalidation rolls back together on a lost race.
        if (!await SmartCollectionState.CanActivateAsync(context, version, ct))
            return false;
        await SmartCollectionState.CompleteAsync(context, id, version, now, ct);
        return true;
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
