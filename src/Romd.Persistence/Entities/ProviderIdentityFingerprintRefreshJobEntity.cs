using System.Text.Json;
using Romd.Domain.Jobs;

namespace Romd.Persistence.Entities;

public sealed class ProviderIdentityFingerprintRefreshJobEntity : JobEntity
{
    public ProviderIdentityFingerprintRefreshJob ToDomain() => WithNextAttempt(ProviderIdentityFingerprintRefreshJob.Restore(
        Id, CorrelationId, SourceFilename, Phase, HangfireJobId, CreatedAt, StartedAt, CompletedAt,
        JsonSerializer.Deserialize<JobError[]>(ErrorsJson) ?? []));
}
