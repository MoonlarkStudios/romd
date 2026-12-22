using Hangfire;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Application.Common.Configuration;
using Romd.Infrastructure.Identity;
using Romd.Infrastructure.Realtime;

namespace Romd.Infrastructure.Jobs;

public sealed class RecurringJobRegistrar : IHostedService
{
    private readonly ILogger<RecurringJobRegistrar> _logger;
    private const string _serverImportJob = "server-import-inbox";
    private readonly IRecurringJobManager _recurringJobs;
    private readonly IServerImportOptions _options;

    public RecurringJobRegistrar(
        IRecurringJobManager recurringJobs,
        IServerImportOptions options,
        ILogger<RecurringJobRegistrar> logger)
    {
        _recurringJobs = recurringJobs;
        _options = options;
        _logger = logger;
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        _recurringJobs.AddOrUpdate<DatSubscriptionCheckJob>(
            "dat-subscription-checks",
            job => job.ExecuteAsync(CancellationToken.None),
            "*/15 * * * *");

        _recurringJobs.AddOrUpdate<OrphanedFileCleanupJob>(
            "orphaned-file-cleanup",
            job => job.ExecuteAsync(null!),
            Cron.Daily);

        _recurringJobs.AddOrUpdate<OrphanedJobCleanupJob>(
            "orphaned-job-cleanup",
            job => job.ExecuteAsync(null!),
            "*/30 * * * *");

        _recurringJobs.AddOrUpdate<DatReplacementConvergenceSweepJob>(
            "dat-replacement-convergence-sweep",
            job => job.ExecuteAsync(CancellationToken.None),
            "*/30 * * * *");

        _recurringJobs.AddOrUpdate<TitlePayloadAvailabilitySweepJob>(
            "title-payload-availability-sweep",
            job => job.ExecuteAsync(CancellationToken.None),
            "*/30 * * * *");

        _recurringJobs.AddOrUpdate<ArtworkConversionSweepJob>(
            "artwork-conversion-sweep",
            job => job.ExecuteAsync(CancellationToken.None),
            Cron.Hourly);

        _recurringJobs.AddOrUpdate<ProviderIdentityFingerprintRefreshSchedule>(
            "provider-identity-fingerprint-refresh",
            job => job.ExecuteAsync(CancellationToken.None),
            Cron.Minutely);

        _recurringJobs.AddOrUpdate<IJobRepository>(
            "purge-archived-jobs",
            repo => repo.PurgeArchivedAsync(TimeSpan.FromDays(30), CancellationToken.None),
            Cron.Daily(3));

        _recurringJobs.AddOrUpdate<ExportArtifactCleanupJob>(
            "export-artifact-cleanup",
            job => job.ExecuteAsync(CancellationToken.None),
            Cron.Daily(4));

        _recurringJobs.AddOrUpdate<AdminRealtimeOutboxCleanupJob>(
            "admin-realtime-outbox-cleanup",
            job => job.ExecuteAsync(CancellationToken.None),
            Cron.Daily(5));

        _recurringJobs.AddOrUpdate<RomdOpenIddictPruneJob>(
            "openiddict-prune",
            job => job.ExecuteAsync(CancellationToken.None),
            Cron.Daily(6));

        if (_options.ServerImportDirectory is not null &&
            _options.ServerImportIntervalMinutes is { } interval && ServerImportSchedule.ToCron(interval) is { } cron)
            _recurringJobs.AddOrUpdate<ServerImportCheckJob>(_serverImportJob, job => job.ExecuteAsync(CancellationToken.None), cron);
        else
            _recurringJobs.RemoveIfExists(_serverImportJob);

        _logger.LogInformation("Registered recurring Hangfire jobs");
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
