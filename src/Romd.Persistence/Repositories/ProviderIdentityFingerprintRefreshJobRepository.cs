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
    private static readonly TimeSpan UnclaimedDeliveryGracePeriod = TimeSpan.FromMinutes(15);
    private DbSet<ProviderIdentityFingerprintRefreshJobEntity> Jobs => db.Set<ProviderIdentityFingerprintRefreshJobEntity>();

    public Task<bool> HasUnfinishedAsync(CancellationToken ct) =>
        Jobs.AnyAsync(job => job.CompletedAt == null, ct);

    public async Task<bool> StageOrRearmAsync(bool hasWork, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Fingerprint refresh acceptance requires a caller-owned transaction.");

        await JobAcceptanceLock.AcquireAsync(db, AcceptanceLockFamily, 0, ct);
        var now = clock.GetUtcNow();
        Guid? activeJobId = await Jobs.Where(job => job.CompletedAt == null).Select(job => (Guid?)job.Id).SingleOrDefaultAsync(ct);
        if (activeJobId is { } existing)
            return await RearmUnclaimedDeliveryAsync(existing, now, ct);
        if (!hasWork)
            return false;

        Guid id = Guid.NewGuid();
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

    private async Task<bool> RearmUnclaimedDeliveryAsync(Guid jobId, DateTimeOffset now, CancellationToken ct)
    {
        var deliveredBefore = now - UnclaimedDeliveryGracePeriod;
        var unclaimed = db.JobDispatches.Where(dispatch => dispatch.JobId == jobId
            && dispatch.JobType == ProviderIdentityFingerprintRefreshJob.Type
            && dispatch.DeliveredAtUtc <= deliveredBefore && dispatch.HangfireJobId != null
            && dispatch.AvailableAtUtc <= now && dispatch.ClaimToken == null && dispatch.LeaseExpiresAtUtc == null);

        // Claim, checkpoint and failure recovery all serialize on the job row. Acknowledgement only
        // locks a dispatch with a live token, whereas an eligible acknowledged dispatch has none.
        int owned = await Jobs.Where(job => job.Id == jobId && job.CompletedAt == null
                && job.ExecutionFenceToken == null && (job.NextAttemptAtUtc == null || job.NextAttemptAtUtc <= now)
                && unclaimed.Any())
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(job => job.HangfireJobId, (string?)null)
                .SetProperty(job => job.UpdatedAt, now), ct);
        if (owned == 0)
            return false;

        int rearmed = await unclaimed.ExecuteUpdateAsync(setters => setters
            .SetProperty(dispatch => dispatch.DeliveredAtUtc, (DateTimeOffset?)null)
            .SetProperty(dispatch => dispatch.HangfireJobId, (string?)null)
            .SetProperty(dispatch => dispatch.AvailableAtUtc, now)
            .SetProperty(dispatch => dispatch.LastError, "Fingerprint refresh delivery did not claim execution before its grace period expired."), ct);
        if (rearmed != 1)
            throw new InvalidOperationException("Fingerprint refresh recovery requires the acknowledged dispatch.");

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
