using System.Data;
using System.Data.Common;
using Hangfire;
using Hangfire.States;
using Hangfire.Storage;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Application.Common.Configuration;
using Romd.Application.Common.Security;
using Romd.Domain.Catalog;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.MetadataProviders;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Enrichment;

public sealed partial class ProviderIdentityDatabaseTests
{
    [Fact]
    public async Task RefreshFingerprintBatch_RollsBackUntilCommit_AndDoesNotReplayPublishedRows()
    {
        await using var writer = _database.CreateContext();
        await Seed(writer);
        await SeedIdentityVariantsAsync(writer);
        var store = new ProviderIdentityFingerprintRefreshStore(writer);
        await using var observer = _database.CreateContext();

        await using (var abandoned = await writer.Database.BeginTransactionAsync())
        {
            (await store.TryRefreshStagedAsync(0, 2, default)).ShouldBe(new ProviderIdentityFingerprintBatch(2, 2, 0));
            (await ReadStoredAsync(observer)).ShouldAllBe(row => row.Fingerprint == null);
        }

        await using (var committed = await writer.Database.BeginTransactionAsync())
        {
            (await store.TryRefreshStagedAsync(0, 2, default)).ShouldBe(new ProviderIdentityFingerprintBatch(2, 2, 0));
            await committed.CommitAsync();
        }
        (await store.ReadBacklogAsync(default)).StaleTitles.ShouldBe(2);

        await using (var replay = await writer.Database.BeginTransactionAsync())
        {
            (await store.TryRefreshStagedAsync(0, 2, default)).ShouldBe(new ProviderIdentityFingerprintBatch(4, 2, 0));
            await replay.CommitAsync();
        }
        (await ReadStoredAsync(observer)).ShouldBe(await ReadLiveAsync(observer));
    }

    [Fact]
    public async Task RefreshFingerprintBatch_InputWriterInFlight_YieldsAndPublishesThePostCommitFacts()
    {
        await using var writer = _database.CreateContext();
        await Seed(writer);
        await RefreshStoredFingerprintsAsync(writer);
        await using var observer = _database.CreateContext();
        await using var snapshot = await observer.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        var original = await ReadStoredAsync(observer);

        await using var refresh = _database.CreateContext();
        var store = new ProviderIdentityFingerprintRefreshStore(refresh);
        await using (var changing = await writer.Database.BeginTransactionAsync())
        {
            await writer.Titles.ExecuteUpdateAsync(set => set.SetProperty(title => title.Name, "Renamed"));
            await using (var busy = await refresh.Database.BeginTransactionAsync())
                (await store.TryRefreshStagedAsync(0, 1, default)).ShouldBeNull();
            await changing.CommitAsync();
        }

        var changed = await ReadLiveAsync(writer);
        changed.ShouldNotBe(original);
        (await ReadStoredAsync(writer)).ShouldAllBe(row => row.Fingerprint == null);
        await using (var publishing = await refresh.Database.BeginTransactionAsync())
        {
            (await store.TryRefreshStagedAsync(0, 1, default)).ShouldBe(new ProviderIdentityFingerprintBatch(1, 1, 0));
            await publishing.CommitAsync();
        }

        (await ReadInvalidatedTitleIdsAsync(writer)).ShouldBeEmpty();
        (await ReadStoredAsync(writer)).ShouldBe(changed);
        (await ReadStoredAsync(observer)).ShouldBe(original);
    }

    [Fact]
    public async Task RefreshFingerprintBatch_ObsoletePolicyAndDeletedTitle_RefreshesAndRemovesOnlyTheirStaleState()
    {
        await using var db = _database.CreateContext();
        await Seed(db);
        await SeedIdentityVariantsAsync(db);
        await RefreshStoredFingerprintsAsync(db);
        await db.Database.ExecuteSqlAsync($"""
            UPDATE romd."TitleIdentityFingerprints" SET "PolicyVersion" = 'previous'
                WHERE "TitleId" = 1;
            UPDATE romd."Titles" SET "Name" = 'Renamed' WHERE "Id" = 3;
            DELETE FROM romd."Titles" WHERE "Id" = 3;
            """);
        var store = new ProviderIdentityFingerprintRefreshStore(db);
        (await store.ReadBacklogAsync(default)).ShouldBe(new ProviderIdentityFingerprintBacklog(1, true));

        await using (var refreshing = await db.Database.BeginTransactionAsync())
        {
            (await store.TryRefreshStagedAsync(0, 1, default)).ShouldBe(new ProviderIdentityFingerprintBatch(1, 1, 0));
            await refreshing.CommitAsync();
        }
        await using (var removing = await db.Database.BeginTransactionAsync())
        {
            (await store.TryRefreshStagedAsync(1, 1, default)).ShouldBe(new ProviderIdentityFingerprintBatch(1, 0, 1));
            await removing.CommitAsync();
        }

        (await store.ReadBacklogAsync(default)).ShouldBe(new ProviderIdentityFingerprintBacklog(0, false));
        (await ReadStoredAsync(db)).ShouldBe(await ReadLiveAsync(db));
        var versions = await db.Database.SqlQuery<string>($"""
            SELECT DISTINCT "PolicyVersion" AS "Value" FROM romd."FreshTitleIdentityFingerprints"
            """).ToArrayAsync();
        versions.ShouldBe([ProviderIdentityPolicy.Version]);
    }

    [Fact]
    public async Task RefreshFingerprintJob_ConcurrentSchedulingAndAbandonedClaim_RedeliveryDrainsTheSameJob()
    {
        await using var seed = _database.CreateContext();
        await Seed(seed);
        await SeedIdentityVariantsAsync(seed);
        var clock = new ManualTimeProvider(new DateTimeOffset(2030, 1, 2, 3, 4, 5, TimeSpan.Zero));
        var claimOptions = new JobExecutionClaimOptions();

        async Task ScheduleAsync()
        {
            await using var db = _database.CreateContext();
            await ScheduleFingerprintRefreshAsync(db, clock);
        }

        await Task.WhenAll(ScheduleAsync(), ScheduleAsync());
        var dispatch = await seed.JobDispatches.SingleAsync();
        dispatch.JobType.ShouldBe(ProviderIdentityFingerprintRefreshJob.Type);
        (await new JobRepository(seed, clock).GetByIdAsync(dispatch.JobId)).ShouldBeNull();
        (await new JobRepository(seed, clock).GetRecentAsync(includeArchived: true)).ShouldBeEmpty();
        var dispatches = new JobDispatchRepository(seed, clock);
        var firstDelivery = (await dispatches.TryClaimAsync(dispatch.JobId, default)).ShouldNotBeNull();
        await dispatches.AcknowledgeAsync(firstDelivery, "first", default);

        await using (var abandoned = _database.CreateContext())
        {
            var claims = new ClaimedJobRepository<ProviderIdentityFingerprintRefreshJob, ProviderIdentityFingerprintRefreshJobRepository>(
                new ProviderIdentityFingerprintRefreshJobRepository(abandoned, clock), abandoned, clock, claimOptions);
            var claimed = (await claims.TryClaimExecutionAsync(dispatch.JobId, "first")).ShouldNotBeNull();
            var guard = new JobExecutionMutationGuard(abandoned, new EfUnitOfWork(abandoned), clock, claimOptions);
            await guard.ExecuteAsync(dispatch.JobId, claimed.FenceToken, async ct =>
                (await new ProviderIdentityFingerprintRefreshStore(abandoned).TryRefreshStagedAsync(0, 1, ct))
                    .ShouldBe(new ProviderIdentityFingerprintBatch(1, 1, 0)));
        }
        (await new ProviderIdentityFingerprintRefreshStore(seed).ReadBacklogAsync(default)).StaleTitles.ShouldBe(3);

        clock.Advance(claimOptions.LeaseDuration + TimeSpan.FromSeconds(1));
        (await dispatches.GetAvailableAsync(10, default)).ShouldBe([dispatch.JobId]);
        var recovered = (await dispatches.TryClaimAsync(dispatch.JobId, default)).ShouldNotBeNull();
        await dispatches.AcknowledgeAsync(recovered, "redelivery", default);
        await using var provider = CreateFingerprintRunnerProvider(clock, claimOptions);
        await RunFingerprintRefreshAsync(provider, dispatch.JobId, "redelivery");

        var completed = await seed.Jobs.OfType<ProviderIdentityFingerprintRefreshJobEntity>().SingleAsync();
        completed.Id.ShouldBe(dispatch.JobId);
        completed.Phase.ShouldBe("Completed");
        completed.IsArchived.ShouldBeTrue();
        (await ReadStoredAsync(seed)).ShouldBe(await ReadLiveAsync(seed));
        await ScheduleAsync();
        (await seed.JobDispatches.CountAsync()).ShouldBe(1);
    }

    [Fact]
    public async Task RefreshFingerprintJob_UnattributedCancellation_PreservesClaimAndRethrowsOriginal()
    {
        await using var db = _database.CreateContext();
        await Seed(db);
        var clock = new ManualTimeProvider(new DateTimeOffset(2030, 1, 2, 3, 4, 5, TimeSpan.Zero));
        var claims = new JobExecutionClaimOptions();
        await ScheduleFingerprintRefreshAsync(db, clock);
        var jobId = (await db.Jobs.OfType<ProviderIdentityFingerprintRefreshJobEntity>().SingleAsync()).Id;
        var dispatches = new JobDispatchRepository(db, clock);
        var delivery = (await dispatches.TryClaimAsync(jobId, default)).ShouldNotBeNull();
        await dispatches.AcknowledgeAsync(delivery, "interrupted", default);

        using var unrelated = new CancellationTokenSource();
        unrelated.Cancel();
        var original = new OperationCanceledException("Fingerprint publication was interrupted.", unrelated.Token);
        await using var provider = CreateFingerprintRunnerProvider(clock, claims, new InterruptFingerprintPublication(original));
        var thrown = await Record.ExceptionAsync(() => RunFingerprintRefreshAsync(provider, jobId, "interrupted"));

        thrown.ShouldBeSameAs(original);
        var unfinished = await db.Jobs.OfType<ProviderIdentityFingerprintRefreshJobEntity>().SingleAsync();
        unfinished.Phase.ShouldBe("Refreshing");
        unfinished.CompletedAt.ShouldBeNull();
        unfinished.ExecutionFenceToken.ShouldNotBeNull();
        unfinished.ExecutionLeaseExpiresAtUtc.ShouldBe(clock.GetUtcNow() + claims.LeaseDuration);
        unfinished.HangfireJobId.ShouldBe("interrupted");
        unfinished.ToDomain().Errors.ShouldBeEmpty();
        (await db.JobDispatches.SingleAsync()).DeliveredAtUtc.ShouldNotBeNull();
        (await dispatches.GetAvailableAsync(10, default)).ShouldBeEmpty();
        (await ReadStoredAsync(db)).ShouldHaveSingleItem().Fingerprint.ShouldBeNull();

        clock.Advance(claims.LeaseDuration);
        (await dispatches.GetAvailableAsync(10, default)).ShouldBe([jobId]);
        var replacement = (await dispatches.TryClaimAsync(jobId, default)).ShouldNotBeNull();
        await dispatches.AcknowledgeAsync(replacement, "redelivery", default);
        await RunFingerprintRefreshAsync(provider, jobId, "redelivery");

        var completed = await db.Jobs.OfType<ProviderIdentityFingerprintRefreshJobEntity>().SingleAsync();
        completed.Id.ShouldBe(jobId);
        completed.Phase.ShouldBe("Completed");
        completed.ExecutionFenceToken.ShouldBeNull();
        (await ReadStoredAsync(db)).ShouldBe(await ReadLiveAsync(db));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task RefreshFingerprintJob_AgedAcknowledgedDelivery_RearmsTheSameJobAndPreservesLiveOwnership(
        bool yielded, bool drained)
    {
        await using var db = _database.CreateContext();
        var clock = new ManualTimeProvider(new DateTimeOffset(2030, 1, 2, 3, 4, 5, TimeSpan.Zero));
        var claims = new JobExecutionClaimOptions { LeaseDuration = TimeSpan.FromHours(1) };
        var grace = TimeSpan.FromMinutes(15);
        var dispatches = new JobDispatchRepository(db, clock);

        async Task ScheduleAsync()
        {
            await using var schedulerDb = _database.CreateContext();
            await ScheduleFingerprintRefreshAsync(schedulerDb, clock);
        }

        if (drained)
        {
            await ScheduleAsync();
            (await db.Jobs.AnyAsync()).ShouldBeFalse();
        }
        await Seed(db);
        await ScheduleAsync();
        var pending = await db.Jobs.OfType<ProviderIdentityFingerprintRefreshJobEntity>().SingleAsync();
        var jobId = pending.Id;
        var otherJobId = Guid.NewGuid();
        var now = clock.GetUtcNow();
        db.Jobs.Add(new EnrichmentJobEntity
        {
            Id = otherJobId,
            CorrelationId = Guid.NewGuid(),
            SourceFilename = "Other family",
            JobType = "enrichment",
            TitleId = 1,
            Phase = "Pending",
            CreatedAt = now,
            UpdatedAt = now
        });
        db.JobDispatches.Add(new JobDispatchEntity
        {
            JobId = otherJobId,
            JobType = "enrichment",
            CreatedAtUtc = now,
            AvailableAtUtc = now
        });
        await db.SaveChangesAsync();
        await dispatches.AcknowledgeAsync((await dispatches.TryClaimAsync(otherJobId, default)).ShouldNotBeNull(), "other", default);

        if (yielded)
        {
            // A resumed job keeps its phase and prior start even when its next delivery never claims execution.
            await using var first = _database.CreateContext();
            await dispatches.AcknowledgeAsync((await dispatches.TryClaimAsync(jobId, default)).ShouldNotBeNull(), "first", default);
            var owner = new ClaimedJobRepository<ProviderIdentityFingerprintRefreshJob, ProviderIdentityFingerprintRefreshJobRepository>(
                new ProviderIdentityFingerprintRefreshJobRepository(first, clock), first, clock, claims);
            var started = (await owner.TryClaimExecutionAsync(jobId, "first")).ShouldNotBeNull();
            if (drained)
            {
                // A full final delivery can commit its last batch before yielding.
                var guard = new JobExecutionMutationGuard(first, new EfUnitOfWork(first), clock, claims);
                await guard.ExecuteAsync(jobId, started.FenceToken, async token =>
                    (await new ProviderIdentityFingerprintRefreshStore(first).TryRefreshStagedAsync(0, 64, token))
                        .ShouldBe(new ProviderIdentityFingerprintBatch(1, 1, 0)));
                (await new ProviderIdentityFingerprintRefreshStore(db).ReadBacklogAsync(default))
                    .ShouldBe(new ProviderIdentityFingerprintBacklog(0, false));
            }
            var delay = TimeSpan.FromSeconds(10);
            (await owner.TryDeferClaimedAsync(started.Job, started.FenceToken, now + delay)).ShouldBeTrue();
            clock.Advance(delay);
        }

        var abandoned = (await dispatches.TryClaimAsync(jobId, default)).ShouldNotBeNull();
        const string oldDelivery = "transport-exhausted";
        await dispatches.AcknowledgeAsync(abandoned, oldDelivery, default);
        if (!yielded)
        {
            var failure = new FailFingerprintDispatchRearm();
            var services = new ServiceCollection();
            services.AddScoped(_ => new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(failure))));
            await using var provider = services.BuildServiceProvider();
            var filter = new HangfireJobStateSyncFilter(provider.GetRequiredService<IServiceScopeFactory>(), clock,
                NullLogger<HangfireJobStateSyncFilter>.Instance);
            var transport = Substitute.For<IWriteOnlyTransaction>();
            var (invocation, _) = JobDispatchService.CreateInvocation(ProviderIdentityFingerprintRefreshJob.Type, jobId);
            var context = new ApplyStateContext(Substitute.For<JobStorage>(), Substitute.For<IStorageConnection>(), transport,
                new BackgroundJob(oldDelivery, invocation, clock.GetUtcNow().UtcDateTime),
                new FailedState(new IOException("Exhausted transport")), ProcessingState.StateName);
            filter.OnStateApplied(context, transport);
            failure.Attempted.ShouldBeTrue();
        }

        Task<JobDispatchEntity> ReadDispatchAsync(Guid id) => db.JobDispatches.SingleAsync(row => row.JobId == id);
        var acknowledged = await ReadDispatchAsync(jobId);
        acknowledged.DeliveredAtUtc.ShouldBe(clock.GetUtcNow());
        acknowledged.HangfireJobId.ShouldBe(oldDelivery);
        (await dispatches.GetAvailableAsync(10, default)).ShouldBeEmpty();

        clock.Advance(grace - TimeSpan.FromSeconds(1));
        await ScheduleAsync();
        (await ReadDispatchAsync(jobId)).DeliveredAtUtc.ShouldBe(acknowledged.DeliveredAtUtc);

        clock.Advance(TimeSpan.FromSeconds(1));
        await Task.WhenAll(ScheduleAsync(), ScheduleAsync());
        (await dispatches.GetAvailableAsync(10, default)).ShouldBe([jobId]);
        var recovered = await ReadDispatchAsync(jobId);
        recovered.DeliveredAtUtc.ShouldBeNull();
        recovered.HangfireJobId.ShouldBeNull();
        recovered.AttemptCount.ShouldBe(acknowledged.AttemptCount);
        (await ReadDispatchAsync(otherJobId)).HangfireJobId.ShouldBe("other");
        var waiting = await db.Jobs.OfType<ProviderIdentityFingerprintRefreshJobEntity>().SingleAsync();
        waiting.Id.ShouldBe(jobId);
        waiting.Phase.ShouldBe(yielded ? "Refreshing" : "Pending");
        waiting.HangfireJobId.ShouldBeNull();

        // An old acknowledgement cannot change the new dispatch claim. Either delivery can start
        // the same durable job, but only one can own the execution lease.
        var replacement = (await dispatches.TryClaimAsync(jobId, default)).ShouldNotBeNull();
        await dispatches.AcknowledgeAsync(abandoned, oldDelivery, default);
        (await ReadDispatchAsync(jobId)).ClaimToken.ShouldBe(replacement.ClaimToken);
        await dispatches.AcknowledgeAsync(replacement, "replacement", default);

        async Task<JobExecutionClaim<ProviderIdentityFingerprintRefreshJob>?> ClaimAsync(string delivery)
        {
            await using var contender = _database.CreateContext();
            var owner = new ClaimedJobRepository<ProviderIdentityFingerprintRefreshJob, ProviderIdentityFingerprintRefreshJobRepository>(
                new ProviderIdentityFingerprintRefreshJobRepository(contender, clock), contender, clock, claims);
            return await owner.TryClaimExecutionAsync(jobId, delivery);
        }

        var winner = (await Task.WhenAll(ClaimAsync(oldDelivery), ClaimAsync("replacement")))
            .OfType<JobExecutionClaim<ProviderIdentityFingerprintRefreshJob>>().ShouldHaveSingleItem();
        winner.Job.Id.ShouldBe(jobId);
        winner.Job.Phase.ShouldBe("Refreshing");

        clock.Advance(grace);
        await ScheduleAsync();
        (await dispatches.GetAvailableAsync(10, default)).ShouldBeEmpty();
        (await ReadDispatchAsync(jobId)).HangfireJobId.ShouldBe("replacement");
        (await db.Jobs.OfType<ProviderIdentityFingerprintRefreshJobEntity>().SingleAsync())
            .ExecutionFenceToken.ShouldBe(winner.FenceToken);
    }

    [Fact]
    public async Task RefreshFingerprintJob_DispatchClaimLostBeforeRead_PreservesTheOriginalDeliveryDeferral()
    {
        await using var db = _database.CreateContext();
        await Seed(db);
        var clock = new ManualTimeProvider(new DateTimeOffset(2030, 1, 2, 3, 4, 5, TimeSpan.Zero));
        await ScheduleFingerprintRefreshAsync(db, clock);
        var jobId = (await db.Jobs.OfType<ProviderIdentityFingerprintRefreshJobEntity>().SingleAsync()).Id;
        var dispatches = new JobDispatchRepository(db, clock);
        var first = (await dispatches.TryClaimAsync(jobId, default)).ShouldNotBeNull();
        await dispatches.AcknowledgeAsync(first, "original", default);

        clock.Advance(TimeSpan.FromMinutes(15));
        await ScheduleFingerprintRefreshAsync(db, clock);
        (await dispatches.GetAvailableAsync(10, default)).ShouldBe([jobId]);

        var gate = new DispatchClaimReadGate();
        await using var dispatcher = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(gate)));
        var transport = Substitute.For<IBackgroundJobClient>();
        transport.Create(Arg.Any<Hangfire.Common.Job>(), Arg.Any<IState>()).Returns("too-early");
        var service = new JobDispatchService(new JobDispatchRepository(dispatcher, clock), transport,
            NullLogger<JobDispatchService>.Instance);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var sending = service.DispatchAsync(jobId, timeout.Token);
        var delay = TimeSpan.FromSeconds(10);
        var due = clock.GetUtcNow() + delay;
        try
        {
            await gate.Written.Task.WaitAsync(timeout.Token);
            await using var worker = _database.CreateContext();
            var owner = new ClaimedJobRepository<ProviderIdentityFingerprintRefreshJob, ProviderIdentityFingerprintRefreshJobRepository>(
                new ProviderIdentityFingerprintRefreshJobRepository(worker, clock), worker, clock, new());
            var original = (await owner.TryClaimExecutionAsync(jobId, "original", timeout.Token)).ShouldNotBeNull();
            (await owner.TryDeferClaimedAsync(original.Job, original.FenceToken, due, timeout.Token)).ShouldBeTrue();
        }
        finally
        {
            gate.Release.TrySetResult();
        }
        await sending;
        transport.DidNotReceive().Create(Arg.Any<Hangfire.Common.Job>(), Arg.Any<IState>());

        var deferred = await db.JobDispatches.SingleAsync();
        deferred.ClaimToken.ShouldBeNull();
        deferred.AvailableAtUtc.ShouldBe(due);

        await dispatches.AcknowledgeAsync(deferred, "unclaimed", default);
        await dispatches.RetryAsync(deferred, "unclaimed", default);

        var unchanged = await db.JobDispatches.SingleAsync();
        unchanged.DeliveredAtUtc.ShouldBeNull();
        unchanged.AvailableAtUtc.ShouldBe(due);
        unchanged.LastError.ShouldBe(deferred.LastError);
        (await dispatches.GetAvailableAsync(10, default)).ShouldBeEmpty();

        clock.Advance(delay);
        var next = (await dispatches.TryClaimAsync(jobId, default)).ShouldNotBeNull();
        next.ClaimToken.ShouldNotBeNull();
        await dispatches.AcknowledgeAsync(next, "due", default);
        (await db.JobDispatches.SingleAsync()).HangfireJobId.ShouldBe("due");
    }

    private ServiceProvider CreateFingerprintRunnerProvider(TimeProvider clock, JobExecutionClaimOptions claimOptions,
        params IInterceptor[] interceptors)
    {
        var options = Substitute.For<IRomdOptions>();
        options.DataDirectory.Returns(Path.GetTempPath());
        var services = new ServiceCollection();
        services.AddSingleton(clock);
        services.AddSingleton(claimOptions);
        services.AddSingleton(options);
        services.AddScoped(_ => new RomdDbContext(_database.CreateOptions(builder => builder.AddInterceptors(interceptors))));
        services.AddScoped<IUnitOfWork, EfUnitOfWork>();
        services.AddScoped<IAuditContext, JobAuditContext>();
        services.AddScoped<IJobExecutionMutationGuard, JobExecutionMutationGuard>();
        services.AddSingleton(Substitute.For<IJobNotifier>());
        services.AddLogging();
        services.AddRomdJobExecution();
        services.AddScoped<JobRunner<ProviderIdentityFingerprintRefreshJob>>();
        return services.BuildServiceProvider();
    }

    private static async Task RunFingerprintRefreshAsync(ServiceProvider provider, Guid jobId, string delivery)
    {
        await using var scope = provider.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<JobRunner<ProviderIdentityFingerprintRefreshJob>>()
            .RunAsync(jobId, delivery, CancellationToken.None);
    }

    private sealed class InterruptFingerprintPublication(OperationCanceledException failure) : DbCommandInterceptor
    {
        private bool _interrupted;

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command, CommandEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (!_interrupted && command.CommandText.StartsWith("UPDATE romd.\"TitleIdentityFingerprints\" stored", StringComparison.Ordinal))
            {
                _interrupted = true;
                throw failure;
            }

            return new(result);
        }
    }

    private static Task ScheduleFingerprintRefreshAsync(RomdDbContext db, TimeProvider clock) =>
        new ProviderIdentityFingerprintRefreshSchedule(
            new ProviderIdentityFingerprintRefreshStore(db), new ProviderIdentityFingerprintRefreshJobRepository(db, clock),
            new EfUnitOfWork(db), NullLogger<ProviderIdentityFingerprintRefreshSchedule>.Instance).ExecuteAsync(default);

    private sealed class DispatchClaimReadGate : DbCommandInterceptor
    {
        public TaskCompletionSource Written { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<int> NonQueryExecutedAsync(DbCommand command, CommandExecutedEventData eventData,
            int result, CancellationToken cancellationToken = default)
        {
            if (result == 1 && command.CommandText.StartsWith("UPDATE romd.\"JobDispatches\"", StringComparison.Ordinal)
                && command.CommandText.Contains("\"AttemptCount\"", StringComparison.Ordinal))
            {
                Written.TrySetResult();
                await Release.Task.WaitAsync(cancellationToken);
            }
            return result;
        }
    }

    private sealed class FailFingerprintDispatchRearm : DbCommandInterceptor
    {
        public bool Attempted { get; private set; }

        public override InterceptionResult<int> NonQueryExecuting(DbCommand command, CommandEventData eventData,
            InterceptionResult<int> result)
        {
            if (command.CommandText.StartsWith("UPDATE romd.\"JobDispatches\"", StringComparison.Ordinal))
            {
                Attempted = true;
                throw new IOException("Could not persist transport failure.");
            }
            return result;
        }
    }
}
