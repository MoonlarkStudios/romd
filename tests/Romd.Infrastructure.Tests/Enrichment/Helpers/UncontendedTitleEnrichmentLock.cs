using Romd.Admin.Application.Titles;

namespace Romd.Infrastructure.Tests.Enrichment.Helpers;

/// <summary>Grants every title at once, for tests that do not exercise overlapping enrichment writers.</summary>
internal sealed class UncontendedTitleEnrichmentLock : ITitleEnrichmentLock
{
    public Task<IAsyncDisposable?> TryAcquireSessionAsync(int titleId, TimeSpan wait,
        CancellationToken cancellationToken = default) => Task.FromResult<IAsyncDisposable?>(new Lease());

    public Task<bool> TryLockInTransactionAsync(int titleId, CancellationToken cancellationToken = default) =>
        Task.FromResult(true);

    private sealed class Lease : IAsyncDisposable
    {
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}
