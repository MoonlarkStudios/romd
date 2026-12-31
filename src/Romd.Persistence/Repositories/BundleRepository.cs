using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Bundles;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Application.Common.Validation;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Bundles;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed class BundleRepository(RomdDbContext context, ILibraryRepository libraries) : IBundleRepository
{
    private sealed record Position(int Id, string NameKey);

    public async Task<ErrorOr<Page<BundleSummary>>> ListAsync(string? query, string? cursor, int limit, CancellationToken ct)
    {
        string? term = query?.Trim().ToLowerInvariant();
        string fingerprint = KeysetCursor.Fingerprint("admin.bundles.v1", term, "name,id:asc");
        var decoded = KeysetCursor.Decode<Position>(cursor, fingerprint, p => p.Id > 0 && p.NameKey is { Length: 32 });
        if (decoded.IsError)
            return FieldErrors.Validation("Bundles.InvalidCursor", "The cursor is invalid for this query.", "cursor");

        var rows = context.Bundles.AsNoTracking();
        if (!string.IsNullOrEmpty(term))
            rows = rows.Where(b => b.Name.ToLower().Contains(term));
        if (decoded.Value is { } after)
        {
            // Long Unicode names can exceed the cursor budget. Resolve the seek key in this snapshot.
            var name = await rows.Where(b => b.Id == after.Id).Select(b => b.Name).SingleOrDefaultAsync(ct);
            if (name is null || KeysetCursor.Fingerprint(name) != after.NameKey)
                return FieldErrors.Validation("Bundles.InvalidCursor", "The position changed. Start at the first page.", "cursor");
            rows = rows.Where(b => string.Compare(b.Name, name) > 0 || b.Name == name && b.Id > after.Id);
        }
        var page = await rows.OrderBy(b => b.Name).ThenBy(b => b.Id).Take(limit + 1)
            .Select(b => new
            {
                b.Id,
                b.Name,
                b.Revision,
                Collections = b.Members.Count,
                Games = b.Members.SelectMany(m => m.Collection.Items).Select(i => i.TitleId).Distinct().Count(),
                Libraries = b.Libraries.Count
            }).ToArrayAsync(ct);
        return new Page<BundleSummary>
        {
            Items = page.Take(limit).Select(b => new BundleSummary(IdCoder.Encode(b.Id), b.Name, b.Revision.ToString(),
                b.Collections, b.Games, b.Libraries)).ToArray(),
            HasNextPage = page.Length > limit,
            NextCursor = page.Length > limit
                ? KeysetCursor.Encode(new Position(page[limit - 1].Id, KeysetCursor.Fingerprint(page[limit - 1].Name)), fingerprint) : null
        };
    }

    public async Task<ErrorOr<BundleDetail>> GetAsync(int id, CancellationToken ct)
    {
        var bundle = await context.Bundles.Where(b => b.Id == id)
            .Select(b => new { b.Name, b.Revision }).SingleOrDefaultAsync(ct);
        if (bundle is null)
            return BundleErrors.NotFound();
        int[] ids = await context.BundleCollections.Where(m => m.BundleId == id)
            .Select(m => m.CollectionId).ToArrayAsync(ct);
        var members = await ReadMembersAsync(context, ids, ct);
        var usage = await context.LibraryBundles.Where(l => l.BundleId == id)
            .OrderBy(l => l.Library.Name).ThenBy(l => l.LibraryId)
            .Select(l => new BundleUsage(IdCoder.Encode(l.LibraryId), l.Library.Name)).ToArrayAsync(ct);
        return new BundleDetail(IdCoder.Encode(id), bundle.Name, bundle.Revision.ToString(),
            await CountGamesAsync(context, ids, ct), members.Select(m => m.Member).ToArray(), usage);
    }

    internal sealed record MemberRow(int Id, Guid Revision, BundleMember Member);

    internal static Task<MemberRow[]> ReadMembersAsync(RomdDbContext db, int[] ids, CancellationToken ct) =>
        db.Collections.Where(c => ids.Contains(c.Id)).OrderBy(c => c.Name).ThenBy(c => c.Id)
            .Select(c => new MemberRow(c.Id, c.MembershipRevision,
                new BundleMember(IdCoder.Encode(c.Id), c.Name, c.Behavior.ToString(), c.Items.Count)))
            .ToArrayAsync(ct);

    internal static Task<int> CountGamesAsync(RomdDbContext db, int[] ids, CancellationToken ct) =>
        db.CollectionItems.Where(i => ids.Contains(i.CollectionId)).Select(i => i.TitleId).Distinct().CountAsync(ct);

    private Task<int[]> RelatedSourcesAsync(int id, CancellationToken ct)
    {
        var linked = context.LibraryBundles.Where(l => l.BundleId == id).Select(l => l.LibraryId);
        return context.BundleCollections.Where(m => m.BundleId == id).Select(m => m.CollectionId)
            .Union(context.EffectiveLibraryCollectionSources.Where(s => linked.Contains(s.LibraryId)).Select(s => s.CollectionId))
            .Order().ToArrayAsync(ct);
    }

    public async Task<ErrorOr<Success>> LockAsync(int? id, int[] proposed, RevisionPrecondition? condition, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Bundle writes require a transaction.");
        if (id is not int bundleId)
        {
            await libraries.LockSelectionSourcesAsync(proposed, ct);
            return Result.Success;
        }

        // Share-lock all participating collections in order, including overlapping sources.
        // Never reach back for a newly discovered source after taking the bundle or graph lock.
        var observed = await RelatedSourcesAsync(bundleId, ct);
        await libraries.LockSelectionSourcesAsync(observed.Union(proposed).ToArray(), ct);
        await context.Database.ExecuteSqlInterpolatedAsync(
            $"""SELECT "Id" FROM romd."Bundles" WHERE "Id" = {bundleId} FOR UPDATE""", ct);
        var revision = await context.Bundles.Where(b => b.Id == bundleId).Select(b => (Guid?)b.Revision)
            .SingleOrDefaultAsync(ct);
        if (!revision.HasValue)
            return BundleErrors.NotFound();
        if (condition?.IsSatisfiedBy(revision.Value) != true)
            return BundleErrors.Stale();
        await libraries.LockLibraryGraphAsync(null, ct);
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT l."Id" FROM romd."Libraries" l
            JOIN romd."LibraryBundles" b ON b."LibraryId" = l."Id"
            WHERE b."BundleId" = {bundleId} ORDER BY l."Id" FOR UPDATE OF l
            """, ct);
        var current = await RelatedSourcesAsync(bundleId, ct);
        return observed.SequenceEqual(current) ? Result.Success : BundleErrors.Changed();
    }

    private sealed class Staged(BundleEntity bundle) : IStagedBundle
    {
        public int ReadIdAfterFlush() => bundle.Id > 0
            ? bundle.Id : throw new InvalidOperationException("Flush before reading the created bundle ID.");
    }

    public async Task<IStagedBundle> SaveStagedAsync(BundleChange change, DateTimeOffset now, Guid actorId, CancellationToken ct)
    {
        BundleEntity bundle;
        var additions = change.CollectionIds.ToHashSet();
        if (change.BundleId is int id)
        {
            bundle = await context.Bundles.AsTracking().Include(b => b.Members).SingleAsync(b => b.Id == id, ct);
            int removed = bundle.Members.RemoveAll(link => !additions.Remove(link.CollectionId));
            if (removed == 0 && additions.Count == 0 && bundle.Name == change.Name)
                return new Staged(bundle);
            if (removed > 0)
            {
                var links = await context.LibraryBundles.AsTracking().Where(l => l.BundleId == id).ToListAsync(ct);
                foreach (var link in links)
                    link.SkippedCollectionIds = link.SkippedCollectionIds.Intersect(change.CollectionIds).ToArray();
            }
            bundle.Name = change.Name;
            bundle.UpdatedAt = now;
            bundle.UpdatedByUserId = actorId;
        }
        else
        {
            bundle = new BundleEntity { Name = change.Name, CreatedAt = now, CreatedByUserId = actorId };
            context.Bundles.Add(bundle);
        }
        bundle.Revision = Guid.NewGuid();
        foreach (int collectionId in additions)
            bundle.Members.Add(new BundleCollectionEntity { CollectionId = collectionId });
        return new Staged(bundle);
    }

    public Task InvalidateStagedAsync(int[] ids, bool removals, DateTimeOffset now, CancellationToken ct) =>
        context.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE romd."Libraries"
            SET "MaterializationRevision" = gen_random_uuid(),
                "NeedsMaterialization" = "NeedsMaterialization" OR {removals},
                "UpdatedAt" = GREATEST({now.ToUnixTimeMilliseconds()}, "UpdatedAt", "LastMaterializedAt" + 1)
            WHERE "Id" = ANY({ids})
            """, ct);

    public async Task<ErrorOr<Deleted>> DeleteStagedAsync(int id, CancellationToken ct)
    {
        if (await context.LibraryBundles.AnyAsync(l => l.BundleId == id, ct))
            return BundleErrors.InUse();
        await context.Bundles.Where(b => b.Id == id).ExecuteDeleteAsync(ct);
        return Result.Deleted;
    }
}
