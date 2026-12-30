using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Romd.Application.Common.Pagination;
using Romd.Domain.Libraries;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private sealed record ResolvedChanges(SelectionWrite Write, HashSet<int> Matches, HashSet<int> Additions,
        HashSet<int> Removals, int[] Selected, Dictionary<int, string> Actions, int SavedSkips);

    // The same resolution drives the tray, the audience comparison and the locked write.
    // Only filters are saved for libraries. Collection membership is an ordered, reviewed snapshot.
    private async Task<ErrorOr<ResolvedChanges>> ResolveChangesAsync(SelectionInput input, PickDestination destination,
        string observation, CancellationToken ct)
    {
        var prior = destination.Rules;
        var filters = prior.Filters;
        if (input.StopKey is not null)
        {
            var stopped = filters.SingleOrDefault(f => PickDestination.RuleKey(f) == input.StopKey);
            if (stopped is null)
                return SelectionInput.Changed();
            filters = filters.Remove(stopped);
        }

        var picked = destination.Picked;
        var blocked = destination.Blocked;
        var automatic = destination.Automatic.ToHashSet();
        if (input.Add.Intersect(picked).Any() || input.Add.Intersect(blocked).Any() ||
            input.Remove.Except(picked).Any() || input.Skip.Except(automatic).Any() ||
            input.Pin.Except(automatic).Any() || input.Restore.Except(prior.Skipped).Any() ||
            input.Release.Except(picked).Any() || input.Release.Intersect(automatic).Any() ||
            input.Exclude.Intersect(destination.Excluded).Any() || input.ClearExclusion.Except(destination.Excluded).Any() ||
            input.Sync && prior.Filters.Count == 0)
            return SelectionInput.Changed();

        if (input.IsCollection && input.Release.Length > 0 && await context.CollectionItems.AnyAsync(i =>
                i.CollectionId == input.TargetId && input.Release.Contains(i.TitleId) && i.Note != null, ct))
            return Error.Conflict("Selection.HasNote", "Remove the item note in Build before releasing a handpick.");

        var matches = new HashSet<int>();
        var followed = new HashSet<int>();
        foreach (var filter in input.Filters)
        {
            var ids = await FilteredTitles(filter.Query, filter.SystemId, filter.Genre, filter.LocalFilesOnly)
                .Where(t => !picked.Contains(t.Id) && !blocked.Contains(t.Id))
                .Select(t => t.Id).ToArrayAsync(ct);
            if (CaptureKey(input.TargetId, input.IsCollection, observation, filter.Query, filter.SystemId,
                    filter.Genre, filter.LocalFilesOnly, ids.Length) != filter.MatchKey)
                return Error.Conflict("Selection.FilterChanged", "Catalog matches changed. Clear the selection and choose the filters again.");
            matches.UnionWith(ids);
            if (!filter.KeepUpdated)
                continue;
            if (destination.Library?.Configuration.TitleSelectionMode == LibraryTitleSelectionMode.Rules)
                return Error.Validation("Selection.LegacyRules", "Use the library builder to combine new catalog rules with legacy rules.");
            var rule = new CatalogFilter(filter.SystemId, filter.Genre, filter.LocalFilesOnly);
            if (filters.Contains(rule) || filters.Count >= CatalogRuleSet.Limit)
                return Error.Validation("Selection.DuplicateRule", "Choose up to 32 distinct catalog rules.");
            filters = filters.Add(rule);
            followed.UnionWith(ids);
        }

        var current = destination.Matches.Where(pair => filters.Contains(pair.Key))
            .SelectMany(pair => pair.Value).ToHashSet();
        // A newly followed filter can retain an automatic item or match a restored exception.
        if (input.Sync || input.StopKey is not null || input.Restore.Length != 0)
        {
            var candidates = destination.Automatic.Concat(input.Restore).ToArray();
            foreach (var filter in filters.Except(prior.Filters))
            {
                var retained = await FilteredTitles(null, filter.PlatformId, filter.Genre, filter.LocalFilesOnly)
                    .Where(t => candidates.Contains(t.Id)).Select(t => t.Id).ToArrayAsync(ct);
                current.UnionWith(retained);
            }
        }
        if (input.Sync)
        {
            var incoming = current.Except(picked).Except(blocked).ToArray();
            matches.UnionWith(incoming);
            followed.UnionWith(incoming);
        }
        if (input.Except.Except(matches).Any())
            return SelectionInput.Changed();

        var skips = prior.Skipped.Except(input.Restore).Union(input.Skip).Union(input.Except.Where(followed.Contains));
        var rules = new CatalogRuleSet(filters, skips);
        var additions = matches.Union(input.Add).Except(input.Except).ToHashSet();
        var restored = input.Restore.Where(current.Contains).Except(picked).Except(destination.Excluded).ToArray();
        additions.UnionWith(restored);
        followed.UnionWith(restored);
        // A manual pick survives a match disappearing, even if a later filter included it.
        followed.IntersectWith(additions);
        followed.ExceptWith(input.Add);

        var removals = input.Remove.Union(input.Skip).ToHashSet();
        if (input.Sync || input.StopKey is not null)
        {
            removals.UnionWith(automatic.Except(current).Except(input.Pin));
        }
        // An unpinned match stays at its current position. Other handpicks leave
        // the collection. A library can still include a released pick via a source.
        if (input.IsCollection)
            removals.UnionWith(input.Release.Except(current).Union(input.Release.Intersect(skips)));
        var selected = additions.Union(removals).Union(input.Pin).Union(input.Restore)
            .Union(input.Release).Union(input.Exclude).Union(input.ClearExclusion).ToArray();
        if (input.Review && selected.Length == 0 && prior.Filters.SequenceEqual(filters) && skips.SetEquals(prior.Skipped))
            return Error.Validation("Selection.Empty", "Select games or a new rule to review.");

        var actions = new Dictionary<int, string>();
        foreach (int id in followed)
            actions[id] = "Automatic";
        foreach (int id in removals.Where(automatic.Contains))
            actions[id] = "Leaving";
        foreach (int id in input.Skip)
            actions[id] = "Skip";
        foreach (int id in input.Pin)
            actions[id] = "Pin";
        foreach (int id in input.Restore)
            actions[id] = "Restore";
        foreach (int id in input.Release)
            actions[id] = current.Contains(id) && !skips.Contains(id) ? "Unpin" : "RemovePick";
        foreach (int id in input.Exclude)
            actions[id] = picked.Contains(id) ? "ExcludePick" : "Exclude";
        foreach (int id in input.ClearExclusion)
            actions[id] = "ClearExclusion";
        var write = new SelectionWrite(additions.Order().ToArray(), removals.Order().ToArray(),
            followed.Order().ToArray(), input.Pin, rules, input.Release, input.Exclude, input.ClearExclusion);
        return new ResolvedChanges(write, matches, additions, removals, selected, actions, skips.Except(prior.Skipped).Count);
    }
}
