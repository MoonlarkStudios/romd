using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.MetadataProviders;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Persistence.Artwork;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Artwork;

public sealed partial class ArtworkCompletionRunFeedbackTests
{
    [Fact]
    public async Task Execution_MetadataCooldown_RearmsDispatchWithoutSettlingTitleAndResumesAtDueTime()
    {
        await SeedAsync([1]);
        var run = await AcceptAsync([1]);
        var due = clock.GetUtcNow().AddMinutes(2);
        await using var db = database.CreateContext();
        var before = await db.Titles.SingleAsync(x => x.Id == 1);
        var store = new ArtworkCompletionStore(db, clock: TimeProvider.System);

        await RunAsync(run,
            _ => OrchestrationResult.NotFound with { Throttle = new ProviderThrottle("igdb", due, true) },
            (_, _, _, _) => throw new InvalidOperationException("Artwork must wait for metadata."));

        var paused = (await store.GetAsync(run, default)).Value;
        (paused.Phase, paused.Processed, paused.Working, paused.NextAttemptAt).ShouldBe(("Enriching", 0, 1, due));
        var current = await db.Titles.SingleAsync(x => x.Id == 1);
        (current.EnrichmentStatus, current.LastEnrichedAt).ShouldBe((before.EnrichmentStatus, before.LastEnrichedAt));
        (await Outcome(run, 1)).ShouldBeNull();
        var dispatch = await db.JobDispatches.SingleAsync(x => x.JobId == run);
        dispatch.AvailableAtUtc.ShouldBe(due);
        dispatch.DeliveredAtUtc.ShouldBeNull();

        int calls = 0;
        await RunAsync(run, _ => { calls++; return OrchestrationResult.Found(1); },
            (title, context, acquisition, ct) => RecordAsync(acquisition, context, title.Id, ct, AllUpdated));
        calls.ShouldBe(0);
        clock.Advance(TimeSpan.FromMinutes(2));

        await RunAsync(run, _ => { calls++; return OrchestrationResult.Found(1); },
            (title, context, acquisition, ct) => RecordAsync(acquisition, context, title.Id, ct, AllUpdated));

        calls.ShouldBe(1);
        var finished = (await store.GetAsync(run, default)).Value;
        (finished.Phase, finished.Processed, finished.NextAttemptAt).ShouldBe(("Completed", 1, null));
    }
}
