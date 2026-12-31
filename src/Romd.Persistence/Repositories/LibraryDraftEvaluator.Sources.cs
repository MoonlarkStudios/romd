using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Libraries;
using Romd.Persistence.Entities;
using Romd.Persistence.Queries;
using Mode = Romd.Domain.Libraries.LibraryTitleSelectionMode;
using Scope = Romd.Contracts.Management.Libraries.LibraryPickScope;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private sealed record SelectionIndex(SelectionSummary Summary, int[] ScopeIds, LibrarySourcePlan? Plan);

    private async Task<ErrorOr<SelectionIndex>> IndexSelectionAsync(ListLibraryPicksQuery query,
        PickDestination destination, CancellationToken ct)
    {
        var library = destination.Library;
        var config = library?.Configuration;
        var picked = destination.Picked;
        var handpicked = query.IsCollection ? picked.Except(destination.Automatic).ToArray() : picked;
        var sources = config?.CollectionInputs() ?? [];
        LibrarySourcePlan? plan = null;
        var collections = new List<SelectionSource>();
        int[] selected = picked;
        if (library is not null && config is not null)
        {
            plan = await LibrarySourcePlan.ResolveAsync(context, library.Id, config, ct);
            if (plan is null)
                return LibraryErrors.SourceUnavailable();
            if (sources.Length > 0)
            {
                var rows = await context.Collections.Where(c => sources.Contains(c.Id)).OrderBy(c => c.Name)
                    .Select(c => new { c.Id, c.Name, c.IsSystem, Count = c.Items.Count }).ToListAsync(ct);
                foreach (var row in rows)
                    collections.Add(new(IdCoder.Encode(row.Id), row.Name,
                        config.IncludesCollection(row.Id) ? "Include" :
                        config.RequiredCollectionIds.Contains(row.Id) ? "Require" : "Exclude", row.Count, row.IsSystem,
                        config.DirectCollections().Contains(row.Id),
                        config.Bundles.Where(b => b.CollectionIds.Contains(row.Id)).Select(b => b.Name).ToArray()));
            }
            // The common case needs only IDs. Advanced sources and limits use the
            // same evaluator as the Draft counts.
            if (config.TitleSelectionMode != Mode.Rules && !config.Inputs().Any() &&
                !config.IncludeAllTrackedGames && !config.IncludeMatchingGames && config.RequiredCollectionIds.Count == 0 &&
                config.ExcludedCollectionIds.Count == 0 && config.AllowedGenres.Count == 0 &&
                config.AllowedPlatformIds.Count == 0)
            {
                var fromCollections = sources.Length == 0 ? [] : await context.CollectionItems
                    .Where(i => sources.Contains(i.CollectionId)).Select(i => i.TitleId).Distinct().ToArrayAsync(ct);
                selected = picked.Union(destination.Automatic).Union(fromCollections).Except(destination.Excluded).ToArray();
            }
            else
            {
                var ids = new List<int>();
                await foreach (var batch in ReadFactsAsync(library, plan, null, null, null, null, ct))
                    ids.AddRange(batch.Where(t => t.Selected == true).Select(t => t.Id));
                selected = ids.ToArray();
            }
        }

        int[]? scope = query.Scope switch
        {
            Scope.Selected => selected,
            Scope.Handpicked => handpicked,
            Scope.Exceptions => destination.Rules.Skipped.ToArray(),
            Scope.Excluded when !query.IsCollection => destination.Excluded,
            Scope.Rule => destination.Matches.FirstOrDefault(p => destination.RuleKey(p.Key) == query.RuleKey).Value,
            Scope.Source when query.SourceId is int id && sources.Contains(id) =>
                await context.CollectionItems.Where(i => i.CollectionId == id).Select(i => i.TitleId).ToArrayAsync(ct),
            Scope.Updates when query.IsCollection => PendingUpdates(destination),
            Scope.Inspect when query.TitleId is int titleId => [titleId],
            _ => null
        };
        if (scope is null)
            return Error.Validation("Selection.InvalidScope", "Choose a saved source or rule for this selection.");
        return new SelectionIndex(new(selected.Length, handpicked.Length, destination.Excluded.Length,
            collections, config?.ContentRatingPolicy.ToContract()), scope, plan);
    }

    private static int[] PendingUpdates(PickDestination destination)
    {
        var current = destination.CurrentMatches();
        return current.Except(destination.Picked).Concat(destination.Automatic.Except(current)).ToArray();
    }

    // Hydrate only this page. Nested collection rules are expanded for a single
    // title on demand, never once per row or once per source.
    private async Task<Dictionary<int, GameProvenance>> ExplainPageAsync(ListLibraryPicksQuery query,
        PickDestination destination, LibrarySourcePlan? plan, int[] ids, string? genre, CancellationToken ct)
    {
        var result = new Dictionary<int, GameProvenance>();
        var keys = ids.ToDictionary(id => id, id => destination.Matches
            .Where(p => p.Value.Contains(id)).Select(p => destination.RuleKey(p.Key)).ToArray());
        if (destination.Library is not { } library || plan is null)
        {
            var notes = await context.CollectionItems.Where(i => i.CollectionId == query.LibraryId &&
                ids.Contains(i.TitleId) && i.Note != null).Select(i => i.TitleId).ToArrayAsync(ct);
            foreach (int id in ids)
                result[id] = new(destination.Picked.Contains(id), keys[id], notes.Contains(id), [], [], false, null, []);
            return result;
        }

        var config = library.Configuration;
        var inputs = config.Inputs().Select(i => i.LibraryId).ToArray();
        var names = await context.Libraries.Where(l => inputs.Contains(l.Id)).ToDictionaryAsync(l => l.Id, l => l.Name, ct);
        var sources = config.CollectionInputs();
        var members = await context.CollectionItems.Where(i => sources.Contains(i.CollectionId) && ids.Contains(i.TitleId))
            .Select(i => new { i.CollectionId, i.TitleId, i.FollowsRule }).ToListAsync(ct);
        var rules = new Dictionary<int, CatalogRuleSet>();
        if (query.Scope == Scope.Inspect && members.Count > 0)
        {
            var used = members.Select(i => i.CollectionId).ToArray();
            rules = await context.Collections.Where(c => used.Contains(c.Id))
                .Select(c => new { c.Id, c.CatalogRulesJson })
                .ToDictionaryAsync(c => c.Id, c => CollectionEntity.ReadRules(c.CatalogRulesJson), ct);
        }
        var systems = await new SystemSummaryReader(context).ReadAsync(rules.Values.SelectMany(r => r.Filters)
            .Select(f => f.PlatformId).OfType<int>(), ct);
        string Label(CatalogFilter filter)
        {
            var parts = new[] { filter.PlatformId is int id ? systems[id].CompactLabel : null, filter.Genre,
                filter.LocalFilesOnly ? "Local files" : null };
            return parts.All(p => p is null) ? "All games" : string.Join(" · ", parts.OfType<string>());
        }

        await foreach (var batch in ReadPreviewBatchesAsync(config, config, plan, plan, false, null, ct, ids))
        {
            var games = await dataProvider.GetPreviewGamesAsync(batch.Select(r => r.Id).ToArray(), ct);
            var candidates = batch.Select(t => plan.Apply(t.Metadata with
            { Candidates = games.GetValueOrDefault(t.Id) ?? [] })).ToArray();
            var draft = MaterializedLibraryProjectionBuilder.Build(library.Id, candidates, config)
                .Titles.Where(t => t.IsOwned).Select(t => t.TitleId).ToHashSet();
            foreach (var t in candidates)
            {
                int id = t.TitleId;
                var origins = members.Where(i => i.TitleId == id).Select(i => new SelectionOrigin(
                    IdCoder.Encode(i.CollectionId), !i.FollowsRule,
                    rules.TryGetValue(i.CollectionId, out var saved) && !saved.Skipped.Contains(id)
                        ? saved.Filters.Where(f => f.Matches(t with { CatalogGenre = genre })).Select(Label).ToArray()
                        : [])).ToArray();
                var parents = config.Inputs().Select(i =>
                {
                    bool match = t.MatchedInputs.Contains(i) || t.SourceMemberId == i.LibraryId && config.SourceMode == i.Mode;
                    return $"{names[i.LibraryId]} · {i.Role} · {i.Mode} · {(match ? "matched" : "outside")}";
                }).ToArray();
                var reason = draft.Contains(id) ? null :
                    MaterializedLibraryProjectionBuilder.GetExclusionReason(t, config) ?? "MissingRom";
                result[id] = new(MaterializedLibraryProjectionBuilder.IsSelected(t, config), keys[id], false, origins,
                    parents, config.TitleSelectionMode == Mode.Rules || config.IncludeMatchingGames &&
                    MaterializedLibraryProjectionBuilder.MatchesRule(t, config with { CatalogRules = CatalogRuleSet.Empty }),
                    reason, MaterializedLibraryProjectionBuilder.AudienceBlocks(t, config).ToArray(), config.IncludeAllTrackedGames && t.IsTracked);
            }
        }
        return result;
    }
}
