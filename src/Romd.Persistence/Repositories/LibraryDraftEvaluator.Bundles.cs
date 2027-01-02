using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Bundles;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Contracts.Management.Bundles;
using Romd.Domain.Libraries;
using Romd.Persistence.Queries;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator : IBundlePlanner
{
    public async Task<ErrorOr<BundlePlan>> PlanBundleAsync(BundleChange change, Guid actorId, CancellationToken ct)
    {
        Guid? revision = null;
        int[] previous = [];
        int[] linked = [];
        if (change.BundleId is int bundleId)
        {
            revision = await context.Bundles.Where(b => b.Id == bundleId).Select(b => (Guid?)b.Revision)
                .SingleOrDefaultAsync(ct);
            if (!revision.HasValue)
                return BundleErrors.NotFound();
            previous = await context.BundleCollections.Where(m => m.BundleId == bundleId)
                .Select(m => m.CollectionId).Order().ToArrayAsync(ct);
            linked = await context.LibraryBundles.Where(l => l.BundleId == bundleId)
                .Select(l => l.LibraryId).Order().ToArrayAsync(ct);
        }

        int[] proposed = change.CollectionIds;
        var all = previous.Union(proposed).ToArray();
        var rows = await BundleRepository.ReadMembersAsync(context, all, ct);
        if (rows.Length != all.Length)
            return BundleErrors.InvalidMembers();

        // A removed member may itself be the failing source. Only retained or incoming
        // Dynamic collections must have current membership for this review.
        if (await SmartCollectionState.Read(context).AnyAsync(s => proposed.Contains(s.Id) &&
            (s.Pending || s.FailedAt != null), ct))
            return Error.Conflict("Bundles.RefreshPending", "Wait for Dynamic collections to refresh or remove them before saving.");

        var additions = proposed.Except(previous).ToArray();
        var removals = previous.Except(proposed).ToArray();
        var added = rows.Where(m => additions.Contains(m.Id)).Select(m => m.Member).ToArray();
        var removed = rows.Where(m => removals.Contains(m.Id)).ToArray();
        var count = await BundleRepository.CountGamesAsync(context, proposed, ct);
        var audiences = new List<BundleAudience>();
        var signatures = new List<string>();
        if (linked.Length > 0)
        {
            if (await context.LibraryDependencies.AnyAsync(d => linked.Contains(d.SourceId), ct) ||
                await context.Libraries.AnyAsync(l => l.SourceLibraryId.HasValue && linked.Contains(l.SourceLibraryId.Value), ct))
                return Error.Conflict("Bundles.Dependents", "Rebuild libraries that inherit these sources before editing this bundle.");
            // Only games on a changed path can enter or leave. Evaluate each one once per draft,
            // including direct, overlapping and handpicked paths under that audience's limits.
            var changed = additions.Concat(removals).ToArray();
            var titles = await context.CollectionItems.Where(i => changed.Contains(i.CollectionId))
                .Select(i => i.TitleId).Distinct().Order().ToArrayAsync(ct);
            var dirty = (await catalog.GetPlatformIdsNeedingRebuildAsync(ct)).ToArray();
            if (dirty.Length > 0 && await context.Titles.AnyAsync(t =>
                    titles.Contains(t.Id) && dirty.Contains(t.PlatformId), ct))
                return LibraryErrors.MaterializationInputsChanging();

            foreach (var libraryId in linked)
            {
                var impact = await BundleImpactAsync(libraryId, change, titles, removed, ct);
                if (impact.IsError)
                    return impact.Errors;
                audiences.Add(impact.Value.Audience);
                signatures.Add(impact.Value.Signature);
            }
        }

        var key = KeysetCursor.Fingerprint("bundle.v1", actorId, change, revision, previous, rows, linked, count, signatures);
        var preview = new BundlePreview(key, count, added, removed.Select(m => m.Member).ToArray(), audiences);
        return new BundlePlan(preview, linked);
    }

    private sealed record BundleImpact(BundleAudience Audience, string Signature);

    private async Task<ErrorOr<BundleImpact>> BundleImpactAsync(int id, BundleChange change, int[] titles,
        BundleRepository.MemberRow[] removed, CancellationToken ct)
    {
        var library = await libraries.GetByIdAsync(id, ct);
        if (library is not { HasValidConfiguration: true })
            return Error.Conflict("Bundles.InvalidLibrary", "Repair the linked library before changing this bundle.");
        var saved = library.Configuration;
        if (!saved.Bundles.Any(b => b.BundleId == change.BundleId))
            return BundleErrors.Changed();
        var proposed = saved with
        {
            Bundles = saved.Bundles.Select(b => b.BundleId == change.BundleId
                ? b with
                {
                    Name = change.Name,
                    CollectionIds = change.CollectionIds,
                    SkippedCollectionIds = b.SkippedCollectionIds.Intersect(change.CollectionIds).ToArray()
                } : b).ToArray()
        };
        if (LibraryConfigurationValidator.Validate(proposed) is { } error)
            return Error.Conflict("Bundles.InvalidComposition", $"{library.Name} cannot use this bundle. {error}");

        var current = await LibrarySourcePlan.ResolveAsync(context, id, saved, ct);
        var next = await LibrarySourcePlan.ResolveAsync(context, id, proposed, ct);
        if (current is null || next is null)
            return LibraryErrors.SourceUnavailable();
        var before = new HashSet<int>();
        var after = new HashSet<int>();
        await foreach (var batch in ReadPreviewBatchesAsync(saved, proposed, current, next, false, null, ct, titles))
        {
            var games = await dataProvider.GetPreviewGamesAsync(batch.Select(t => t.Id).ToArray(), ct);
            var facts = batch.Select(t => t.Metadata with { Candidates = games.GetValueOrDefault(t.Id) ?? [] }).ToArray();
            before.UnionWith(MaterializedLibraryProjectionBuilder.Build(id, facts.Select(t => current.Apply(t)).ToArray(), saved)
                .Titles.Where(t => t.IsOwned).Select(t => t.TitleId));
            after.UnionWith(MaterializedLibraryProjectionBuilder.Build(id, facts.Select(t => next.Apply(t)).ToArray(), proposed)
                .Titles.Where(t => t.IsOwned).Select(t => t.TitleId));
        }
        var shelves = await context.LibraryCollections.Where(s => s.LibraryId == id)
            .OrderBy(s => s.CollectionId).Select(s => new { s.CollectionId, s.IsFeatured, s.SortOrder }).ToArrayAsync(ct);
        var sources = proposed.IncludedCollections().ToHashSet();
        var displayOnly = removed.Where(m => !sources.Contains(m.Id) && shelves.Any(s => s.CollectionId == m.Id))
            .Select(m => m.Member).ToArray();
        var audience = new BundleAudience(IdCoder.Encode(id), library.Name, after.Except(before).Count(),
            before.Except(after).Count(), titles.Length - before.Union(after).Count(), before.Intersect(after).Count(), displayOnly);
        var signature = KeysetCursor.Fingerprint(audience, library.MaterializationRevision, library.MaterializationGeneration,
            saved, saved.Bundles, saved.SourceCollectionIds, saved.RequiredCollectionIds, saved.ExcludedCollectionIds,
            current.Inputs, shelves, titles, before.Order(), after.Order());
        return new BundleImpact(audience, signature);
    }
}
