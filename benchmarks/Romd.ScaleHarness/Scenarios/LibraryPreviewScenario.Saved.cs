using ErrorOr;
using Microsoft.Extensions.DependencyInjection;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;
using Romd.Application.Common.Ids;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence;
using Romd.Persistence.Libraries;
using Romd.Persistence.Repositories;
using static Romd.ScaleHarness.LibraryPreviewDataset;

namespace Romd.ScaleHarness.Scenarios;

public sealed partial class LibraryPreviewScenario
{
    private async Task RunSavedPreviewAsync(ScenarioContext context, ScenarioRunner runner, List<CaseResult> reports, CancellationToken ct)
    {
        const int batch = LibraryDraftEvaluator.DefaultTitleBatchSize;
        var data = context.Data;
        var picks = HandpickedConfiguration(data).IncludeTitleIds.Select(id => id - 1).ToArray();
        var catalog = Enumerable.Range(0, data.Scale.Titles);
        GetLibraryPreviewStatsQuery[] queries = [new(1, LibraryPreviewStatsView.Live), new(1), new(2)];
        foreach (var query in queries)
        {
            bool live = query.View == LibraryPreviewStatsView.Live;
            bool handpicked = query.LibraryId == 2;
            string name = live ? "live" : handpicked ? "handpicked" : "rules";
            int selected = handpicked ? picks.Length : data.Scale.Titles;
            var stats = await MeasureAsync($"saved-{name}-stats", live ? 0 : selected, false,
                (services, evaluator, token) => ActivatorUtilities.CreateInstance<GetLibraryPreviewStatsQueryHandler>(services, evaluator)
                    .HandleAsync(query, token), result => result.Collections.Count);

            var visible = handpicked ? picks : catalog.Where(t => WasEligible(data, t) && IsOwned(t));
            VerifyStats(stats, live, selected, handpicked ? 0 : catalog.Count(t => !data.TitleTracked(t)), visible);
            if (live)
                continue;

            foreach (int? shelf in new int?[] { null, ShelfCount })
            {
                var page = new GetLibraryPreviewQuery(query.LibraryId, shelf, View: LibraryPreviewView.Draft, ObservationId: stats.ObservationId);
                var ordered = shelf is int id ? visible.Where(t => OnShelf(t, id)).Reverse() : visible;
                int limit = Math.Min(selected, shelf.HasValue ? 2 * SharedTitles : batch);
                var first = await MeasureAsync($"saved-{name}-{(shelf.HasValue ? "shelf" : "global")}-first-page", limit, shelf.HasValue,
                    (services, evaluator, token) => ActivatorUtilities.CreateInstance<GetLibraryPreviewQueryHandler>(services, evaluator)
                        .HandleAsync(page, token), result => result.Items.Count);
                await VerifyPagesAsync(context, page, first, ordered, ct);
            }
        }

        async Task<T> MeasureAsync<T>(string label, int maximumTitles, bool shelfOrder,
            Func<IServiceProvider, ILibraryDraftEvaluator, CancellationToken, Task<ErrorOr<T>>> read, Func<T, int> rows)
        {
            int batches = 0, requested = 0;
            async Task<T> ReadAsync(IServiceProvider services, CancellationToken token)
            {
                var db = services.GetRequiredService<RomdDbContext>();
                var observed = new ObservedCandidates(new MaterializationDataProvider(db), batch, false, shelfOrder);
                var evaluator = new LibraryDraftEvaluator(db, services.GetRequiredService<ILibraryRepository>(),
                    observed, services.GetRequiredService<ICatalogProjectionService>());
                var result = await read(services, evaluator, token);
                if (result.IsError)
                    throw new InvalidOperationException($"{label} failed: {result.FirstError.Code}: {result.FirstError.Description}");
                if (db.ChangeTracker.Entries().Any() || db.Database.CurrentTransaction is not null)
                    throw new InvalidOperationException($"{label} leaked tracked state or its snapshot.");
                requested = observed.RequestedTitles;
                batches = observed.BatchCount;
                if ((requested == 0) != (maximumTitles == 0) || requested > maximumTitles || batches > (maximumTitles + batch - 1) / batch)
                    throw new InvalidOperationException($"{label} requested {requested} titles in {batches} batches for a scope of {maximumTitles}.");
                return result.Value;
            }

            T warm;
            int statements;
            context.SqlCapture.Begin();
            try
            {
                await using var scope = context.Provider.CreateAsyncScope();
                warm = await ReadAsync(scope.ServiceProvider, ct);
            }
            finally
            {
                statements = context.SqlCapture.End().Sum(command => ScenarioRunner.CountStatements(command.Text));
            }
            var report = await runner.RunCaseAsync(Name, label, iterations,
                async (services, token) => rows(await ReadAsync(services, token)), ct);
            reports.Add(report with
            {
                Notes = [.. report.Notes, $"Warm-up SQL statements={statements}. Ownership titles={requested} in {batches} batches per request."]
            });
            return warm;
        }
    }

    private static void VerifyStats(LibraryPreviewStats stats, bool live, int selected, int untracked, IEnumerable<int> visible)
    {
        if (stats.PublishedAt is not null || stats.LiveCount is not null || string.IsNullOrEmpty(stats.ObservationId) ||
            stats.Collections.Count != ShelfCount || (stats.Draft is null) != live)
            throw new InvalidOperationException("Expected an unpublished observation with all shelf placements.");

        foreach (var (position, shelf) in stats.Collections.Index())
        {
            int id = ShelfCount - position;
            int? expected = live ? null : visible.Count(t => OnShelf(t, id));
            if (shelf.CollectionId != IdCoder.Encode(id) || shelf.SortOrder != position || shelf.IsFeatured != (position < 5) ||
                shelf.TotalCount != SharedTitles * 2 || shelf.LiveCount is not null || shelf.DraftCount != expected)
                throw new InvalidOperationException($"Unexpected placement or visible counts for shelf {id}.");
        }

        int count = visible.Count();
        if (stats.Draft is { } draft && (draft.SelectedCount != selected || draft.VisibleCount != count ||
            draft.PlayableCount != count || draft.IncompleteCount != 0 || draft.UntrackedCount != untracked ||
            draft.HiddenCount != selected - count || draft.HiddenReasons.Sum(reason => reason.Count) != selected - count ||
            draft.UncoveredCount != visible.Count(t => t >= (ShelfCount + 1) * SharedTitles) ||
            draft.OverlapCount != visible.Count(t => t < SharedTitles) || draft.AddedCount != count || draft.RemovedCount != 0 ||
            draft.EmptyCollectionCount != 0 || draft.VisibleFeaturedCount != 5 ||
            draft.NewlyVisibleCollectionCount != ShelfCount || draft.EmptiedCollectionCount != 0))
            throw new InvalidOperationException($"Saved preview health differs from the fixture. Expected {count} visible from {selected} selected.");
    }

    private static async Task VerifyPagesAsync(ScenarioContext context, GetLibraryPreviewQuery query,
        Page<LibraryPreviewTitle> page, IEnumerable<int> ordered, CancellationToken ct)
    {
        using var expected = ordered.GetEnumerator();
        bool more = expected.MoveNext();
        while (true)
        {
            foreach (var item in page.Items)
            {
                if (!more || item.Id != IdCoder.Encode(expected.Current + 1) || item.Name != context.Data.TitleName(expected.Current) ||
                    item.System?.CompactLabel != $"P{context.Data.PlatformOfTitle(expected.Current):D2}" ||
                    !item.IsOwned || !item.IsPlayable || item.IsPublished || item.IsSelected != true ||
                    item.AttachedCollectionCount != Enumerable.Range(1, ShelfCount).Count(id => OnShelf(expected.Current, id)))
                    throw new InvalidOperationException("Draft preview page differs from expected title order, visibility or coverage.");
                more = expected.MoveNext();
            }
            if (page.Items.Count > query.Limit || (more && page.Items.Count != query.Limit) ||
                page.HasNextPage != more || (page.NextCursor is not null) != more)
                throw new InvalidOperationException("Draft preview cursor does not match the expected page boundary.");
            if (!more)
                return;

            await using var scope = context.Provider.CreateAsyncScope();
            var services = scope.ServiceProvider;
            var db = services.GetRequiredService<RomdDbContext>();
            var evaluator = new LibraryDraftEvaluator(db, services.GetRequiredService<ILibraryRepository>(),
                new MaterializationDataProvider(db), services.GetRequiredService<ICatalogProjectionService>());
            var handler = ActivatorUtilities.CreateInstance<GetLibraryPreviewQueryHandler>(services, evaluator);
            var next = await handler.HandleAsync(query with { Cursor = page.NextCursor }, ct);
            if (next.IsError)
                throw new InvalidOperationException($"Draft preview continuation failed: {next.FirstError.Code}.");
            page = next.Value;
        }
    }
}
