using Microsoft.EntityFrameworkCore;
using System.Text.Json;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Domain.Jobs;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed class BulkEnrichmentJobRepository : IBulkEnrichmentJobRepository, IBulkEnrichmentJobAcceptance
{
    private static readonly string PendingPhase = BulkEnrichmentPhase.Pending.ToString();
    private static readonly string EnrichingPhase = BulkEnrichmentPhase.Enriching.ToString();

    private static readonly string[] TerminalPhases =
    [
        BulkEnrichmentPhase.Completed.ToString(),
        BulkEnrichmentPhase.CompletedWithErrors.ToString(),
        BulkEnrichmentPhase.Failed.ToString(),
        BulkEnrichmentPhase.Cancelled.ToString()
    ];

    private readonly RomdDbContext _context;
    private readonly TimeProvider _timeProvider;
    private readonly JobExecutionClaimOptions _claimOptions;

    public BulkEnrichmentJobRepository(RomdDbContext context, TimeProvider timeProvider)
        : this(context, timeProvider, new JobExecutionClaimOptions())
    {
    }

    public BulkEnrichmentJobRepository(
        RomdDbContext context,
        TimeProvider timeProvider,
        JobExecutionClaimOptions claimOptions)
    {
        _context = context;
        _timeProvider = timeProvider;
        _claimOptions = claimOptions;
    }

    public async Task<BulkEnrichmentJob?> GetByIdAsync(Guid id, CancellationToken ct = default)
    {
        var entity = await _context.Jobs
            .OfType<BulkEnrichmentJobEntity>()
            .FirstOrDefaultAsync(j => j.Id == id, ct);

        return entity?.ToDomain();
    }

    public async Task<IReadOnlyList<BulkEnrichmentJob>> GetActiveAsync(CancellationToken ct = default)
    {
        var entities = await _context.Jobs
            .OfType<BulkEnrichmentJobEntity>()
            .Where(j => !TerminalPhases.Contains(j.Phase))
            .OrderBy(j => j.CreatedAt)
            .ToListAsync(ct);

        return entities.Select(e => e.ToDomain()).ToList();
    }

    public Task AddStagedAsync(BulkEnrichmentJob job, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        RequireAcceptanceTransaction();
        var entity = BulkEnrichmentJobEntity.FromDomain(job, _timeProvider.GetUtcNow());
        _context.Set<BulkEnrichmentJobEntity>().Add(entity);
        return Task.CompletedTask;
    }

    public Task UpdateStagedAsync(BulkEnrichmentJob job, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        if (_context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Job checkpoint staging requires a caller-owned transaction.");
        var entity = BulkEnrichmentJobEntity.FromDomain(job, _timeProvider.GetUtcNow());
        _context.Set<BulkEnrichmentJobEntity>().Update(entity);
        return Task.CompletedTask;
    }

    public async Task SetHangfireJobIdWhilePendingAsync(
        Guid jobId,
        string hangfireJobId,
        CancellationToken ct = default)
    {
        // Hangfire can start the single-worker enrichment job before the scheduler records
        // the returned ID. Restrict this to the Pending row so late dispatch bookkeeping can
        // never regress executor-owned phase/progress state or replace the runner's ID.
        await _context.Jobs
            .OfType<BulkEnrichmentJobEntity>()
            .Where(job => job.Id == jobId && job.Phase == PendingPhase)
            .ExecuteUpdateAsync(
                setters => setters.SetProperty(job => job.HangfireJobId, hangfireJobId),
                ct);
    }

    public async Task<JobExecutionClaim<BulkEnrichmentJob>?> TryClaimExecutionAsync(
        Guid jobId,
        string deliveryId,
        CancellationToken ct = default)
    {
        var now = _timeProvider.GetUtcNow();
        var fenceToken = Guid.NewGuid();
        int claimed = await EnrichmentExecutionClaim.TryClaimAsync<BulkEnrichmentJobEntity>(
            _context,
            jobId,
            deliveryId,
            fenceToken,
            PendingPhase,
            EnrichingPhase,
            now,
            _claimOptions.LeaseDuration,
            ct);

        if (claimed != 1)
            return null;
        var job = await GetByIdAsync(jobId, ct);
        return job is null ? null : new JobExecutionClaim<BulkEnrichmentJob>(job, fenceToken);
    }

    public async Task<bool> RenewExecutionLeaseAsync(
        Guid jobId,
        Guid fenceToken,
        CancellationToken ct = default) =>
        await EnrichmentExecutionClaim.RenewAsync<BulkEnrichmentJobEntity>(
            _context,
            jobId,
            fenceToken,
            _timeProvider.GetUtcNow(),
            _claimOptions.LeaseDuration,
            ct) == 1;

    public Task<bool> HasExecutionOwnershipAsync(
        Guid jobId,
        Guid fenceToken,
        CancellationToken ct = default) =>
        EnrichmentExecutionClaim.HasOwnershipAsync<BulkEnrichmentJobEntity>(
            _context,
            jobId,
            fenceToken,
            _timeProvider.GetUtcNow(),
            ct);

    public Task<bool> TryDeferClaimedAsync(BulkEnrichmentJob job, Guid fenceToken, DateTimeOffset until, CancellationToken ct = default) =>
        JobExecutionDeferral.DeferAsync(_context, job, fenceToken, until, _timeProvider.GetUtcNow(),
            token => TryUpdateClaimedAsync(job, fenceToken, token), ct);

    public async Task<bool> TryUpdateClaimedAsync(
        BulkEnrichmentJob job,
        Guid fenceToken,
        CancellationToken ct = default)
    {
        var now = _timeProvider.GetUtcNow();
        Guid? nextFence = job.IsTerminal ? null : fenceToken;
        DateTimeOffset? nextLease = job.IsTerminal ? null : now + _claimOptions.LeaseDuration;
        string errorsJson = JsonSerializer.Serialize(job.Errors.ToList());
        string artworkOutcomesJson = JsonSerializer.Serialize(job.ArtworkOutcomes);
        string unresolvedTitleIdsJson = JsonSerializer.Serialize(job.UnresolvedTitleIds);
        int updated = await _context.Jobs
            .OfType<BulkEnrichmentJobEntity>()
            .Where(entity => entity.Id == job.Id
                && entity.ExecutionFenceToken == fenceToken
                && entity.ExecutionLeaseExpiresAtUtc > now)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(entity => entity.Phase, job.Phase)
                .SetProperty(entity => entity.HangfireJobId, job.HangfireJobId)
                .SetProperty(entity => entity.CurrentItem, job.CurrentItem)
                .SetProperty(entity => entity.ErrorsJson, errorsJson)
                .SetProperty(entity => entity.DeferralCount, job.DeferralCount)
                .SetProperty(entity => entity.FirstDeferralAt, job.FirstDeferralAt)
                .SetProperty(entity => entity.LastDeferralAt, job.LastDeferralAt)
                .SetProperty(entity => entity.LastDeferralError, job.LastDeferralError)
                .SetProperty(entity => entity.ArtworkOutcomesJson, artworkOutcomesJson)
                .SetProperty(entity => entity.UnresolvedTitleIdsJson, unresolvedTitleIdsJson)
                .SetProperty(entity => entity.StartedAt, job.StartedAt)
                .SetProperty(entity => entity.CompletedAt, job.CompletedAt)
                .SetProperty(entity => entity.IsArchived, job.IsArchived)
                .SetProperty(entity => entity.ArchivedAt, job.ArchivedAt)
                .SetProperty(entity => entity.TotalTitles, job.TotalTitles)
                .SetProperty(entity => entity.ProcessedCount, job.ProcessedCount)
                .SetProperty(entity => entity.EnrichedCount, job.EnrichedCount)
                .SetProperty(entity => entity.NotFoundCount, job.NotFoundCount)
                .SetProperty(entity => entity.FailedCount, job.FailedCount)
                .SetProperty(entity => entity.SkippedCount, job.SkippedCount)
                .SetProperty(entity => entity.ExecutionFenceToken, nextFence)
                .SetProperty(entity => entity.ExecutionLeaseExpiresAtUtc, nextLease)
                .SetProperty(entity => entity.UpdatedAt, now), ct);
        return updated == 1;
    }

    /// <summary>
    ///     Checks if there's already a Pending or durably deferred bulk enrichment job for the given platform.
    ///     A deferred job holds no execution lease and re-reads its candidates when it resumes. A leased
    ///     Enriching job has already read its candidates, so it cannot absorb titles that arrived after it started.
    /// </summary>
    public async Task<Guid?> LockAndGetPendingForPlatformStagedAsync(int platformId, CancellationToken ct = default)
    {
        RequireAcceptanceTransaction();
        await JobAcceptanceLock.AcquireAsync(_context, 12902, platformId, ct);
        return await _context.Jobs
            .OfType<BulkEnrichmentJobEntity>()
            .Where(j => j.PlatformId == platformId
                && (j.Phase == PendingPhase
                    || (j.Phase == EnrichingPhase && j.NextAttemptAtUtc != null && j.ExecutionFenceToken == null)))
            .Select(j => (Guid?)j.Id).FirstOrDefaultAsync(ct);
    }
    private void RequireAcceptanceTransaction()
    {
        if (_context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Bulk enrichment acceptance requires a caller-owned transaction.");
    }
}
