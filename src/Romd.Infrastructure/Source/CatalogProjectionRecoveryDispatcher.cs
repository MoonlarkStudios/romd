using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Libraries;

namespace Romd.Infrastructure.Source;

/// <summary>
///     Background service that polls for platforms whose catalog projection is Dirty or
///     Failed and rebuilds each one sequentially. Recovery is at-least-once and
///     duplicate-safe: a rebuild is a full idempotent pass whose Clean completion state
///     commits atomically with the rebuilt rows, so a crashed pass or a Dirty platform is
///     simply retried on the next tick. A Failed platform waits out
///     <see cref="CatalogRebuildBackoff" /> from its recorded failure time; the consecutive
///     failures behind that delay are counted in memory, so a restarted worker retries each
///     Failed platform once promptly. After a successful rebuild the affected libraries are
///     flagged for rematerialization (idempotent), which the materialization dispatcher
///     picks up once the platform is Clean.
/// </summary>
public sealed class CatalogProjectionRecoveryDispatcher(
    IServiceScopeFactory scopeFactory,
    TimeProvider timeProvider,
    ILogger<CatalogProjectionRecoveryDispatcher> logger) : BackgroundService
{
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(30);

    // Passes run one at a time, so this needs no synchronization.
    private readonly Dictionary<int, int> _consecutiveFailures = [];

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(PollInterval);

        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await RecoverPendingAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Error recovering catalog projections");
            }
        }
    }

    private async Task RecoverPendingAsync(CancellationToken ct)
    {
        using var scope = scopeFactory.CreateScope();
        var catalogProjection = scope.ServiceProvider.GetRequiredService<ICatalogProjectionService>();
        var libraryRepo = scope.ServiceProvider.GetRequiredService<ILibraryRepository>();

        var candidates = await catalogProjection.GetRebuildCandidatesAsync(ct);
        // A platform that is no longer Failed starts over: new input or a successful rebuild clears its backoff.
        var failed = candidates.Where(candidate => candidate.FailedAtUtc is not null)
            .Select(candidate => candidate.PlatformId)
            .ToHashSet();
        foreach (int platformId in _consecutiveFailures.Keys.Where(id => !failed.Contains(id)).ToList())
            _consecutiveFailures.Remove(platformId);

        var now = timeProvider.GetUtcNow();
        foreach (var (platformId, failedAtUtc) in candidates)
        {
            ct.ThrowIfCancellationRequested();

            int failures = _consecutiveFailures.GetValueOrDefault(platformId);
            if (failedAtUtc is { } failedAt && now < CatalogRebuildBackoff.NextAttemptAt(failedAt, failures))
                continue;

            bool rebuilt = await catalogProjection.RebuildPlatformAsync(platformId, ct);
            if (!rebuilt)
            {
                _consecutiveFailures[platformId] = failures + 1;
                logger.LogWarning(
                    "Catalog projection recovery failed for platform {PlatformId} ({Failures} consecutive); retrying after a backoff",
                    platformId,
                    failures + 1);
                continue;
            }

            _consecutiveFailures.Remove(platformId);
            await libraryRepo.FlagForRematerializationByPlatformAsync(platformId, ct);
            logger.LogInformation(
                "Recovered catalog projection for platform {PlatformId}",
                platformId);
        }
    }
}
