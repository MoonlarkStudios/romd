using System.Security.Cryptography;
using System.Text.Json;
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
using LibraryTitleSelectionMode = Romd.Domain.Libraries.LibraryTitleSelectionMode;
using LibrarySourceMode = Romd.Domain.Libraries.LibrarySourceMode;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private const int ReviewPageSize = 8;

    // Keep the selection as filter captures plus explicit deltas in the browser. Only IDs
    // cross batches here. Artwork and system metadata are hydrated for the review page alone.
    public async Task<ErrorOr<SelectionPlan>> PlanSelectionAsync(SelectionInput input, CancellationToken ct)
    {
        // Capture before evaluating so a racing import can never mark an old set current.
        var smartVersion = input.IsCollection && input.Sync ? await SmartCollectionState.VersionAsync(context, ct) : null;
        LiveBatch? live = null;
        if (input.Catalog?.Live is { } liveSource)
        {
            var batchResult = await ResolveLiveBatchAsync(input, liveSource, ct);
            if (batchResult.IsError)
                return batchResult.Errors;
            live = batchResult.Value;
            input = live.Input;
        }
        ErrorOr<PickDestination> result = input.Catalog?.Create is { } create
            ? new PickDestination(create.Name.Trim(), input.Revision, [], [], null, CatalogRuleSet.Empty, [], [], create.Behavior)
            : await DestinationAsync(input.TargetId, input.IsCollection, ct);
        if (result.IsError)
            return result.Errors;
        var destination = result.Value;
        if (input.Catalog is null && destination.Revision != input.Revision)
            return SelectionInput.Changed();
        if (destination.Library?.Configuration.TitleSelectionMode == LibraryTitleSelectionMode.Builder &&
            input.Filters.Any(filter => input.Source is null || !filter.KeepUpdated))
            return Error.Validation("Selection.CollectionRequired", "Add all matching games to a collection. Choose individual games for a library exception.");
        Library? sourceLibrary = null;
        if (input.Catalog?.Handpicks is { } picks)
        {
            sourceLibrary = await libraries.GetByIdAsync(input.TargetId, ct);
            if (sourceLibrary is null || !sourceLibrary.HasValidConfiguration ||
                sourceLibrary.MaterializationRevision.ToString() != picks.Version)
                return SelectionInput.Changed();
            var config = sourceLibrary.Configuration;
            if (input.Add.Except(config.IncludeTitleIds).Any())
                return SelectionInput.Changed();
            if (input.Add.Length == 0)
                input = input with { Add = config.IncludeTitleIds.ToArray() };
        }
        var versions = await BrowseVersionsAsync(ct);
        var observation = destination.Observation(versions);
        var resolution = input.Catalog is null
            ? await ResolveChangesAsync(input, destination, observation, ct)
            : await ResolveCatalogAsync(input, destination, ct);
        if (resolution.IsError)
            return resolution.Errors;
        var changes = resolution.Value;
        var write = changes.Write.Behavior == "Smart" && input.Sync
            ? changes.Write with { SmartObservation = smartVersion } : changes.Write;
        if (write.SmartObservation is not null)
        {
            var dirty = await catalog.GetPlatformIdsNeedingRebuildAsync(ct);
            if (dirty.Count > 0 && write.Rules.Filters.Any(f => f.PlatformId is null || dirty.Contains(f.PlatformId.Value)))
                return LibraryErrors.MaterializationInputsChanging();
        }
        int[] selected = changes.Selected;
        var visible = input.Visible.Where(changes.Matches.Contains).Select(IdCoder.Encode).ToArray();
        if (!input.Review)
            return new SelectionPlan(new(write.Add.Length, write.Remove.Length, input.Except.Length, visible, [],
                new Page<GameSelectionItem> { Items = [], HasNextPage = false }, null, changes.SavedSkips,
                input.Pin.Length, input.Restore.Length, changes.Preview, changes.Source?.Preview), write, changes.Source);

        // Live handpicks keep the original basket order, including restored positions.
        var ordered = live is not null && input.Follow is null ? selected :
            await context.Titles.Where(t => selected.Contains(t.Id))
                .OrderBy(t => t.Name).ThenBy(t => t.Id).Select(t => t.Id).ToArrayAsync(ct);
        if (ordered.Length != selected.Length)
            return SelectionInput.Changed();
        write = write with { Add = ordered.Where(changes.Additions.Contains).ToArray() };
        var sourcePlan = changes.Source;
        if (sourcePlan is not null)
        {
            var members = sourcePlan.Members.ToHashSet();
            sourcePlan = sourcePlan with { Members = ordered.Where(members.Contains).ToArray() };
        }
        // Keep departures in shelf order. Arrivals follow them in their exact append order.
        if (changes.Preview is not null)
        {
            var retained = ordered.Where(id => !changes.Additions.Contains(id) && !changes.Removals.Contains(id));
            ordered = [.. destination.Picked.Where(changes.Removals.Contains), .. write.Add, .. retained];
        }
        var audiences = new List<GameSelectionAudience>();
        var signatures = new List<string>();
        Dictionary<int, string>? reasons = null;
        var targets = await AffectedAudiencesAsync(input, destination, ct);
        var impacted = input.Catalog is null ? ordered : write.Add;
        if (sourceLibrary is not null)
            targets.Add((sourceLibrary, false, true));
        if (targets.Count > 0)
        {
            var dirty = (await catalog.GetPlatformIdsNeedingRebuildAsync(ct)).ToArray();
            if (dirty.Length > 0 && await context.Titles.AnyAsync(t => impacted.Contains(t.Id) && dirty.Contains(t.PlatformId), ct))
                return LibraryErrors.MaterializationInputsChanging();
        }
        foreach (var (library, shelf, source) in targets)
        {
            // Copying titles never transfers the allowance or changes the library's draft.
            var impact = sourceLibrary is null
                ? await SelectionImpactAsync(library, input, impacted, write, shelf, source, sourcePlan, ct)
                : await SelectionImpactAsync(library, input with { IsCollection = false }, impacted,
                    write with { Add = [], Rules = library.Configuration.CatalogRules }, false, true, null, ct);
            if (impact.IsError)
                return impact.Errors;
            audiences.Add(impact.Value.Audience);
            signatures.Add(impact.Value.Signature);
            if (input.AudienceId == library.Id || input.AudienceId is null && (!input.IsCollection || sourceLibrary is not null))
                reasons = impact.Value.Reasons;
        }
        if (input.AudienceId.HasValue && reasons is null ||
            input.Outcome is not null && reasons?.ContainsValue(input.Outcome) != true)
            return SelectionInput.Changed();

        // Recompute this receipt at apply, including per-game outcomes, not just aggregate counts.
        var notes = input.IsCollection && input.Catalog?.Create is null
            ? await NoteObservationAsync(input.TargetId, ct)
            : null;
        var key = KeysetCursor.Fingerprint("review.v4", input.ActorId, input.TargetId, input.IsCollection, notes,
            observation, destination.Name, destination.Picked, destination.Excluded, destination.Automatic,
            input.Filters, input.Add, input.Remove, input.Except, input.Skip, input.Pin, input.Restore,
            destination.Behavior, destination.Rules, input.ReplaceGroups, input.Behavior, input.StopKey, input.Sync,
            write, ordered, signatures, input.Source, sourcePlan, input.Catalog);
        // The full Catalog review always lists the observed games, including omissions.
        // A skip changes the write receipt but never moves the reader to another page.
        var fingerprint = input.Catalog is { } batch && input.AudienceId is null
            ? KeysetCursor.Fingerprint("catalog.page.v1", input.ActorId, batch with { Except = [] }, observation, ordered)
            : KeysetCursor.Fingerprint(key, input.AudienceId, input.Outcome, input.Direction);
        var cursor = KeysetCursor.Decode<IntegerPosition>(input.Cursor, fingerprint, p => p.IsValid);
        if (cursor.IsError)
            return cursor.Errors;
        var detail = input.Direction switch
        {
            "Arriving" => write.Add,
            "Leaving" => ordered.Where(changes.Removals.Contains).ToArray(),
            _ => input.Outcome is null ? ordered : impacted.Where(id => reasons![id] == input.Outcome).ToArray()
        };
        if (live is not null && input.Follow is not null)
        {
            // Put the wider catalog matches first in review without changing the collection sort.
            detail = detail.Where(id => !live.Excluded.Contains(id)).OrderByDescending(live.Extra.Contains).ToArray();
        }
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
                changes.Removals.Contains(id), changes.Matches.Contains(id), reasons?.GetValueOrDefault(id),
                changes.Actions.GetValueOrDefault(id) ?? (live?.Extra.Contains(id) == true ? "CatalogOnly" : null))).ToArray(),
            HasNextPage = more,
            NextCursor = more ? KeysetCursor.Encode(new IntegerPosition(pageIds[^1]), fingerprint) : null
        };
        return new SelectionPlan(new(write.Add.Length, write.Remove.Length, input.Except.Length, visible, audiences,
            page, input.Catalog is not null && write.Add.Length == 0 ? null : key,
            changes.SavedSkips, input.Pin.Length, input.Restore.Length, changes.Preview, sourcePlan?.Preview,
            input.Catalog is null ? null : CatalogSummary(destination, changes, live)), write, sourcePlan);
    }

    // A changed private note should invalidate a pending collection edit, but
    // must not affect a library publication or expire another audience's Live page.
    private async Task<byte[]> NoteObservationAsync(int collectionId, CancellationToken ct)
    {
        var notes = context.CollectionItems.Where(i => i.CollectionId == collectionId && i.Note != null)
            .OrderBy(i => i.TitleId).Select(i => new { i.TitleId, i.Note });
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        await foreach (var row in notes.AsAsyncEnumerable().WithCancellation(ct))
            hash.AppendData(JsonSerializer.SerializeToUtf8Bytes(row));
        return hash.GetHashAndReset();
    }

    private async Task<List<(Library Library, bool Shelf, bool Source)>> AffectedAudiencesAsync(
        SelectionInput input, PickDestination destination, CancellationToken ct)
    {
        if (input.Catalog?.Create is not null)
            return [];
        if (destination.Library is { } target)
            return [(target, false, true)];

        var shelves = (await context.LibraryCollections.Where(s => s.CollectionId == input.TargetId)
            .Select(s => s.LibraryId).ToArrayAsync(ct)).ToHashSet();
        var all = await libraries.GetAllAsync(ct);
        var sources = (await context.EffectiveLibraryCollectionSources.Where(s => s.CollectionId == input.TargetId)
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
        int[] selected, SelectionWrite write, bool shelf, bool source, SourcePlan? inline, CancellationToken ct)
    {
        if (!library.HasValidConfiguration)
            return Error.Conflict("Selection.InvalidAudience", $"Repair the settings for {library.Name} before saving.");
        var live = (await PublishedTitles(library).Where(t => selected.Contains(t.TitleId))
            .Select(t => t.TitleId).ToArrayAsync(ct)).ToHashSet();
        var entering = write.Add.ToHashSet();
        var leaving = write.Remove.ToHashSet();
        int shelfAdditions = 0, shelfRemovals = 0;
        var saved = library.Configuration;
        var proposed = input.IsCollection ? saved : write.Apply(saved);
        // Project the new edge on this audience only. A new collection has no persisted ID yet.
        var supplied = inline?.Members.ToHashSet();
        var link = new CollectionChange(input.Source?.CollectionId ?? 0, inline?.Members ?? [], true);
        if (inline is not null)
            proposed = proposed with { SourceCollectionIds = [.. proposed.SourceCollectionIds, link.CollectionId] };
        var plan = await LibrarySourcePlan.ResolveAsync(context, library.Id, saved, ct);
        if (plan is null)
            return LibraryErrors.SourceUnavailable();
        // A reviewed refresh can both add and remove. Apply the delta per title.
        var include = new CollectionChange(input.TargetId, write.Add, true);
        var exclude = new CollectionChange(input.TargetId, write.Remove, false);
        var reasons = new Dictionary<int, string>();
        var exceptions = new List<LibraryExceptionReview>();
        int gains = 0, losses = 0, gainsVsLive = 0, lossesVsLive = 0;
        var before = new HashSet<int>();
        await foreach (var batch in ReadPreviewBatchesAsync(saved, proposed, plan, plan, false, null, ct, selected))
        {
            var games = await dataProvider.GetPreviewGamesAsync(batch.Select(r => r.Id).ToArray(), ct);
            var facts = batch.Select(t => t.Metadata with { Candidates = games.GetValueOrDefault(t.Id) ?? [] }).ToArray();
            var current = facts.Select(t => plan.Apply(t)).ToArray();
            var next = !input.IsCollection || !source ? current : facts.Select(t => plan.Apply(ChangeMembership(t,
                entering.Contains(t.TitleId) ? include : leaving.Contains(t.TitleId) ? exclude : null))).ToArray();
            if (supplied is not null)
                next = current.Select(t => supplied.Contains(t.TitleId) ? ChangeMembership(t, link) : t).ToArray();
            before.UnionWith(MaterializedLibraryProjectionBuilder.Build(library.Id, current, saved)
                .Titles.Where(t => t.IsOwned).Select(t => t.TitleId));
            var after = source
                ? MaterializedLibraryProjectionBuilder.Build(library.Id, next, proposed)
                    .Titles.Where(t => t.IsOwned).Select(t => t.TitleId).ToHashSet()
                : before;
            for (int index = 0; index < next.Length; index++)
            {
                var title = next[index];
                int id = title.TitleId;
                if (!input.IsCollection && MaterializedLibraryProjectionBuilder.IsAllowance(id, proposed) &&
                    !MaterializedLibraryProjectionBuilder.IsAllowance(id, saved))
                    exceptions.Add(LibraryExceptionPublication.Describe(batch[index].Name, title, proposed));
                bool was = before.Contains(id), now = after.Contains(id), published = live.Contains(id);
                // The edit affects this draft. A source can grant access to the same
                // game it adds to the shelf; a shelf-only edit cannot grant access.
                if (shelf && entering.Contains(id) && now)
                    shelfAdditions++;
                if (shelf && leaving.Contains(id) && was)
                    shelfRemovals++;
                if (!source)
                {
                    reasons[id] = !now ? "OutsideDraft" : leaving.Contains(id) ? "LeavingShelf" :
                        entering.Contains(id) ? "OnShelf" : "UnchangedShelf";
                    continue;
                }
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
            shelfAdditions, source, gains, losses, gainsVsLive, lossesVsLive, OutcomeGroups(reasons),
            saved.ContentRatingPolicy.ToContract(), shelfRemovals)
        { Exceptions = exceptions };
        var signature = KeysetCursor.Fingerprint(audience, library.MaterializationRevision, library.MaterializationGeneration,
            plan.Inputs, live.Order(), before.Order(), reasons.OrderBy(r => r.Key));
        return new SelectionImpact(audience, reasons, signature);
    }
}
