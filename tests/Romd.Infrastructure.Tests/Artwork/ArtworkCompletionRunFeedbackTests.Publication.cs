using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

using ArtworkCompletionJob = Romd.Domain.Jobs.ArtworkCompletionJob;

namespace Romd.Infrastructure.Tests.Artwork;

public sealed partial class ArtworkCompletionRunFeedbackTests
{
    [Fact]
    public async Task Execution_RapidCheckpoints_PersistsEachCheckpointAndPublishesAtCadenceBoundary()
    {
        await SeedAsync([1, 2, 3]);
        var run = await AcceptAsync([1, 2, 3]);
        await using var db = database.CreateContext();
        var jobs = new ArtworkCompletionJobRepository(db);

        await RunAsync(run, _ => OrchestrationResult.Found(1), async (title, context, acquisition, ct) =>
        {
            // The shared pipeline just checkpointed before artwork. Every current item is visible even if its push was skipped.
            var current = (await jobs.GetByIdAsync(run, ct)).ShouldNotBeNull();
            (current.Processed, current.CurrentItem).ShouldBe((title.Id - 1, title.Name));
            pushes.Count.ShouldBe(title.Id == 3 ? 2 : 1);
            await RecordAsync(acquisition, context, title.Id, ct, AllUpdated);
            if (title.Id == 1)
                clock.Advance(TimeSpan.FromMilliseconds(1999));
            else if (title.Id == 2)
                clock.Advance(TimeSpan.FromMilliseconds(1));
        });

        pushes.Select(update => (update.Phase, update.Processed, update.CurrentItem)).ShouldBe([
            ("Enriching", 0, null), ("Enriching", 2, "Title 2"), ("Completed", 3, null)
        ]);
    }

    [Fact]
    public async Task Execution_DeferredWithinPublicationWindow_PublishesDeferralRedeliveryAndTerminalImmediately()
    {
        await SeedAsync([1, 2]);
        var run = await AcceptAsync([1, 2]);
        var resumeAt = clock.GetUtcNow().AddMinutes(2);

        await RunAsync(run, _ => OrchestrationResult.Found(1), async (title, context, acquisition, ct) =>
        {
            if (title.Id == 2)
                context.RequestDeferral(resumeAt);
            else
                await RecordAsync(acquisition, context, title.Id, ct, AllUpdated);
        });

        await using var db = database.CreateContext();
        var jobs = new ArtworkCompletionJobRepository(db);
        var deferred = (await jobs.GetByIdAsync(run)).ShouldNotBeNull();
        (deferred.Phase, deferred.Processed, deferred.NextAttemptAt).ShouldBe(("Enriching", 1, resumeAt));
        pushes.Select(update => (update.Phase, update.Processed, update.NextAttemptAt)).ShouldBe([
            ("Enriching", 0, null), ("Enriching", 1, resumeAt)
        ]);

        clock.Advance(TimeSpan.FromMinutes(2));
        await RunAsync(run, _ => OrchestrationResult.Found(1), (title, context, acquisition, ct) =>
            RecordAsync(acquisition, context, title.Id, ct, AllUpdated));

        pushes.Skip(2).Select(update => (update.Phase, update.Processed, update.NextAttemptAt)).ShouldBe([
            ("Enriching", 1, null), ("Completed", 2, null)
        ]);
    }

    [Fact]
    public async Task Execution_CancelledWithinPublicationWindow_RejectsCheckpointAndPreservesProgress()
    {
        await SeedAsync([1, 2]);
        var run = await AcceptAsync([1, 2]);
        await using var db = database.CreateContext();
        var jobs = new JobRepository(db, clock);
        var cancellations = new JobCancellationStore(db, jobs);
        bool checkpointRejected = false;

        await RunAsync(run, _ => OrchestrationResult.Found(1), async (title, context, acquisition, ct) =>
        {
            if (title.Id == 1)
            {
                await RecordAsync(acquisition, context, title.Id, ct, AllUpdated);
                return;
            }

            await using (var transaction = await db.Database.BeginTransactionAsync(ct))
            {
                var current = (await cancellations.LockVisibleForCancellationStagedAsync(run, new(actor, false, false), ct))
                    .ShouldBeOfType<ArtworkCompletionJob>();
                current.Cancel(clock.GetUtcNow());
                await cancellations.ApplyCancellationStagedAsync(current, ct);
                await transaction.CommitAsync(ct);
            }

            try
            {
                await context.CheckpointAsync(ct);
            }
            catch (JobExecutionOwnershipLostException)
            {
                checkpointRejected = true;
                throw;
            }
        });

        checkpointRejected.ShouldBeTrue();
        pushes.Select(update => (update.Phase, update.Processed)).ShouldBe([("Enriching", 0)]);
        var cancelled = (await jobs.GetByIdAsync(run)).ShouldBeOfType<ArtworkCompletionJob>();
        (cancelled.Phase, cancelled.Processed).ShouldBe(("Cancelled", 1));
    }

    private sealed class DeliveryClock(DateTimeOffset initialTime) : TimeProvider
    {
        private long _elapsedTicks;

        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override DateTimeOffset GetUtcNow() => initialTime.AddTicks(GetTimestamp());
        public override long GetTimestamp() => Interlocked.Read(ref _elapsedTicks);
        public void Advance(TimeSpan duration) => Interlocked.Add(ref _elapsedTicks, duration.Ticks);
    }
}
