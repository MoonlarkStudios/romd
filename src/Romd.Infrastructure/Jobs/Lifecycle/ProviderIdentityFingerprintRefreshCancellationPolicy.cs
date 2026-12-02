using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Jobs;

namespace Romd.Infrastructure.Jobs.Lifecycle;

/// <summary>Unattributed cancellation preserves the refresh claim for redelivery.</summary>
public sealed class ProviderIdentityFingerprintRefreshCancellationPolicy : IJobCancellationPolicy<ProviderIdentityFingerprintRefreshJob>
{
    public Task<JobCancellationSignal> ReadSignalAsync(Guid jobId, CancellationToken ct = default) =>
        Task.FromResult(JobCancellationSignal.NotRequested);
}
