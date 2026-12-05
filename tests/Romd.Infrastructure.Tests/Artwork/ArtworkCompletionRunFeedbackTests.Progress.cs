using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Common.Realtime;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Domain.Catalog;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Realtime;
using Romd.Persistence;
using Romd.Persistence.Artwork;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

using ArtworkCompletionJob = Romd.Domain.Jobs.ArtworkCompletionJob;
using ContractArtworkCompletionJob = Romd.Contracts.Management.Models.ArtworkCompletionOperation;
using ContractJob = Romd.Contracts.Management.Models.Job;

namespace Romd.Infrastructure.Tests.Artwork;

public sealed partial class ArtworkCompletionRunFeedbackTests
{
    private static readonly IReadOnlyDictionary<ArtworkRole, ArtworkCompletionOutcome> UpdatedRoles =
        Enum.GetValues<ArtworkRole>().ToDictionary(role => role, _ => ArtworkCompletionOutcome.Updated);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CompleteAsync_BeforeCheckpoint_ProgressSurvivesCancellationOrFailureAndArchive(bool fail)
    {
        await SeedAsync([1, 2]);
        var run = await AcceptAsync([1, 2]);
        await using var db = database.CreateContext();
        var claims = new ClaimedJobRepository<ArtworkCompletionJob, ArtworkCompletionJobRepository>(new(db), db, clock, ClaimOptions);
        var claim = (await claims.TryClaimExecutionAsync(run, "original")).ShouldNotBeNull();
        var owned = OwnedProgress(db, run, claim.FenceToken);
        var store = new ArtworkCompletionStore(db, clock);
        await using var reader = database.CreateContext();
        var jobs = new JobRepository(reader, clock);
        JobVisibilityScope visibility = new(actor, false, false);

        (await store.CompleteAsync(run, 1, UpdatedRoles, MetadataExecutionOutcome.Succeeded, owned, default)).ShouldBeTrue();

        claim.Job.Processed.ShouldBe(0);
        (await jobs.GetByIdAsync(run)).ShouldBeOfType<ArtworkCompletionJob>().Processed.ShouldBe(1);
        if (fail)
        {
            // A stale snapshot still carries the pre-settlement progress when handling the failure.
            claim.Job.Fail("Checkpoint failed", clock.GetUtcNow());
            (await claims.TryUpdateClaimedAsync(claim.Job, claim.FenceToken)).ShouldBeTrue();
        }
        else
        {
            var cancellation = new JobCancellationStore(reader, jobs);
            await using var transaction = await new EfUnitOfWork(reader).BeginTransactionAsync();
            var current = (await cancellation.LockVisibleForCancellationStagedAsync(run, visibility))
                .ShouldBeOfType<ArtworkCompletionJob>();
            current.Processed.ShouldBe(1);
            current.Cancel(clock.GetUtcNow());
            await cancellation.ApplyCancellationStagedAsync(current);
            await transaction.CommitAsync();
        }

        await using (var archive = await new EfUnitOfWork(reader).BeginTransactionAsync())
        {
            var archived = (await jobs.SetArchivedAsync(run, true, visibility)).ShouldBeOfType<ArtworkCompletionJob>();
            (archived.Phase, archived.Processed, archived.IsArchived).ShouldBe((fail ? "Failed" : "Cancelled", 1, true));
            await archive.CommitAsync();
        }
        var item = await reader.Set<ArtworkCompletionItemEntity>().SingleAsync(row => row.JobId == run && row.TitleId == 1);
        item.CompletedAt.ShouldNotBeNull();
        item.MetadataOutcome.ShouldBe(MetadataExecutionOutcome.Succeeded);
        (await reader.Set<ArtworkCompletionResultEntity>().CountAsync(row => row.JobId == run && row.TitleId == 1)).ShouldBe(UpdatedRoles.Count);
    }

    [Fact]
    public async Task CompleteAsync_RolledBackOrDuplicateSettlement_LeavesSharedAndCommittedProgressIntact()
    {
        await SeedAsync([1, 2]);
        var owner = await AcceptAsync([1]);
        var run = await AcceptAsync([1, 2]);
        await using var db = database.CreateContext();
        var unitOfWork = new EfUnitOfWork(db);
        var claims = new ClaimedJobRepository<ArtworkCompletionJob, ArtworkCompletionJobRepository>(new(db), db, clock, ClaimOptions);
        var claim = (await claims.TryClaimExecutionAsync(run, "delivery")).ShouldNotBeNull();
        var owned = OwnedProgress(db, run, claim.FenceToken);
        var store = new ArtworkCompletionStore(db, clock);
        var interrupted = new JobContext(null, _ => Task.CompletedTask, default, ownedMutationDelegate: (mutation, ct) =>
            owned.ExecuteOwnedMutationAsync(async token =>
            {
                await mutation(token);
                await unitOfWork.FlushAsync(token);
                throw new IOException("Interrupted before commit.");
            }, ct), jobId: run);
        var repository = new JobRepository(db, clock);

        claim.Job.Processed.ShouldBe(1);
        (await db.Set<ArtworkCompletionItemEntity>().SingleAsync(row => row.JobId == run && row.TitleId == 1))
            .FollowUpJobId.ShouldBe(owner);
        (await store.ReconcileProgressAsync(run, claim.Job.Processed, owned, default)).ShouldBe(1);
        await Should.ThrowAsync<IOException>(() => store.CompleteAsync(run, 2, UpdatedRoles,
            MetadataExecutionOutcome.Succeeded, interrupted, default));
        (await repository.GetByIdAsync(run)).ShouldBeOfType<ArtworkCompletionJob>().Processed.ShouldBe(1);
        (await db.Set<ArtworkCompletionItemEntity>().SingleAsync(row => row.JobId == run && row.TitleId == 2))
            .CompletedAt.ShouldBeNull();
        (await db.Set<ArtworkCompletionResultEntity>().AnyAsync(row => row.JobId == run)).ShouldBeFalse();

        (await store.CompleteAsync(run, 2, UpdatedRoles, MetadataExecutionOutcome.Succeeded, owned, default)).ShouldBeTrue();
        (await store.CompleteAsync(run, 2, UpdatedRoles, MetadataExecutionOutcome.Failed, owned, default)).ShouldBeFalse();
        await owned.ExecuteOwnedMutationAsync(token => repository.UpdateStagedAsync(claim.Job, token));

        (await repository.GetByIdAsync(run)).ShouldBeOfType<ArtworkCompletionJob>().Processed.ShouldBe(2);
        (await repository.GetByIdAsync(owner)).ShouldBeOfType<ArtworkCompletionJob>().Processed.ShouldBe(0);
        (await Outcome(run, 2)).ShouldBe(MetadataExecutionOutcome.Succeeded);
    }

    [Fact]
    public async Task Execution_RedeliveredWithLegacyLedgerAhead_ReconcilesBeforeProcessingAnUnfinishedItem()
    {
        await SeedAsync([1, 2]);
        var run = await AcceptAsync([1, 2]);
        await using var db = database.CreateContext();
        var claims = new ClaimedJobRepository<ArtworkCompletionJob, ArtworkCompletionJobRepository>(new(db), db, clock, ClaimOptions);
        (await claims.TryClaimExecutionAsync(run, "old-delivery")).ShouldNotBeNull();
        var oldItem = await db.Set<ArtworkCompletionItemEntity>().AsTracking().SingleAsync(row => row.JobId == run && row.TitleId == 1);
        oldItem.CompletedAt = clock.GetUtcNow();
        oldItem.MetadataOutcome = MetadataExecutionOutcome.Succeeded;
        AddResults(db, run, 1, AllUpdated);
        await db.SaveChangesAsync();
        clock.Advance(ClaimOptions.LeaseDuration + TimeSpan.FromSeconds(1));

        var repository = new JobRepository(db, clock);
        (await repository.GetByIdAsync(run)).ShouldBeOfType<ArtworkCompletionJob>().Processed.ShouldBe(0);
        var executed = new List<int>();
        await RunAsync(run, _ => OrchestrationResult.Found(1), async (title, context, acquisition, ct) =>
        {
            executed.Add(title.Id);
            (await repository.GetByIdAsync(run, ct)).ShouldBeOfType<ArtworkCompletionJob>().Processed.ShouldBe(1);
            await RecordAsync(acquisition, context, title.Id, ct, AllUpdated);
        });

        executed.ShouldBe([2]);
        var finished = (await repository.GetByIdAsync(run)).ShouldBeOfType<ArtworkCompletionJob>();
        (finished.Phase, finished.Processed).ShouldBe(("Completed", 2));
    }

    [Fact]
    public async Task Execution_SettlementCommitAcknowledgementLost_PublishesDurableTerminalProgress()
    {
        await SeedAsync([1, 2]);
        var run = await AcceptAsync([1, 2]);
        await using var provider = CreateRunServices();
        await using var settlement = new RomdDbContext(database.CreateOptions(options => options.AddInterceptors(new LostCommitAcknowledgement())));
        await using var realtime = database.CreateContext();
        var store = new ArtworkCompletionStore(settlement, clock);
        var notifier = new OutboxJobNotifier(new AdminRealtimeOutbox(realtime, clock), realtime,
            new AdminRealtimeOutboxNotifierCommitGate(), NullLogger<OutboxJobNotifier>.Instance, clock);
        var executor = Substitute.For<IJobExecutor<ArtworkCompletionJob>>();
        executor.ExecuteAsync(Arg.Any<ArtworkCompletionJob>(), Arg.Any<JobContext>()).Returns(call =>
            store.CompleteAsync(run, 1, UpdatedRoles, MetadataExecutionOutcome.Succeeded, call.Arg<JobContext>(), default));

        await DeliverAsync(run, provider, settlement, executor, notifier);

        var job = (await new ArtworkCompletionJobRepository(realtime).GetByIdAsync(run)).ShouldNotBeNull();
        (job.Phase, job.Processed).ShouldBe(("Failed", 1));
        job.Errors.Single().Message.ShouldBe(LostCommitAcknowledgement.Message);
        var events = await realtime.AdminRealtimeOutboxEvents.Where(row => row.EventType == AdminRealtimeEventTypes.JobUpdated)
            .OrderBy(row => row.Id).Select(row => row.PayloadJson).ToListAsync();
        var updates = events.Select(payload => AdminRealtimePayloadSerializer.Deserialize<ContractJob>(payload)
            .ShouldBeOfType<ContractArtworkCompletionJob>()).Where(update => update.Id == run).ToArray();
        updates.Select(update => (update.Phase, update.Processed)).ShouldBe([("Enriching", 0), ("Failed", 1)]);
    }

    private sealed class LostCommitAcknowledgement : DbTransactionInterceptor
    {
        public const string Message = "Interrupted after settlement commit.";

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default) => throw new IOException(Message);
    }

    private JobContext OwnedProgress(RomdDbContext db, Guid run, Guid fence)
    {
        var guard = new JobExecutionMutationGuard(db, new EfUnitOfWork(db), clock, ClaimOptions);
        return new JobContext(null, _ => Task.CompletedTask, default,
            ownedMutationDelegate: (mutation, ct) => guard.ExecuteAsync(run, fence, mutation, ct), jobId: run);
    }
}
