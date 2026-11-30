using Hangfire;
using Hangfire.InMemory;
using Hangfire.Logging;
using Hangfire.States;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Application.Common.Configuration;
using Romd.Application.Common.Security;
using Romd.Domain.Jobs;
using Romd.Hosting;
using Romd.Infrastructure;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Storage;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Hosting;

/// <summary>The worker's Hangfire servers over in-memory storage: routing, handlers and runner are real; executors are gated.</summary>
public sealed class EnrichmentLaneTests
{
    private static readonly TimeSpan Budget = TimeSpan.FromSeconds(15);

    [Fact]
    public async Task WorkerServers_BulkEnrichmentMidWindow_SingleTitleJobFinishesFirst()
    {
        var now = TimeProvider.System.GetUtcNow();
        var bulk = BulkEnrichmentJob.Create(1, "SNES", now);
        var single = EnrichmentJob.Create("Title", 7, 1, now);
        var bulkInWindow = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseBulk = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var bulkExecutor = Substitute.For<IJobExecutor<BulkEnrichmentJob>>();
        bulkExecutor.ExecuteAsync(bulk, Arg.Any<JobContext>()).Returns(_ =>
        {
            bulkInWindow.TrySetResult();
            return releaseBulk.Task;
        });
        var singleExecutor = Substitute.For<IJobExecutor<EnrichmentJob>>();
        singleExecutor.ExecuteAsync(single, Arg.Any<JobContext>()).Returns(Task.CompletedTask);

        using var hangfireGlobals = new HangfireGlobalsScope();
        using var host = new HostBuilder()
            .UseEnvironment(Environments.Production)
            .ConfigureServices((context, services) =>
            {
                services.AddHangfire(configuration => configuration.UseInMemoryStorage());
                services.AddSingleton(new MediaProcessingOptions());
                services.AddRomdHangfireServer(context.HostingEnvironment);
                services.AddScoped<JobAuditContext>();
                services.AddScoped<IAuditContext>(provider => provider.GetRequiredService<JobAuditContext>());
                services.AddRomdJobLifecyclePolicies();
                AddGatedRunner(services, bulk, bulkExecutor);
                AddGatedRunner(services, single, singleExecutor);
            })
            .Build();

        await host.StartAsync();
        try
        {
            var storage = host.Services.GetRequiredService<JobStorage>();
            var client = host.Services.GetRequiredService<IBackgroundJobClient>();
            string bulkDelivery = Enqueue(client, "bulk_enrichment", bulk.Id);
            await bulkInWindow.Task.WaitAsync(Budget);

            string singleDelivery = Enqueue(client, "enrichment", single.Id);
            await WaitForStateAsync(storage, singleDelivery, SucceededState.StateName);

            single.IsTerminal.ShouldBeTrue();
            bulk.IsTerminal.ShouldBeFalse();
            CurrentState(storage, bulkDelivery).ShouldBe(ProcessingState.StateName);

            releaseBulk.TrySetResult();
            await WaitForStateAsync(storage, bulkDelivery, SucceededState.StateName);
            bulk.IsTerminal.ShouldBeTrue();
        }
        finally
        {
            releaseBulk.TrySetResult();
            await host.StopAsync();
        }
    }

    [Fact]
    public async Task WorkerServers_AfterHostStops_LeaveHangfireGlobalsUsableForSchemaProvisioning()
    {
        JobActivator activatorBefore = JobActivator.Current;
        JobStorage? storageBefore = CurrentStorageOrNull();

        await WorkerServers_BulkEnrichmentMidWindow_SingleTitleJobFinishesFirst();

        await using RomdPostgreSqlContainer postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
        var provisioning = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                [$"ConnectionStrings:{HangfirePostgreSqlConfiguration.ProvisioningConnectionName}"] =
                    postgres.ProvisionerConnectionString
            })
            .Build();
        await new HangfireSchemaProvisioner(provisioning, NullLogger<HangfireSchemaProvisioner>.Instance)
            .StartAsync(CancellationToken.None);

        // The installer's type initializer runs once per process, so provisioning only reproduces when it
        // comes first; resolving a logger is what that initializer does, and fails whenever the provider is stale.
        Should.NotThrow(() => LogProvider.GetLogger(typeof(EnrichmentLaneTests)));
        JobActivator.Current.ShouldBeSameAs(activatorBefore);
        CurrentStorageOrNull().ShouldBeSameAs(storageBefore);
    }

    private static string Enqueue(IBackgroundJobClient client, string jobType, Guid jobId)
    {
        var (invocation, queue) = JobDispatchService.CreateInvocation(jobType, jobId);
        return client.Create(invocation, new EnqueuedState(queue));
    }

    private static string? CurrentState(JobStorage storage, string deliveryId) =>
        storage.GetMonitoringApi().JobDetails(deliveryId)?.History.FirstOrDefault()?.StateName;

    private static JobStorage? CurrentStorageOrNull()
    {
        try
        {
            return JobStorage.Current;
        }
        catch (InvalidOperationException)
        {
            return null;
        }
    }

    private static async Task WaitForStateAsync(JobStorage storage, string deliveryId, string expected)
    {
        using var budget = new CancellationTokenSource(Budget);
        while (CurrentState(storage, deliveryId) != expected)
            await Task.Delay(25, budget.Token);
    }

    /// <summary>
    ///     Restores what <c>AddHangfire</c> and <c>UseInMemoryStorage</c> set process-wide once the host is disposed,
    ///     so a later test never logs or activates through this host's disposed services.
    /// </summary>
    private sealed class HangfireGlobalsScope : IDisposable
    {
        private readonly JobActivator _activator = JobActivator.Current;
        private readonly JobStorage? _storage = CurrentStorageOrNull();

        public void Dispose()
        {
            JobActivator.Current = _activator;
            JobStorage.Current = _storage;
            // Hangfire cannot read back its log provider; null restores its default resolution.
            LogProvider.SetCurrentLogProvider(null);
        }
    }

    /// <summary>The real runner over a claim repository that hands out this job and accepts its writes.</summary>
    private static void AddGatedRunner<TJob>(IServiceCollection services, TJob job, IJobExecutor<TJob> executor)
        where TJob : Job
    {
        job.Start("claimed", startedAt: TimeProvider.System.GetUtcNow());
        var fence = Guid.NewGuid();
        var repository = Substitute.For<IJobExecutionClaimRepository<TJob>>();
        repository.TryClaimExecutionAsync(job.Id, Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(new JobExecutionClaim<TJob>(job, fence));
        repository.HasExecutionOwnershipAsync(job.Id, fence, Arg.Any<CancellationToken>()).Returns(true);
        repository.RenewExecutionLeaseAsync(job.Id, fence, Arg.Any<CancellationToken>()).Returns(true);
        repository.TryUpdateClaimedAsync(job, fence, Arg.Any<CancellationToken>()).Returns(true);
        var options = Substitute.For<IRomdOptions>();
        options.DataDirectory.Returns(Path.GetTempPath());
        services.AddSingleton<IJobRepository<TJob>>(repository);
        services.AddTransient(provider => new JobRunner<TJob>(provider.GetRequiredService<IServiceScopeFactory>(),
            executor, Substitute.For<IJobNotifier>(), options, NullLogger<JobRunner<TJob>>.Instance));
    }
}
