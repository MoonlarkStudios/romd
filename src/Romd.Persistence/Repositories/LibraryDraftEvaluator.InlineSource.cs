using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Domain.Libraries;
using Romd.Persistence.Entities;
using LibrarySourcePreview = Romd.Contracts.Management.Libraries.LibrarySourcePreview;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    // The picker observes available titles. A reusable source must match the whole catalog,
    // even when this library already owns a pick or locally excludes a matching title.
    private async Task<ErrorOr<ResolvedChanges>> ResolveSourceAsync(SelectionInput input, SourceInput source,
        PickDestination destination, string observation, CancellationToken ct)
    {
        var config = destination.Library?.Configuration;
        if (config?.TitleSelectionMode != LibraryTitleSelectionMode.Builder)
            return Error.Validation("Selection.BuilderRequired", "Review conversion to the library builder before adding a collection.");
        int[] linked = config.CollectionInputs();
        if (linked.Length >= 500 || source.CollectionId is int existingId && linked.Contains(existingId))
            return Error.Conflict("Selection.SourceInUse", "Choose an unused collection. Each library can use up to 500 collections.");

        var blocked = destination.Blocked.ToHashSet();
        var picked = destination.Picked.ToHashSet();
        if (input.Add.Any(id => picked.Contains(id) || blocked.Contains(id)) || input.Remove.Any(id => !picked.Contains(id)))
            return SelectionInput.Changed();

        bool activating = source is { CollectionId: null, Behavior: "Smart" };
        string? version = activating ? await SmartCollectionState.VersionAsync(context, ct) : null;
        var groups = new List<CatalogFilter>();
        var followed = new HashSet<int>();
        var once = new HashSet<int>();
        foreach (var filter in input.Filters)
        {
            var ids = await FilteredTitles(filter.Query, filter.SystemId, filter.Genre, filter.LocalFilesOnly)
                .Select(t => t.Id).ToArrayAsync(ct);
            var available = ids.Where(id => !picked.Contains(id) && !blocked.Contains(id)).ToArray();
            if (CaptureKey(input.TargetId, false, observation, filter.Query, filter.SystemId, filter.Genre,
                    filter.LocalFilesOnly, available.Length) != filter.MatchKey)
                return Error.Conflict("Selection.FilterChanged", "Catalog matches changed. Select the filters again.");
            if (!filter.KeepUpdated)
            {
                once.UnionWith(available);
                continue;
            }
            groups.Add(new CatalogFilter(filter.SystemId, filter.Genre, filter.LocalFilesOnly));
            followed.UnionWith(ids);
        }
        if (input.Except.Any(id => !followed.Contains(id) && !once.Contains(id)))
            return SelectionInput.Changed();

        var rules = new CatalogRuleSet([.. groups], [.. input.Except.Where(followed.Contains)]);
        if (!rules.IsValid() || groups.Count == 0)
            return Error.Validation("Selection.DuplicateRule", "Choose distinct filters for the collection.");
        if (activating)
        {
            var dirty = await catalog.GetPlatformIdsNeedingRebuildAsync(ct);
            if (dirty.Count > 0 && groups.Any(f => f.PlatformId is null || dirty.Contains(f.PlatformId.Value)))
                return Romd.Admin.Application.Libraries.LibraryErrors.MaterializationInputsChanging();
        }

        var desired = followed.Except(rules.Skipped).ToHashSet();
        var members = desired;
        var actualRules = rules;
        var behavior = source.Behavior;
        var name = source.Name!;
        int pinned = 0;
        if (source.CollectionId is int collectionId)
        {
            var row = await context.Collections.Where(c => c.Id == collectionId)
                .Select(c => new { c.Name, c.Behavior, c.MembershipRevision, c.CatalogRulesJson }).SingleOrDefaultAsync(ct);
            if (row is null)
                return CollectionErrors.NotFound();
            var items = await context.CollectionItems.Where(i => i.CollectionId == collectionId)
                .OrderBy(i => i.TitleId).Select(i => new { i.TitleId, i.FollowsRule }).ToArrayAsync(ct);
            members = items.Select(i => i.TitleId).ToHashSet();
            pinned = items.Count(i => !i.FollowsRule);
            actualRules = CollectionEntity.ReadRules(row.CatalogRulesJson);
            name = row.Name;
            behavior = row.Behavior.ToString();
            version = KeysetCursor.Fingerprint(row.MembershipRevision, items, actualRules);
        }

        var local = once.Except(input.Except).Union(input.Add).ToHashSet();
        var removals = input.Remove.ToHashSet();
        var summary = new LibrarySourcePreview(name, behavior, source.CollectionId is int id ? IdCoder.Encode(id) : null,
            members.Count, actualRules.Skipped.Count, pinned, local.Count, members.Except(desired).Count(),
            desired.Except(members).Count(), rules.Skipped.SymmetricExcept(actualRules.Skipped).Count,
            groups.ToHashSet().SetEquals(actualRules.Filters), behavior == source.Behavior);
        var plan = new SourcePlan(summary, members.Order().ToArray(), rules, version);
        var write = new SelectionWrite(local.Order().ToArray(), input.Remove, [], [], destination.Rules, [], [], []);
        var selected = members.Union(local).Union(removals).ToArray();
        var actions = members.ToDictionary(game => game, game => local.Contains(game) ? "SourceAndPick" :
            removals.Contains(game) ? "SourceAndRelease" : "Source");
        return new ResolvedChanges(write, followed.Union(once).ToHashSet(), local, removals, selected, actions, 0, null, plan);
    }
}
