using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Libraries;
using Romd.Persistence.Queries;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private async Task<ErrorOr<ResolvedChanges>> ResolveCatalogAsync(SelectionInput input,
        PickDestination destination, CancellationToken ct)
    {
        var matched = input.Add.ToHashSet();
        if (matched.Count == 0 || !matched.IsSupersetOf(input.Except))
            return SelectionInput.Changed();

        var create = input.Catalog!.Create;
        var rules = destination.Rules;
        if (input.Follow is { } filter)
        {
            rules = new CatalogRuleSet([filter], [.. input.Except]);
            if (!rules.IsValid() || !matched.SetEquals(await context.MatchingTitles(filter).Select(t => t.Id).ToArrayAsync(ct)))
                return Error.Conflict("Selection.FilterChanged", "This rule no longer matches the captured games. Check all matches again.");
        }

        var automatic = destination.Automatic.ToHashSet();
        var picked = destination.Picked.ToHashSet();
        var blocked = destination.Blocked.ToHashSet();
        var skipped = input.Except.ToHashSet();
        var actions = new Dictionary<int, string>();
        var additions = new HashSet<int>();
        foreach (int id in input.Add)
        {
            if (skipped.Contains(id))
                actions[id] = "Omit";
            else if (automatic.Contains(id))
                actions[id] = "Automatic";
            else if (picked.Contains(id))
                actions[id] = "AlreadyPicked";
            else if (blocked.Contains(id))
                actions[id] = "Blocked";
            else
                additions.Add(id);
        }

        // Append only the net additions. An existing pick, note, rule skip or library exclusion
        // always survives a bulk selection. Changing one of these is a separate deliberate action.
        int[] add = additions.Order().ToArray();
        var write = new SelectionWrite(add, [], input.Follow is null ? [] : add, [], rules, [], [], [],
            create?.Behavior ?? destination.Behavior);
        return new ResolvedChanges(write, matched, additions, [], input.Add, actions,
            input.Follow is null ? 0 : skipped.Count, null);
    }

    private static CatalogSelectionSummary CatalogSummary(PickDestination destination, ResolvedChanges changes, LiveBatch? live) =>
        new(destination.Name, changes.Actions.Values.Count(action => action == "AlreadyPicked"),
            changes.Actions.Values.Count(action => action == "Automatic"),
            changes.Actions.Values.Count(action => action == "Blocked"),
            live is null ? 0 : changes.Additions.Count(live.Extra.Contains));
}
