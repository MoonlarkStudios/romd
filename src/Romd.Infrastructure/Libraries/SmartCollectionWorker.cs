using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Common.Persistence;

namespace Romd.Infrastructure.Libraries;

public sealed class SmartCollectionWorker(IServiceScopeFactory scopes, TimeProvider clock,
    ILogger<SmartCollectionWorker> logger) : BackgroundService
{
    // Continue past deferred and locked collections too. PendingAsync wraps at the end
    // so even a full batch waiting on a failed platform cannot monopolize every poll.
    private int _afterId;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5), clock);
        do
        {
            try
            { await ProcessPendingAsync(stoppingToken); }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception ex) { logger.LogError(ex, "Could not check Smart collections"); }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    public async Task ProcessPendingAsync(CancellationToken ct)
    {
        await using var reads = scopes.CreateAsyncScope();
        var pending = await reads.ServiceProvider.GetRequiredService<ISmartCollectionRefreshStore>().PendingAsync(clock.GetUtcNow(), _afterId, ct);
        foreach (var request in pending)
        {
            ct.ThrowIfCancellationRequested();
            _afterId = request.Id;
            try
            {
                await using var work = scopes.CreateAsyncScope();
                var store = work.ServiceProvider.GetRequiredService<ISmartCollectionRefreshStore>();
                await using var transaction = await work.ServiceProvider.GetRequiredService<IUnitOfWork>().BeginTransactionAsync(ct);
                if (await store.StageRefreshAsync(request, clock.GetUtcNow(), ct))
                    await transaction.CommitAsync(ct);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
            catch (Exception ex)
            {
                logger.LogError(ex, "Smart collection {Id} refresh failed. Retaining the prior membership for retry", request.Id);
                await using var failure = scopes.CreateAsyncScope();
                var store = failure.ServiceProvider.GetRequiredService<ISmartCollectionRefreshStore>();
                await using var transaction = await failure.ServiceProvider.GetRequiredService<IUnitOfWork>().BeginTransactionAsync(ct);
                await store.RecordFailureAsync(request, clock.GetUtcNow(), ct);
                await transaction.CommitAsync(ct);
            }
        }
    }
}
