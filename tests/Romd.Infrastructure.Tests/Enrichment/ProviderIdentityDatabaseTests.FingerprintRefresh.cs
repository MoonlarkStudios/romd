using System.Data;
using Microsoft.EntityFrameworkCore;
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
            var scheduler = new ProviderIdentityFingerprintRefreshSchedule(new ProviderIdentityFingerprintRefreshStore(db),
                new ProviderIdentityFingerprintRefreshJobRepository(db, clock), new EfUnitOfWork(db),
                NullLogger<ProviderIdentityFingerprintRefreshSchedule>.Instance);
            await scheduler.ExecuteAsync(default);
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
        var options = Substitute.For<IRomdOptions>();
        options.DataDirectory.Returns(Path.GetTempPath());
        var services = new ServiceCollection();
        services.AddSingleton<TimeProvider>(clock);
        services.AddSingleton(claimOptions);
        services.AddSingleton(options);
        services.AddScoped(_ => _database.CreateContext());
        services.AddScoped<IUnitOfWork, EfUnitOfWork>();
        services.AddScoped<IAuditContext, JobAuditContext>();
        services.AddScoped<IJobExecutionMutationGuard, JobExecutionMutationGuard>();
        services.AddSingleton(Substitute.For<IJobNotifier>());
        services.AddLogging();
        services.AddRomdJobExecution();
        services.AddScoped<JobRunner<ProviderIdentityFingerprintRefreshJob>>();
        await using var provider = services.BuildServiceProvider();
        await using (var scope = provider.CreateAsyncScope())
            await scope.ServiceProvider.GetRequiredService<JobRunner<ProviderIdentityFingerprintRefreshJob>>()
                .RunAsync(dispatch.JobId, "redelivery", default);

        var completed = await seed.Jobs.OfType<ProviderIdentityFingerprintRefreshJobEntity>().SingleAsync();
        completed.Id.ShouldBe(dispatch.JobId);
        completed.Phase.ShouldBe("Completed");
        completed.IsArchived.ShouldBeTrue();
        (await ReadStoredAsync(seed)).ShouldBe(await ReadLiveAsync(seed));
        await ScheduleAsync();
        (await seed.JobDispatches.CountAsync()).ShouldBe(1);
    }
}
