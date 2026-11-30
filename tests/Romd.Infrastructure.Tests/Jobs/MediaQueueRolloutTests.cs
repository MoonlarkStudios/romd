using System.Text.RegularExpressions;
using Hangfire;
using Hangfire.Client;
using Hangfire.Common;
using Hangfire.PostgreSql;
using Hangfire.PostgreSql.Factories;
using Hangfire.States;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Application.Common.Configuration;
using Romd.Application.Common.Security;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Rom;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.Persistence.Repositories.Reconciliation;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

/// <summary>Real PostgreSQL Hangfire storage: queue rows written by older and newer workers stay runnable.</summary>
public sealed class MediaQueueRolloutTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.FromUnixTimeMilliseconds(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());

    [Fact]
    public async Task Upgrade_DefaultDeliveryEnqueuedByOlderWorker_DrainsOnDefaultAndCompletes()
    {
        await using var database = PostgreSqlTestDatabase.Create();
        var storage = CreateStorage(database);
        var job = NewMediaJob();
        // Older releases routed media reconciliation to default; this client applies no queue attribute.
        var olderClient = new BackgroundJobClient(storage, new BackgroundJobFactory(new JobFilterCollection()),
            new BackgroundJobStateChanger(new JobFilterCollection()));
        string deliveryId = olderClient.Create(MediaInvocation(job.Id), new EnqueuedState(JobQueues.Default));
        (await QueuesAsync(database)).ShouldBe([(deliveryId, JobQueues.Default)]);

        var runner = new MediaRunnerServices(job);
        await using (runner)
            await DrainDefaultQueueAsync(storage, runner.Provider, deliveryId);

        await runner.Repository.Received(1).TryClaimExecutionAsync(job.Id, deliveryId, Arg.Any<CancellationToken>());
        await runner.Executor.Received(1).ExecuteAsync(job, Arg.Any<JobContext>());
        job.Outcome.ShouldBe(MediaReconciliationOutcomeKind.Completed);
    }

    [Fact]
    public async Task Dispatch_DeferredSelectionParent_RedeliversToMediaQueue()
    {
        await using var database = PostgreSqlTestDatabase.Create();
        var storage = CreateStorage(database);
        var clock = new ManualTimeProvider(Now);
        await using var context = database.CreateContext();
        Guid jobId = await StageSelectionParentAsync(context, clock);
        var dispatcher = new JobDispatchService(new JobDispatchRepository(context, clock), new BackgroundJobClient(storage),
            NullLogger<JobDispatchService>.Instance);

        await dispatcher.DispatchAsync(jobId);
        string first = (await context.JobDispatches.SingleAsync()).HangfireJobId.ShouldNotBeNull();
        var claims = new ClaimedJobRepository<MediaReconciliationJob, MediaReconciliationJobRepository>(
            new(context, clock), context, clock, new());
        var claim = (await claims.TryClaimExecutionAsync(jobId, first)).ShouldNotBeNull();
        claim.Job.RecordCapacityDeferral("Every media slot is held by a live run.", Now);
        (await claims.TryDeferClaimedAsync(claim.Job, claim.FenceToken, Now.AddSeconds(90))).ShouldBeTrue();
        context.ChangeTracker.Clear();
        clock.Advance(TimeSpan.FromSeconds(90));
        await dispatcher.DispatchAsync(jobId);

        string second = (await context.JobDispatches.SingleAsync()).HangfireJobId.ShouldNotBeNull();
        second.ShouldNotBe(first);
        (await QueuesAsync(database)).ShouldBe([(first, JobQueues.Media), (second, JobQueues.Media)]);
    }

    [Fact]
    public async Task Rollback_DocumentedRequeue_MakesQueuedMediaWorkRunnableByOlderWorker()
    {
        await using var database = PostgreSqlTestDatabase.Create();
        var storage = CreateStorage(database);
        var client = new BackgroundJobClient(storage);
        var job = NewMediaJob();
        var (mediaInvocation, mediaQueue) = JobDispatchService.CreateInvocation(MediaReconciliationJobEntity.Type, job.Id);
        var (uploadInvocation, uploadQueue) = JobDispatchService.CreateInvocation("upload", Guid.NewGuid());
        string media = client.Create(mediaInvocation, new EnqueuedState(mediaQueue));
        string upload = client.Create(uploadInvocation, new EnqueuedState(uploadQueue));
        (await QueuesAsync(database)).ShouldBe([(media, JobQueues.Media), (upload, JobQueues.Upload)]);

        (await RunDocumentedRequeueAsync(database)).ShouldBe(1);

        (await QueuesAsync(database)).ShouldBe([(media, JobQueues.Default), (upload, JobQueues.Upload)]);
        var runner = new MediaRunnerServices(job);
        await using (runner)
            await DrainDefaultQueueAsync(storage, runner.Provider, media);
        await runner.Executor.Received(1).ExecuteAsync(job, Arg.Any<JobContext>());
        (await QueuesAsync(database)).ShouldBe([(upload, JobQueues.Upload)]);
    }

    [Fact]
    public async Task Rollback_DocumentedRequeue_MovesInteractiveEnrichmentToTheBulkEnrichmentQueue()
    {
        await using var database = PostgreSqlTestDatabase.Create();
        var client = new BackgroundJobClient(CreateStorage(database));
        string[] deliveries = new[] { "enrichment", "artwork-import", "bulk_enrichment" }
            .Select(jobType => JobDispatchService.CreateInvocation(jobType, Guid.NewGuid()))
            .Select(route => client.Create(route.Invocation, new EnqueuedState(route.Queue)))
            .ToArray();
        (await QueuesAsync(database)).ShouldBe([
            (deliveries[0], JobQueues.EnrichmentInteractive),
            (deliveries[1], JobQueues.EnrichmentInteractive),
            (deliveries[2], JobQueues.Enrichment)
        ]);

        (await RunDocumentedRequeueAsync(database)).ShouldBe(2);

        // A worker without the interactive lane runs these handlers from its enrichment queue.
        (await QueuesAsync(database)).ShouldBe(deliveries.Select(delivery => (delivery, JobQueues.Enrichment)).ToArray());
    }

    private static PostgreSqlStorage CreateStorage(PostgreSqlTestDatabase database)
    {
        var options = HangfirePostgreSqlConfiguration.CreateStorageOptions(prepareSchema: true);
        return new PostgreSqlStorage(new NpgsqlConnectionFactory(database.ConnectionString, options, null), options);
    }

    private static Hangfire.Common.Job MediaInvocation(Guid jobId) =>
        JobDispatchService.CreateInvocation(MediaReconciliationJobEntity.Type, jobId).Invocation;

    private static async Task<(string DeliveryId, string Queue)[]> QueuesAsync(PostgreSqlTestDatabase database)
    {
        await using var connection = new NpgsqlConnection(database.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand("SELECT jobid, queue FROM hangfire.jobqueue ORDER BY jobid", connection);
        await using var reader = await command.ExecuteReaderAsync();
        var rows = new List<(string, string)>();
        while (await reader.ReadAsync())
            rows.Add((reader.GetInt64(0).ToString(System.Globalization.CultureInfo.InvariantCulture), reader.GetString(1)));
        return [.. rows];
    }

    private static async Task<int> RunDocumentedRequeueAsync(PostgreSqlTestDatabase database)
    {
        await using var connection = new NpgsqlConnection(database.ConnectionString);
        await connection.OpenAsync();
        await using var requeue = new NpgsqlCommand(DocumentedRequeueSql(), connection);
        return await requeue.ExecuteNonQueryAsync();
    }

    /// <summary>The rollback runbook's statement, read from the runbook so the tested SQL is the documented SQL.</summary>
    private static string DocumentedRequeueSql()
    {
        string runbook = File.ReadAllText(Path.Combine(FindRepositoryRoot(), "docs", "self-hosting", "production-deployment.md"));
        return Regex.Matches(runbook, "-c \"(UPDATE hangfire\\.jobqueue [^\"]+)\"").ShouldHaveSingleItem().Groups[1].Value;
    }

    private static async Task DrainDefaultQueueAsync(JobStorage storage, IServiceProvider services, string deliveryId)
    {
        // The default server keeps its queue list across releases, so this models both an upgraded and an older worker.
        using var server = new BackgroundJobServer(new BackgroundJobServerOptions
        {
            ServerName = "default-drain",
            Queues = [JobQueues.Default],
            WorkerCount = 1,
            Activator = new ServiceJobActivator(services)
        }, storage);
        using var budget = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        while (true)
        {
            string? state = storage.GetMonitoringApi().JobDetails(deliveryId)?.History.FirstOrDefault()?.StateName;
            if (state == SucceededState.StateName)
                return;
            state.ShouldNotBe(FailedState.StateName);
            await Task.Delay(100, budget.Token);
        }
    }

    private static async Task<Guid> StageSelectionParentAsync(RomdDbContext context, TimeProvider clock)
    {
        await using var transaction = await context.Database.BeginTransactionAsync();
        var accepted = await new MediaReconciliationRequests(context, clock).StageSelectionAsync(Guid.NewGuid(),
            new MediaReconciliationFilter.AllSubjects(), 10, false, MediaReconciliationCause.Readiness, null);
        accepted.IsError.ShouldBeFalse();
        await context.SaveChangesAsync();
        await transaction.CommitAsync();
        context.ChangeTracker.Clear();
        return accepted.Value.Job.Id;
    }

    private static MediaReconciliationJob NewMediaJob()
    {
        var job = MediaReconciliationJob.Create(Guid.NewGuid(),
            new MediaReconciliationRequest.SubjectWork(new MediaReconciliationSubject.LogicalRom(1)), "fixture", null, Guid.NewGuid(), Now);
        job.Start("claimed", startedAt: Now);
        return job;
    }

    private static string FindRepositoryRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            if (File.Exists(Path.Combine(directory.FullName, "Romd.sln")))
                return directory.FullName;
            directory = directory.Parent;
        }

        throw new DirectoryNotFoundException("Could not find repository root.");
    }

    private sealed class ServiceJobActivator(IServiceProvider services) : JobActivator
    {
        public override object ActivateJob(Type jobType) => ActivatorUtilities.CreateInstance(services, jobType);
    }

    /// <summary>The real handler and runner over controlled media ports; the journal reports the executed attempt as completed.</summary>
    private sealed class MediaRunnerServices : IAsyncDisposable
    {
        public MediaRunnerServices(MediaReconciliationJob job)
        {
            var fence = Guid.NewGuid();
            Repository.TryClaimExecutionAsync(job.Id, Arg.Any<string>(), Arg.Any<CancellationToken>())
                .Returns(new JobExecutionClaim<MediaReconciliationJob>(job, fence));
            Repository.HasExecutionOwnershipAsync(job.Id, fence, Arg.Any<CancellationToken>()).Returns(true);
            Repository.RenewExecutionLeaseAsync(job.Id, fence, Arg.Any<CancellationToken>()).Returns(true);
            Repository.TryUpdateClaimedAsync(job, fence, Arg.Any<CancellationToken>()).Returns(true);
            var execution = Substitute.For<IMediaReconciliationExecution>();
            execution.ReadOutcomeAsync(job.Id, Arg.Any<CancellationToken>()).Returns(new MediaReconciliationJournalOutcome(
                job.Id, MediaReconciliationOutcomeKind.Completed, "Canonical", 1, Now));
            var options = Substitute.For<IRomdOptions>();
            options.DataDirectory.Returns(Path.GetTempPath());
            var services = new ServiceCollection();
            services.AddSingleton<IJobRepository<MediaReconciliationJob>>(Repository);
            services.AddSingleton(execution);
            services.AddSingleton(Substitute.For<IMediaReconciliationSelections>());
            services.AddScoped<JobAuditContext>();
            services.AddScoped<IAuditContext>(sp => sp.GetRequiredService<JobAuditContext>());
            services.AddRomdJobLifecyclePolicies();
            services.AddTransient(sp => new JobRunner<MediaReconciliationJob>(sp.GetRequiredService<IServiceScopeFactory>(),
                Executor, Substitute.For<IJobNotifier>(), options, NullLogger<JobRunner<MediaReconciliationJob>>.Instance));
            Provider = services.BuildServiceProvider();
        }

        public IJobExecutionClaimRepository<MediaReconciliationJob> Repository { get; } =
            Substitute.For<IJobExecutionClaimRepository<MediaReconciliationJob>>();

        public IResumableJobExecutor<MediaReconciliationJob> Executor { get; } =
            Substitute.For<IResumableJobExecutor<MediaReconciliationJob>>();

        public ServiceProvider Provider { get; }

        public ValueTask DisposeAsync() => Provider.DisposeAsync();
    }
}
