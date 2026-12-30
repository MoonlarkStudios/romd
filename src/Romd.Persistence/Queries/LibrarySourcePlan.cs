using Microsoft.EntityFrameworkCore;
using Romd.Domain.Libraries;
using Romd.Persistence.Entities;
using Romd.Persistence.MetadataProviders;
using Romd.Persistence.Repositories;

namespace Romd.Persistence.Queries;

/// <summary>Resolves each saved library once. Published inputs are terminal snapshots.
/// Live inputs are stored in dependency order, so diamonds need one evaluation per title.</summary>
internal sealed class LibrarySourcePlan
{
    internal sealed record Input(int LibraryId, Guid? SavedRevision, long? PublishedGeneration);
    private readonly List<Library> _live = [];
    private readonly List<Input> _inputs = [];
    private readonly HashSet<int> _published = [];
    private LibraryConfiguration _local = new();
    private bool _branched;
    public IReadOnlyList<Input> Inputs => _inputs;
    public bool UsesRules => _live.Count > 0;
    public bool NeedsFullEvaluation => _branched && UsesRules;

    public static async Task<LibrarySourcePlan?> ResolveAsync(RomdDbContext context, int? childId,
        LibraryConfiguration config, CancellationToken ct)
    {
        var plan = new LibrarySourcePlan { _local = config, _branched = config.LibraryInputs.Count > 0 };
        var visiting = new HashSet<int>();
        var resolved = new HashSet<int>();
        var loaded = new Dictionary<int, Library>();
        var libraries = new LibraryRepository(context);

        async Task<bool> Visit(LibraryInput input)
        {
            int id = input.LibraryId;
            if (id == childId || visiting.Contains(id))
                return false;
            if (!loaded.TryGetValue(id, out var parent))
            {
                parent = await libraries.GetByIdAsync(id, ct);
                if (parent is not { HasValidConfiguration: true })
                    return false;
                loaded.Add(id, parent);
            }
            if (input.Mode == LibrarySourceMode.Published)
            {
                if (parent.LastMaterializedAt is null)
                    return false;
                if (plan._published.Add(id))
                    plan._inputs.Add(new(id, null, parent.MaterializationGeneration));
                return true;
            }
            if (resolved.Contains(id))
                return true;
            var policy = parent.Configuration;
            if (input.Mode != LibrarySourceMode.LiveRules ||
                await libraries.ValidateConfigurationReferencesAsync(policy, ct, id) is not null)
                return false;
            visiting.Add(id);
            foreach (var dependency in policy.Inputs())
                if (!await Visit(dependency))
                    return false;
            visiting.Remove(id);
            resolved.Add(id);
            plan._branched |= policy.LibraryInputs.Count > 0;
            plan._inputs.Add(new(id, parent.MaterializationRevision, null));
            plan._live.Add(parent);
            return true;
        }

        foreach (var input in config.Inputs())
            if (!await Visit(input))
                return null;
        return plan;
    }

    public IEnumerable<int> CollectionInputs(LibraryConfiguration local) =>
        local.CollectionInputs().Concat(_live.SelectMany(l => l.Configuration.CollectionInputs()));

    // A catalog filter sees the same provisional metadata as the picker. The
    // audience's genre policy still evaluates only authoritative title facts.
    public bool UsesCatalogGenre(LibraryConfiguration configuration) =>
        configuration.CatalogRules.Filters.Any(f => f.Genre is not null) ||
        _live.Any(l => l.Configuration.CatalogRules.Filters.Any(f => f.Genre is not null));

    public static async Task<Dictionary<int, string?>> ReadRuleGenresAsync(RomdDbContext context,
        bool needed, int[] ids, CancellationToken ct) => !needed || ids.Length == 0 ? [] :
        await context.PresentedTitles().Where(t => ids.Contains(t.Id))
            .Select(t => new { t.Id, t.Genre }).ToDictionaryAsync(t => t.Id, t => t.Genre, ct);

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
        var selected = ids.Length == 0 ? individual : individual.Concat(
            context.CollectionItems.Where(item => ids.Contains(item.CollectionId)).Select(item => item.TitleId));
        var published = config.LibraryInputs.Where(i => i.Mode == LibrarySourceMode.Published && i.Role == LibraryInputRole.Include)
            .Select(i => i.LibraryId).ToArray();
        return published.Length == 0 ? selected : selected.Concat(context.MaterializedLibraryTitles
            .Where(t => t.IsVisible && published.Contains(t.LibraryId)).Select(t => t.TitleId));
    }

    // A handpick or published source bounds the release lookup. Lower Rules additions
    // can still qualify. Preserve earlier members for the review's removal explanations.
    public IQueryable<TitleEntity> Restrict(RomdDbContext context, IQueryable<TitleEntity> titles,
        LibraryConfiguration local, IQueryable<int>? prior = null)
    {
        if (_branched || local.SourceLibraryId is null)
            return titles;

        var exceptions = local.SourceAdditions().ToHashSet();
        IQueryable<int>? bound = null;
        bool requiresTracking = false;
        int[]? platforms = null;
        foreach (var parent in _live.AsEnumerable().Reverse())
        {
            var policy = parent.Configuration;
            if (!policy.HasOpenSelection())
            {
                bound = ExplicitTitles(context, policy);
                break;
            }
            if (platforms is null && policy.TitleSelectionMode != LibraryTitleSelectionMode.IncludeOnly && policy.AllowedPlatformIds.Count > 0)
                platforms = policy.AllowedPlatformIds.ToArray();
            requiresTracking |= !policy.IncludeUntrackedTitles;
            exceptions.UnionWith(policy.SourceAdditions());
        }
        if (bound is null && _published.Count == 1)
            bound = context.PublishedTitleIds(_published.Single());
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
        if (block is null || NeedsFullEvaluation)
            return true;
        if (!UsesRules || !metadata.SourceMemberId.HasValue)
            return false;
        var outside = metadata with { SourceMemberId = null };
        return block != MaterializedLibraryProjectionBuilder.GetTitleBlockReason(outside, local) ||
            countSelection && MaterializedLibraryProjectionBuilder.IsSelected(metadata, local) &&
            !MaterializedLibraryProjectionBuilder.IsSelected(outside, local);
    }

    public async Task<Dictionary<int, int[]>> ReadPublishedMembersAsync(RomdDbContext context, int[] ids,
        CancellationToken ct, LibrarySourcePlan? other = null)
    {
        var sources = _published.Union(other?._published ?? []).ToArray();
        if (sources.Length == 0 || ids.Length == 0)
            return [];
        var rows = await context.MaterializedLibraryTitles.Where(t =>
            t.IsVisible && sources.Contains(t.LibraryId) && ids.Contains(t.TitleId))
            .Select(t => new { t.TitleId, t.LibraryId }).ToListAsync(ct);
        return rows.GroupBy(t => t.TitleId).ToDictionary(g => g.Key, g => g.Select(t => t.LibraryId).ToArray());
    }

    public TitleCandidates Apply(TitleCandidates candidate, bool metadataOnly = false)
    {
        if (_inputs.Count == 0)
            return candidate;
        var live = new HashSet<int>();
        bool Matches(int id, LibrarySourceMode mode) =>
            mode == LibrarySourceMode.Published ? candidate.PublishedLibraryIds.Contains(id) : live.Contains(id);
        TitleCandidates Bind(LibraryConfiguration policy) => candidate with
        {
            SourceMemberId = policy.SourceLibraryId is int id && Matches(id, policy.SourceMode) ? id : null,
            MatchedInputs = policy.LibraryInputs.Where(i => Matches(i.LibraryId, i.Mode)).ToArray()
        };

        foreach (var parent in _live)
        {
            var policy = parent.Configuration;
            var facts = Bind(policy);
            var block = metadataOnly
                ? MaterializedLibraryProjectionBuilder.GetTitleBlockReason(facts, policy)
                : MaterializedLibraryProjectionBuilder.GetExclusionReason(facts, policy);
            if (block is null)
                live.Add(parent.Id);
        }
        return Bind(_local);
    }
}
