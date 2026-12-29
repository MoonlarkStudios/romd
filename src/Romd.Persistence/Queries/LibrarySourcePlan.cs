using Microsoft.EntityFrameworkCore;
using Romd.Domain.Libraries;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;

namespace Romd.Persistence.Queries;

/// <summary>
/// A single request's saved policies, nearest parent first, ending at the catalog or a
/// published title set. Never consult a parent's draft beyond a Published edge.
/// </summary>
internal sealed class LibrarySourcePlan
{
    internal sealed record Input(int LibraryId, Guid? SavedRevision, long? PublishedGeneration);
    private readonly List<Library> _live = [];
    private readonly List<Input> _inputs = [];

    public IReadOnlyList<Input> Inputs => _inputs;
    public int? PublishedId { get; private set; }
    public bool UsesRules => _live.Count > 0;

    public static async Task<LibrarySourcePlan?> ResolveAsync(RomdDbContext context, int? childId,
        int? sourceId, LibrarySourceMode mode, CancellationToken ct)
    {
        var plan = new LibrarySourcePlan();
        var seen = new HashSet<int>();
        var libraries = new LibraryRepository(context);
        while (sourceId is int id)
        {
            if (id == childId || !seen.Add(id))
                return null;
            var parent = await libraries.GetByIdAsync(id, ct);
            if (parent is not { HasValidConfiguration: true })
                return null;
            if (mode == LibrarySourceMode.Published)
            {
                if (parent.LastMaterializedAt is null)
                    return null;
                plan.PublishedId = id;
                plan._inputs.Add(new(id, null, parent.MaterializationGeneration));
                break;
            }
            var policy = parent.Configuration;
            if (mode != LibrarySourceMode.LiveRules ||
                await libraries.ValidateConfigurationReferencesAsync(policy, ct, id) is not null)
                return null;
            plan._inputs.Add(new(id, parent.MaterializationRevision, null));
            plan._live.Add(parent);
            sourceId = policy.SourceLibraryId;
            mode = policy.SourceMode;
        }
        return plan;
    }

    // A membership row is independent of placement. Read one bounded set for all policies
    // in a comparison, including any Live rules ancestors, before projecting candidates.
    public IEnumerable<int> CollectionInputs(LibraryConfiguration local) =>
        local.SourceCollectionIds.Concat(_live.SelectMany(l => l.Configuration.SourceCollectionIds));

    public static async Task<Dictionary<int, int[]>> ReadMembershipsAsync(
        RomdDbContext context, IEnumerable<int> sources, int[] titleIds, CancellationToken ct)
    {
        var ids = sources.Distinct().ToArray();
        if (ids.Length == 0 || titleIds.Length == 0)
            return [];

        var rows = await context.CollectionItems.Where(item =>
                ids.Contains(item.CollectionId) && titleIds.Contains(item.TitleId))
            .Select(item => new { item.TitleId, item.CollectionId }).ToListAsync(ct);
        return rows.GroupBy(item => item.TitleId)
            .ToDictionary(group => group.Key, group => group.Select(item => item.CollectionId).Order().ToArray());
    }

    public static IQueryable<int> ExplicitTitles(RomdDbContext context, LibraryConfiguration config)
    {
        var additions = config.IncludeTitleIds.ToArray();
        var ids = config.SourceCollectionIds.ToArray();
        var individual = context.Titles.Where(t => additions.Contains(t.Id)).Select(t => t.Id);
        return ids.Length == 0 ? individual : individual.Concat(
            context.CollectionItems.Where(item => ids.Contains(item.CollectionId)).Select(item => item.TitleId));
    }

    // A handpick or published source bounds the release lookup. Lower Rules additions
    // can still qualify. Preserve earlier members for the review's removal explanations.
    public IQueryable<TitleEntity> Restrict(RomdDbContext context, IQueryable<TitleEntity> titles,
        LibraryConfiguration local, IQueryable<int>? prior = null)
    {
        if (local.SourceLibraryId is null)
            return titles;

        var exceptions = local.SourceAdditions().ToHashSet();
        IQueryable<int>? bound = null;
        bool requiresTracking = false;
        int[]? platforms = null;
        foreach (var parent in _live)
        {
            var policy = parent.Configuration;
            if (policy.TitleSelectionMode != LibraryTitleSelectionMode.Rules)
            {
                bound = ExplicitTitles(context, policy);
                break;
            }
            if (platforms is null && policy.AllowedPlatformIds.Count > 0)
                platforms = policy.AllowedPlatformIds.ToArray();
            requiresTracking |= !policy.IncludeUntrackedTitles;
            exceptions.UnionWith(policy.SourceAdditions());
        }
        if (bound is null && PublishedId is int id)
            bound = context.PublishedTitleIds(id);
        if (bound is null && requiresTracking)
            bound = context.TrackedTitles.Select(t => t.TitleId);
        if (platforms is not null)
        {
            var scoped = context.Titles.Where(t => platforms.Contains(t.PlatformId)).Select(t => t.Id);
            bound = bound is null ? scoped : bound.Where(id => scoped.Contains(id));
        }
        if (bound is null)
            return titles;

        var additions = exceptions.ToArray();
        return prior is null
            ? titles.Where(t => bound.Contains(t.Id) || additions.Contains(t.Id))
            : titles.Where(t => bound.Contains(t.Id) || additions.Contains(t.Id) || prior.Contains(t.Id));
    }

    // A locally blocked title only needs releases if parent ownership can change
    // the displayed reason or the saved audience's editorial selection count.
    public bool NeedsReleases(TitleCandidates metadata, LibraryConfiguration local, string? block, bool countSelection)
    {
        if (block is null)
            return true;
        if (!UsesRules || !metadata.SourceMemberId.HasValue)
            return false;
        var outside = metadata with { SourceMemberId = null };
        return block != MaterializedLibraryProjectionBuilder.GetTitleBlockReason(outside, local) ||
            countSelection && MaterializedLibraryProjectionBuilder.IsSelected(metadata, local) &&
            !MaterializedLibraryProjectionBuilder.IsSelected(outside, local);
    }

    public async Task<HashSet<int>> ReadPublishedMembersAsync(RomdDbContext context, int[] ids, CancellationToken ct) =>
        PublishedId is int id && ids.Length > 0
            ? await context.PublishedTitleIds(id).Where(key => ids.Contains(key)).ToHashSetAsync(ct)
            : [];

    // Metadata alone can rule out a lookup. Confirm eligibility against the same raw
    // releases at each level before exposing membership to the child's projection.
    public TitleCandidates Apply(TitleCandidates candidate, bool published, bool metadataOnly = false)
    {
        int? member = published ? PublishedId : null;
        for (int i = _live.Count - 1; i >= 0; i--)
        {
            var parent = _live[i];
            var facts = candidate with { SourceMemberId = member };
            var block = metadataOnly
                ? MaterializedLibraryProjectionBuilder.GetTitleBlockReason(facts, parent.Configuration)
                : MaterializedLibraryProjectionBuilder.GetExclusionReason(facts, parent.Configuration);
            member = block is null ? parent.Id : null;
        }
        return candidate.SourceMemberId == member ? candidate : candidate with { SourceMemberId = member };
    }
}
