using Hangfire;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Persistence.Repositories;

namespace Romd.Infrastructure.Jobs;

/// <summary>Records a durable refresh pass when the cache has work for the worker.</summary>
public sealed class ProviderIdentityFingerprintRefreshSchedule(
    IProviderIdentityFingerprintRefreshStore store,
    ProviderIdentityFingerprintRefreshJobRepository jobs,
    IUnitOfWork unitOfWork,
    ILogger<ProviderIdentityFingerprintRefreshSchedule> logger)
{
    [AutomaticRetry(Attempts = 0)]
    [Queue(JobQueues.Default)]
    public async Task ExecuteAsync(CancellationToken ct)
    {
        var backlog = await store.ReadBacklogAsync(ct);
        bool scheduled = false;
        if (backlog.StaleTitles > 0 || backlog.HasOrphanedInvalidations)
        {
            var accepted = await unitOfWork.ExecuteInTransactionAsync<bool>(
                async token => await jobs.StageIfIdleAsync(token), logger, ct);
            scheduled = accepted.Value;
        }

        logger.LogInformation(
            "Provider identity fingerprint backlog: {StaleTitles} stale titles, orphaned invalidations: {HasOrphanedInvalidations}, scheduled: {Scheduled}",
            backlog.StaleTitles, backlog.HasOrphanedInvalidations, scheduled);
    }
}
