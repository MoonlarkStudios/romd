using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Titles.Enrichment;

namespace Romd.Infrastructure.Enrichment;

/// <summary>
/// Reconciles durable intents on the single worker host. A crash before deletion repeats
/// idempotent rematerialization; no request is acknowledged before its work completes.
/// </summary>
public sealed class MetadataRematerializationWorker : BackgroundService
{
    private static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(30);
    private readonly IServiceScopeFactory _scopes;
    private readonly TimeProvider _clock;
    private readonly ILogger<MetadataRematerializationWorker> _logger;

    public MetadataRematerializationWorker(
        IServiceScopeFactory scopes,
        TimeProvider clock,
        ILogger<MetadataRematerializationWorker> logger)
    {
        _scopes = scopes;
        _clock = clock;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(2));
        do
        {
            try
            { await ProcessPendingAsync(stoppingToken); }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception exception) { _logger.LogError(exception, "Could not reconcile metadata rematerialization requests"); }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    public async Task ProcessPendingAsync(CancellationToken ct = default)
    {
        using var readScope = _scopes.CreateScope();
        var queue = readScope.ServiceProvider.GetRequiredService<IMetadataRematerializationQueue>();
        var pending = await queue.GetPendingAsync(_clock.GetUtcNow(), 25, ct);

        foreach (var request in pending)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                using var workScope = _scopes.CreateScope();
                var service = workScope.ServiceProvider.GetRequiredService<IRematerializationService>();
                if (await service.RematerializeTitleAsync(request.TitleId, ct) == RematerializationOutcome.TitleHeld)
                {
                    // A single-title enrichment job holds the title; waiting for it is not a failed attempt.
                    _logger.LogDebug("Metadata request {RequestId} waits for enrichment of title {TitleId}; retained for retry",
                        request.Id, request.TitleId);
                    await queue.PostponeAsync(request.Id, _clock.GetUtcNow().Add(RetryDelay), ct);
                    continue;
                }

                await queue.AcknowledgeAsync(request.Id, ct);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Exception exception)
            {
                _logger.LogError(exception, "Metadata request {RequestId} failed on attempt {Attempt}; retained for retry",
                    request.Id, request.Attempts + 1);
                var retryAt = _clock.GetUtcNow().Add(RetryDelay);
                await queue.RetryAsync(request.Id, retryAt, ct);
            }
        }
    }

}
