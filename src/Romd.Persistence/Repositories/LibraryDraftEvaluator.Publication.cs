using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Validation;
using Romd.Contracts.Management.Libraries;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private const int ExampleLimit = 6;

    public async Task<ErrorOr<LibraryPublicationReview>> ReviewPublicationAsync(int libraryId, Guid reviewedRevision, CancellationToken ct)
    {
        var observed = await ObserveAsync(libraryId, reviewedRevision, true, ct);
        if (observed.IsError)
            return observed.Errors;

        var counts = new AudienceCounts();
        var stats = await SummarizeAsync(observed.Value, counts, ct);
        var draft = stats.Draft!;
        int accounts = await context.Users.CountAsync(user => user.LibraryId == libraryId, ct);
        var emptied = stats.Collections.Where(s => s.LiveCount > 0 && s.DraftCount == 0)
            .OrderBy(s => s.Name, StringComparer.Ordinal).ThenBy(s => s.CollectionId, StringComparer.Ordinal);
        return new LibraryPublicationReview(reviewedRevision, stats.CheckedAt, stats.PublishedAt, stats.LiveCount ?? 0,
            draft.VisibleCount, accounts, draft.AddedCount, draft.RemovedCount, counts.AddedExamples, counts.RemovedExamples,
            draft.EmptiedCollectionCount, emptied.Take(ExampleLimit).Select(s => s.Name).ToArray())
        { ObservationId = stats.ObservationId };
    }

    public async Task<ErrorOr<LibraryPreviewStats>> GetPreviewStatsAsync(GetLibraryPreviewStatsQuery query,
        Guid? claimedRevision, CancellationToken ct)
    {
        if (!Enum.IsDefined(query.View))
            return FieldErrors.Validation("Libraries.InvalidView", "Choose a valid stats view.", "view");
        bool draft = query.View == LibraryPreviewStatsView.Draft;
        if (draft && claimedRevision is null)
            return LibraryErrors.MaterializationInputsChanging();
        var observed = await ObserveAsync(query.LibraryId, claimedRevision, draft, ct);
        if (observed.IsError)
            return observed.Errors;
        return await SummarizeAsync(observed.Value, draft ? new AudienceCounts() : null, ct);
    }

    private async Task<LibraryPreviewStats> SummarizeAsync(Audience audience, AudienceCounts? counts, CancellationToken ct)
    {
        var library = audience.Library;
        var checkedAt = clock.GetUtcNow();
        var published = PublishedTitles(library);
        int? liveCount = audience.LiveCount;
        var shelfIds = audience.Totals.Keys.ToArray();
        var members = context.CollectionItems.Where(i => shelfIds.Contains(i.CollectionId));
        var live = liveCount > 0 && shelfIds.Length > 0
            ? await members.Where(i => published.Any(p => p.TitleId == i.TitleId))
                .GroupBy(i => i.CollectionId).Select(g => new { Id = g.Key, Count = g.Count() })
                .ToDictionaryAsync(g => g.Id, g => g.Count, ct)
            : new Dictionary<int, int>();
        var draft = new Dictionary<int, int>();
        if (counts is not null)
        {
            await foreach (var batch in ReadFactsAsync(library, audience.Source, null, null, null, null, ct))
            {
                foreach (var fact in batch)
                    counts.Record(fact);
                if (shelfIds.Length == 0)
                    continue;
                int[] visible = batch.Where(f => f.Owned).Select(f => f.Id).ToArray();
                if (visible.Length == 0)
                    continue;
                var intersections = await members.Where(i => visible.Contains(i.TitleId))
                    .GroupBy(i => i.CollectionId).Select(g => new { Id = g.Key, Count = g.Count() }).ToListAsync(ct);
                foreach (var row in intersections)
                    draft[row.Id] = draft.GetValueOrDefault(row.Id) + row.Count;
            }
        }
        var shelves = audience.Shelves.Select(s => DescribeShelf(s, audience.Totals[s.Id],
            liveCount.HasValue ? live.GetValueOrDefault(s.Id) : null, counts is null ? null : draft.GetValueOrDefault(s.Id))).ToArray();
        return new(counts is null ? audience.LiveId : audience.DraftId, checkedAt, library.LastMaterializedAt,
            liveCount, counts?.Health(shelves), shelves);
    }

    private sealed class AudienceCounts
    {
        private int selected, visible, playable, untracked, uncovered, overlap, added, removed;
        private readonly Dictionary<string, int> reasons = new(StringComparer.Ordinal);
        public List<LibraryPublicationGame> AddedExamples { get; } = new(ExampleLimit);
        public List<LibraryPublicationGame> RemovedExamples { get; } = new(ExampleLimit);

        public void Record(TitleFact fact)
        {
            if (fact.Selected == true)
            {
                selected++;
                if (!fact.Tracked)
                    untracked++;
                if (!fact.Owned)
                    reasons[fact.Reason!] = reasons.GetValueOrDefault(fact.Reason!) + 1;
            }
            if (fact.Owned)
            {
                visible++;
                if (fact.Playable)
                    playable++;
                if (fact.Coverage == 0)
                    uncovered++;
                if (fact.Coverage > 1)
                    overlap++;
            }
            if (fact.Published == fact.Owned)
                return;
            if (fact.Owned)
                added++;
            else
                removed++;
            var examples = fact.Owned ? AddedExamples : RemovedExamples;
            if (examples.Count < ExampleLimit)
                examples.Add(new(IdCoder.Encode(fact.Id), fact.Name, fact.Reason));
        }

        public LibraryDraftHealth Health(LibraryPreviewCollection[] shelves) =>
            new(selected, visible, playable, visible - playable, untracked, selected - visible,
                reasons.OrderByDescending(r => r.Value).ThenBy(r => r.Key, StringComparer.Ordinal)
                    .Select(r => new LibraryEvaluationReason(r.Key, r.Value)).ToArray(),
                uncovered, overlap, added, removed, shelves.Count(s => s.DraftCount == 0),
                shelves.Count(s => s.IsFeatured && s.DraftCount > 0),
                shelves.Count(s => (s.LiveCount ?? 0) == 0 && s.DraftCount > 0),
                shelves.Count(s => s.LiveCount > 0 && s.DraftCount == 0));
    }
}
