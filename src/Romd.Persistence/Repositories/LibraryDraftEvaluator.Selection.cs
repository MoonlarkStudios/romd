using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Application.Common.Systems;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Libraries;
using Romd.Persistence.Queries;
using Library = Romd.Domain.Libraries.Library;
using LibrarySourceMode = Romd.Domain.Libraries.LibrarySourceMode;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private const int ReviewPageSize = 8;

    // Keep the selection as filter captures plus explicit deltas in the browser. Only IDs
    // cross batches here. Artwork and system metadata are hydrated for the review page alone.
    public async Task<ErrorOr<SelectionPlan>> PlanSelectionAsync(SelectionInput input, CancellationToken ct)
    {
        var result = await DestinationAsync(input.TargetId, input.IsCollection, ct);
        if (result.IsError)
            return result.Errors;
        var destination = result.Value;
        if (destination.Revision != input.Revision)
            return SelectionInput.Changed();
        var versions = await BrowseVersionsAsync(ct);
        var observation = KeysetCursor.Fingerprint(destination.Revision, versions);
        var picked = destination.Picked;
        var excluded = destination.Excluded;
        var matches = new HashSet<int>();
        foreach (var filter in input.Filters)
        {
            var ids = await FilteredTitles(filter.Query, filter.SystemId, filter.Genre, filter.LocalFilesOnly)
                .Where(t => !picked.Contains(t.Id) && !excluded.Contains(t.Id))
                .Select(t => t.Id).ToArrayAsync(ct);
            if (CaptureKey(input.TargetId, input.IsCollection, observation, filter.Query, filter.SystemId,
                    filter.Genre, filter.LocalFilesOnly, ids.Length) != filter.MatchKey)
                return Error.Conflict("Selection.FilterChanged", "Catalog matches changed. Clear the selection and choose the filters again.");
            matches.UnionWith(ids);
        }

        if (input.Add.Intersect(picked).Any() || input.Add.Intersect(excluded).Any() ||
            input.Remove.Except(picked).Any() || input.Except.Except(matches).Any())
            return SelectionInput.Changed();
        var visible = input.Visible.Where(matches.Contains).Select(IdCoder.Encode).ToArray();
        var additions = matches.Union(input.Add).Except(input.Except).ToHashSet();
        var selected = additions.Concat(input.Remove).ToArray();
        if (!input.Review)
            return new SelectionPlan(new(additions.Count, input.Remove.Length, input.Except.Length, visible, [],
                new Page<GameSelectionItem> { Items = [], HasNextPage = false }, null), [], []);

        if (selected.Length == 0)
            return Error.Validation("Selection.Empty", "Select games to review.");
        var ordered = await context.Titles.Where(t => selected.Contains(t.Id))
            .OrderBy(t => t.Name).ThenBy(t => t.Id).Select(t => t.Id).ToArrayAsync(ct);
        if (ordered.Length != selected.Length)
            return SelectionInput.Changed();
        var add = ordered.Where(additions.Contains).ToArray();
        var audiences = new List<GameSelectionAudience>();
        var signatures = new List<string>();
        Dictionary<int, string>? reasons = null;
        var targets = await AffectedAudiencesAsync(input, destination, ct);
        if (targets.Any(t => t.Source))
        {
            var dirty = (await catalog.GetPlatformIdsNeedingRebuildAsync(ct)).ToArray();
            if (dirty.Length > 0 && await context.Titles.AnyAsync(t => selected.Contains(t.Id) && dirty.Contains(t.PlatformId), ct))
                return LibraryErrors.MaterializationInputsChanging();
        }
        foreach (var (library, shelf, source) in targets)
        {
            var impact = await SelectionImpactAsync(library, input, ordered, add, shelf, source, ct);
            if (impact.IsError)
                return impact.Errors;
            audiences.Add(impact.Value.Audience);
            signatures.Add(impact.Value.Signature);
            if (input.AudienceId == library.Id || input.AudienceId is null && !input.IsCollection)
                reasons = impact.Value.Reasons;
        }
        if (input.AudienceId.HasValue && reasons is null ||
            input.Outcome is not null && reasons?.ContainsValue(input.Outcome) != true)
            return SelectionInput.Changed();

        // Recompute this receipt at apply, including per-game outcomes, not just aggregate counts.
        var key = KeysetCursor.Fingerprint("review.v1", input.ActorId, input.TargetId, input.IsCollection,
            observation, destination.Name, picked, excluded, input.Filters, input.Add, input.Remove, input.Except,
            ordered, signatures);
        var fingerprint = KeysetCursor.Fingerprint(key, input.AudienceId, input.Outcome);
        var cursor = KeysetCursor.Decode<IntegerPosition>(input.Cursor, fingerprint, p => p.IsValid);
        if (cursor.IsError)
            return cursor.Errors;
        var detail = input.Outcome is null ? ordered : ordered.Where(id => reasons![id] == input.Outcome).ToArray();
        int start = 0;
        if (cursor.Value is { } after)
        {
            start = Array.IndexOf(detail, after.Id) + 1;
            if (start == 0)
                return SelectionInput.Changed();
        }
        var pageIds = detail.Skip(start).Take(ReviewPageSize).ToArray();
        bool more = start + pageIds.Length < detail.Length;
        var rows = await context.Titles.Where(t => pageIds.Contains(t.Id))
            .Select(t => new { t.Id, t.Name, t.PlatformId }).ToDictionaryAsync(t => t.Id, ct);
        if (rows.Count != pageIds.Length)
            return SelectionInput.Changed();
        var systems = await new SystemSummaryReader(context).ReadAsync(rows.Values.Select(t => t.PlatformId), ct);
        var covers = await new ArtworkReader(context).ResolvePosterUrlsAsync(pageIds, ct);
        var page = new Page<GameSelectionItem>
        {
            Items = pageIds.Select(id => new GameSelectionItem(IdCoder.Encode(id), rows[id].Name,
                systems[rows[id].PlatformId].ToContract(), covers.GetValueOrDefault(id),
                !additions.Contains(id), matches.Contains(id), reasons?.GetValueOrDefault(id))).ToArray(),
            HasNextPage = more,
            NextCursor = more ? KeysetCursor.Encode(new IntegerPosition(pageIds[^1]), fingerprint) : null
        };
        return new SelectionPlan(new(add.Length, input.Remove.Length, input.Except.Length, visible, audiences, page, key),
            add, input.Remove);
    }

    private async Task<List<(Library Library, bool Shelf, bool Source)>> AffectedAudiencesAsync(
        SelectionInput input, PickDestination destination, CancellationToken ct)
    {
        if (destination.Library is { } target)
            return [(target, false, true)];

        var shelves = (await context.LibraryCollections.Where(s => s.CollectionId == input.TargetId)
            .Select(s => s.LibraryId).ToArrayAsync(ct)).ToHashSet();
        var all = await libraries.GetAllAsync(ct);
        var sources = (await context.LibraryCollectionSources.Where(s => s.CollectionId == input.TargetId)
            .Select(s => s.LibraryId).ToArrayAsync(ct)).ToHashSet();
        // Published edges stop propagation until the parent is published.
        int previous;
        do
        {
            previous = sources.Count;
            foreach (var library in all)
                if (library.Configuration.Inputs().Any(i => i.Mode == LibrarySourceMode.LiveRules && sources.Contains(i.LibraryId)))
                    sources.Add(library.Id);
        } while (previous != sources.Count);
        return all.Where(l => sources.Contains(l.Id) || shelves.Contains(l.Id)).OrderBy(l => l.Id)
            .Select(l => (l, shelves.Contains(l.Id), sources.Contains(l.Id))).ToList();
    }

    private static GameSelectionOutcome[] OutcomeGroups(Dictionary<int, string> reasons) =>
        reasons.Values.GroupBy(r => r).OrderBy(g => g.Key, StringComparer.Ordinal)
            .Select(g => new GameSelectionOutcome(g.Key, g.Count())).ToArray();

    private sealed record SelectionImpact(GameSelectionAudience Audience, Dictionary<int, string> Reasons, string Signature);

    private async Task<ErrorOr<SelectionImpact>> SelectionImpactAsync(Library library, SelectionInput input,
        int[] selected, int[] add, bool shelf, bool source, CancellationToken ct)
    {
        if (!library.HasValidConfiguration)
            return Error.Conflict("Selection.InvalidAudience", $"Repair the settings for {library.Name} before saving.");
        var live = (await PublishedTitles(library).Where(t => selected.Contains(t.TitleId))
            .Select(t => t.TitleId).ToArrayAsync(ct)).ToHashSet();
        if (!source)
        {
            // A placement never grants access. Its immediate effect depends only on
            // published owned titles, even if the saved draft has since changed.
            var placement = selected.ToDictionary(id => id, id => live.Contains(id) ? "OnShelf" : "OutsideLive");
            var summary = new GameSelectionAudience(IdCoder.Encode(library.Id), library.Name, true, live.Count, false,
                0, 0, 0, 0, OutcomeGroups(placement), null);
            return new SelectionImpact(summary, placement,
                KeysetCursor.Fingerprint(summary, library.MaterializationGeneration, live.Order()));
        }
        var saved = library.Configuration;
        var proposed = input.IsCollection ? saved : saved with
        {
            IncludeTitleIds = [.. saved.IncludeTitleIds.Except(input.Remove), .. add]
        };
        var plan = await LibrarySourcePlan.ResolveAsync(context, library.Id, saved, ct);
        if (plan is null)
            return LibraryErrors.SourceUnavailable();
        var change = input.IsCollection ? new CollectionChange(input.TargetId, add, true) : null;
        var reasons = new Dictionary<int, string>();
        int gains = 0, losses = 0, gainsVsLive = 0, lossesVsLive = 0;
        var before = new HashSet<int>();
        await foreach (var batch in ReadPreviewBatchesAsync(saved, proposed, plan, plan, false, change, ct, selected))
        {
            var games = await dataProvider.GetPreviewGamesAsync(batch.Select(r => r.Id).ToArray(), ct);
            var facts = batch.Select(t => t.Metadata with { Candidates = games.GetValueOrDefault(t.Id) ?? [] }).ToArray();
            var current = facts.Select(t => plan.Apply(t)).ToArray();
            var next = change is null ? current : facts.Select(t => plan.Apply(ChangeMembership(t, change))).ToArray();
            before.UnionWith(MaterializedLibraryProjectionBuilder.Build(library.Id, current, saved)
                .Titles.Where(t => t.IsOwned).Select(t => t.TitleId));
            var after = MaterializedLibraryProjectionBuilder.Build(library.Id, next, proposed)
                .Titles.Where(t => t.IsOwned).Select(t => t.TitleId).ToHashSet();
            foreach (var title in next)
            {
                int id = title.TitleId;
                bool was = before.Contains(id), now = after.Contains(id), published = live.Contains(id);
                if (now && !was)
                    gains++;
                if (!now && was)
                    losses++;
                if (now && !published)
                    gainsVsLive++;
                if (!now && published)
                    lossesVsLive++;
                reasons[id] = now
                    ? was ? "AlreadyIncluded" : "NewlyIncluded"
                    : MaterializedLibraryProjectionBuilder.GetExclusionReason(title, proposed) ?? "MissingRom";
            }
        }
        if (reasons.Count != selected.Length)
            return SelectionInput.Changed();
        var audience = new GameSelectionAudience(IdCoder.Encode(library.Id), library.Name, shelf,
            shelf ? live.Count : 0, source, gains, losses, gainsVsLive, lossesVsLive, OutcomeGroups(reasons),
            saved.ContentRatingPolicy.ToContract());
        var signature = KeysetCursor.Fingerprint(audience, library.MaterializationRevision, library.MaterializationGeneration,
            plan.Inputs, live.Order(), before.Order(), reasons.OrderBy(r => r.Key));
        return new SelectionImpact(audience, reasons, signature);
    }
}
