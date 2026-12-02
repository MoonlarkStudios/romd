using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Jobs;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed class ProviderIdentityFingerprintRefreshJobRepository(RomdDbContext db, TimeProvider clock)
    : IJobRepository<ProviderIdentityFingerprintRefreshJob>
{
    private const int AcceptanceLockFamily = 152;
    private DbSet<ProviderIdentityFingerprintRefreshJobEntity> Jobs => db.Set<ProviderIdentityFingerprintRefreshJobEntity>();

    public async Task<bool> StageIfIdleAsync(CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Fingerprint refresh acceptance requires a caller-owned transaction.");

        await JobAcceptanceLock.AcquireAsync(db, AcceptanceLockFamily, 0, ct);
        if (await Jobs.AnyAsync(job => job.CompletedAt == null, ct))
            return false;

        Guid id = Guid.NewGuid();
        var now = clock.GetUtcNow();
        Jobs.Add(new ProviderIdentityFingerprintRefreshJobEntity
        {
            Id = id,
            CorrelationId = Guid.NewGuid(),
            JobType = ProviderIdentityFingerprintRefreshJob.Type,
            SourceFilename = "Provider identity fingerprints",
            Phase = "Pending",
            CreatedAt = now,
            UpdatedAt = now
        });
        db.JobDispatches.Add(new JobDispatchEntity
        {
            JobId = id,
            JobType = ProviderIdentityFingerprintRefreshJob.Type,
            CreatedAtUtc = now,
            AvailableAtUtc = now
        });
        return true;
    }

    public async Task<ProviderIdentityFingerprintRefreshJob?> GetByIdAsync(Guid id, CancellationToken ct = default) =>
        (await Jobs.SingleOrDefaultAsync(job => job.Id == id, ct))?.ToDomain();

    public async Task<IReadOnlyList<ProviderIdentityFingerprintRefreshJob>> GetActiveAsync(CancellationToken ct = default) =>
        (await Jobs.Where(job => job.CompletedAt == null).ToListAsync(ct)).Select(job => job.ToDomain()).ToArray();

    public async Task UpdateStagedAsync(ProviderIdentityFingerprintRefreshJob job, CancellationToken ct = default)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Fingerprint refresh checkpoint requires a caller-owned transaction.");

        string errors = JsonSerializer.Serialize(job.Errors);
        var now = clock.GetUtcNow();
        int updated = await Jobs.Where(row => row.Id == job.Id).ExecuteUpdateAsync(setters => setters
            .SetProperty(row => row.Phase, job.Phase)
            .SetProperty(row => row.HangfireJobId, job.HangfireJobId)
            .SetProperty(row => row.StartedAt, job.StartedAt)
            .SetProperty(row => row.CompletedAt, job.CompletedAt)
            .SetProperty(row => row.ErrorsJson, errors)
            .SetProperty(row => row.DeferralCount, job.DeferralCount)
            .SetProperty(row => row.FirstDeferralAt, job.FirstDeferralAt)
            .SetProperty(row => row.LastDeferralAt, job.LastDeferralAt)
            .SetProperty(row => row.LastDeferralError, job.LastDeferralError)
            .SetProperty(row => row.IsArchived, job.IsTerminal)
            .SetProperty(row => row.ArchivedAt, job.CompletedAt)
            .SetProperty(row => row.UpdatedAt, now), ct);
        if (updated != 1)
            throw new InvalidOperationException("Fingerprint refresh checkpoint requires an existing job.");
    }
}
