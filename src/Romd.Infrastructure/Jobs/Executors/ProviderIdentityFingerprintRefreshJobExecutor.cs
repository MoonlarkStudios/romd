using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Domain.Jobs;

namespace Romd.Infrastructure.Jobs.Executors;

public sealed class ProviderIdentityFingerprintRefreshJobExecutor(
    IProviderIdentityFingerprintRefreshStore store,
    TimeProvider clock,
    ILogger<ProviderIdentityFingerprintRefreshJobExecutor> logger)
    : IJobExecutor<ProviderIdentityFingerprintRefreshJob>
{
    private const int BatchSize = 64;
    private const int BatchesPerDelivery = 64;
    private static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(10);

    public async Task ExecuteAsync(ProviderIdentityFingerprintRefreshJob job, JobContext context)
    {
        var ct = context.CancellationToken;
        int cursor = 0;
        int refreshed = 0;
        int removedOrphans = 0;

        for (int batch = 0; batch < BatchesPerDelivery; batch++)
        {
            ProviderIdentityFingerprintBatch? result = null;
            await context.ExecuteOwnedMutationAsync(async token =>
            {
                result = await store.TryRefreshStagedAsync(cursor, BatchSize, token);
            }, ct);

            if (result is null)
            {
                context.RequestCapacityDeferral(clock.GetUtcNow() + RetryDelay, "Fingerprint inputs are being written.");
                break;
            }

            // A replay starts at zero and only sees work whose cache publication did not commit.
            if (result.RefreshedTitles == 0 && result.RemovedOrphanedInvalidations == 0)
                break;

            cursor = result.LastTitleId;
            refreshed += result.RefreshedTitles;
            removedOrphans += result.RemovedOrphanedInvalidations;

            if (batch == BatchesPerDelivery - 1)
                context.RequestCapacityDeferral(clock.GetUtcNow() + RetryDelay, "Fingerprint refresh yielded after a full pass of batches.");
        }

        logger.LogInformation(
            "Fingerprint refresh job {JobId} refreshed {RefreshedTitles} titles and removed {RemovedOrphanedInvalidations} orphaned invalidations",
            job.Id, refreshed, removedOrphans);
    }
}
