using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Romd.Application.Common.Pagination;
using Romd.Domain.Libraries;
using CollectionRulePreview = Romd.Contracts.Management.Libraries.CollectionRulePreview;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private sealed record ResolvedChanges(SelectionWrite Write, HashSet<int> Matches, HashSet<int> Additions,
        HashSet<int> Removals, int[] Selected, Dictionary<int, string> Actions, int SavedSkips,
        CollectionRulePreview? Preview, SourcePlan? Source = null);

    // The same resolution drives the tray, the audience comparison and the locked write.
    // Only filters are saved for libraries. Collection membership is an ordered, reviewed snapshot.
    private async Task<ErrorOr<ResolvedChanges>> ResolveChangesAsync(SelectionInput input, PickDestination destination,
        string observation, CancellationToken ct)
    {
        if (input.Source is { } source)
            return await ResolveSourceAsync(input, source, destination, observation, ct);
        var prior = destination.Rules;
        var filters = prior.Filters;
        var keys = filters.Select(destination.RuleKey).ToList();
        // Allocate once per proposed creation. A repeated review and locked apply
        // must yield the same keys, even for groups that have no matches.
        string NewKey(CatalogFilter filter) =>
            KeysetCursor.Fingerprint("collection-rule.v2", input.TargetId, input.Revision, filter);
        if (input.ReplaceGroups is { } replacement)
        {
            if (replacement.Any(g => g.Key is not null && !keys.Contains(g.Key)))
                return SelectionInput.Changed();
            filters = [.. replacement.Select(g => g.Filter)];
            keys = replacement.Select(g => g.Key ?? NewKey(g.Filter)).ToList();
        }
        if (input.StopKey is not null)
        {
            var stopped = filters.SingleOrDefault(f => destination.RuleKey(f) == input.StopKey);
            if (stopped is null)
                return SelectionInput.Changed();
            filters = filters.Remove(stopped);
            keys.Remove(input.StopKey);
        }

        var behavior = input.Behavior ?? destination.Behavior;
        if (input.Behavior is not null && input.Behavior == destination.Behavior)
            return SelectionInput.Changed();
        if (behavior == "Smart" && filters.Count == 0)
            return Error.Validation("Selection.SmartRuleRequired", "Keep a rule or switch to Curated and keep these games as handpicks.");

        var picked = destination.Picked;
        var blocked = destination.Blocked;
        var automatic = destination.Automatic.ToHashSet();
        // A title can have both a rule skip and a library exclusion. Check both independently.
        if (input.Add.Intersect(picked).Any() || input.Add.Any(automatic.Contains) ||
            input.Add.Except(input.Restore).Any(prior.Skipped.Contains) ||
            input.Add.Except(input.ClearExclusion).Intersect(destination.Excluded).Any() ||
            input.Remove.Except(picked).Any() || input.Skip.Except(automatic).Any() ||
            input.Pin.Except(automatic).Any() || input.Restore.Except(prior.Skipped).Any() ||
            input.Release.Except(picked).Any() || input.Release.Intersect(automatic).Any() ||
            input.Exclude.Intersect(destination.Excluded).Any() || input.ClearExclusion.Except(destination.Excluded).Any() ||
            input.Sync && prior.Filters.Count == 0 && input.ReplaceGroups is null)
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
            keys.Add(NewKey(rule));
            followed.UnionWith(ids);
        }

        var reviewRules = input.IsCollection && (input.Sync || input.StopKey is not null || input.Behavior is not null);
        bool freeze = input.Behavior == "Curated" && filters.Count == 0;
        int[] pins = freeze ? destination.Automatic : input.Pin;
        var current = new HashSet<int>();
        var counts = new List<int>();
        foreach (var filter in filters)
        {
            if (!destination.Matches.TryGetValue(filter, out var ids))
            {
                // Picker captures already resolved their incoming titles. Only a rule
                // review needs every match, including overlaps, pins and saved skips.
                if (!reviewRules && input.Restore.Length == 0 && !input.Sync && input.StopKey is null)
                    continue;
                ids = await FilteredTitles(null, filter.PlatformId, filter.Genre, filter.LocalFilesOnly)
                    .Select(t => t.Id).ToArrayAsync(ct);
            }
            counts.Add(ids.Length);
            current.UnionWith(ids);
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
        var rules = new CatalogRuleSet(filters, skips)
        {
            RuleKeys = input.IsCollection && filters.Count > 0 ? [.. keys] : null
        };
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
            // Stopping one group must not silently accept pending departures
            // from unrelated rules. Removing the last rule resolves every follower.
            var departing = automatic.Except(current).Except(input.Pin);
            if (input.IsCollection && !input.Sync && filters.Count > 0)
                departing = departing.Intersect(destination.CurrentMatches());
            removals.UnionWith(departing);
        }
        // An unpinned match stays at its current position. Other handpicks leave
        // the collection. A library can still include a released pick via a source.
        if (input.IsCollection)
            removals.UnionWith(input.Release.Except(current).Union(input.Release.Intersect(skips)));
        var selected = additions.Union(removals).Union(input.Pin).Union(input.Restore)
            .Union(input.Release).Union(input.Exclude).Union(input.ClearExclusion).ToArray();
        if (input.Review && selected.Length == 0 && input.Behavior is null &&
            !(behavior == "Smart" && input.Sync) && prior.Filters.SequenceEqual(filters) && skips.SetEquals(prior.Skipped))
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
            followed.Order().ToArray(), pins, rules, input.Release, input.Exclude, input.ClearExclusion, behavior);
        var preview = reviewRules ? new CollectionRulePreview(picked.Length + additions.Count - removals.Count,
            current.Count, counts.Sum() - current.Count, current.Count(skips.Contains), counts,
            additions.Count, removals.Count, behavior, freeze ? pins.Length : 0) : null;
        return new ResolvedChanges(write, matches, additions, removals, selected, actions,
            skips.Except(prior.Skipped).Count, preview);
    }
}
