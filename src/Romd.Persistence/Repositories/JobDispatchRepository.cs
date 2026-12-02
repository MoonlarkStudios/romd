using Microsoft.EntityFrameworkCore;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed class JobDispatchRepository(RomdDbContext context, TimeProvider timeProvider)
{
    public async Task<IReadOnlyList<Guid>> GetAvailableAsync(int limit, CancellationToken ct)
    {
        var now = timeProvider.GetUtcNow();
        var available = context.JobDispatches.Where(dispatch => dispatch.AvailableAtUtc <= now
            && (dispatch.LeaseExpiresAtUtc == null || dispatch.LeaseExpiresAtUtc <= now));
        var undelivered = available.Where(dispatch => dispatch.DeliveredAtUtc == null)
            .Select(dispatch => new { dispatch.JobId, dispatch.AvailableAtUtc });
        var expired = from job in context.Jobs
                      where job.CompletedAt == null && job.ExecutionFenceToken != null && job.ExecutionLeaseExpiresAtUtc <= now
                      join dispatch in available.Where(dispatch => dispatch.DeliveredAtUtc != null) on job.Id equals dispatch.JobId
                      select new { dispatch.JobId, dispatch.AvailableAtUtc };

        // Each branch has its own index. The delivered predicates keep the union disjoint.
        return await undelivered.Concat(expired)
            .OrderBy(dispatch => dispatch.AvailableAtUtc).ThenBy(dispatch => dispatch.JobId)
            .Take(limit).Select(dispatch => dispatch.JobId).ToListAsync(ct);
    }

    public async Task<JobDispatchEntity?> TryClaimAsync(Guid jobId, CancellationToken ct)
    {
        var now = timeProvider.GetUtcNow();
        var token = Guid.NewGuid();
        int claimed = await context.JobDispatches
            .Where(dispatch => dispatch.JobId == jobId
                && (dispatch.DeliveredAtUtc == null || context.Jobs.Any(job =>
                    job.Id == dispatch.JobId && job.CompletedAt == null
                    && job.ExecutionFenceToken != null && job.ExecutionLeaseExpiresAtUtc <= now))
                && dispatch.AvailableAtUtc <= now
                && (dispatch.LeaseExpiresAtUtc == null || dispatch.LeaseExpiresAtUtc <= now))
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(dispatch => dispatch.ClaimToken, token)
                .SetProperty(dispatch => dispatch.DeliveredAtUtc, (DateTimeOffset?)null)
                .SetProperty(dispatch => dispatch.AvailableAtUtc, now.AddMinutes(1))
                .SetProperty(dispatch => dispatch.LeaseExpiresAtUtc, now.AddMinutes(1))
                .SetProperty(dispatch => dispatch.AttemptCount, dispatch => dispatch.AttemptCount + 1), ct);
        // A delivery can start and defer the job between the write and the read.
        return claimed == 1
            ? await context.JobDispatches.SingleOrDefaultAsync(dispatch => dispatch.JobId == jobId && dispatch.ClaimToken == token, ct)
            : null;
    }

    public async Task AcknowledgeAsync(JobDispatchEntity dispatch, string deliveryId, CancellationToken ct)
    {
        if (dispatch.ClaimToken is not { } token)
            return;

        await using var transaction = await context.Database.BeginTransactionAsync(ct);
        int acknowledged = await context.JobDispatches
            .Where(row => row.JobId == dispatch.JobId && row.ClaimToken == token)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(row => row.DeliveredAtUtc, timeProvider.GetUtcNow())
                .SetProperty(row => row.HangfireJobId, deliveryId)
                .SetProperty(row => row.ClaimToken, (Guid?)null)
                .SetProperty(row => row.LeaseExpiresAtUtc, (DateTimeOffset?)null)
                .SetProperty(row => row.LastError, (string?)null), ct);
        if (acknowledged == 1)
        {
            // A delivery can begin before acknowledgement. Never replace an executor's identity.
            await context.Jobs.Where(job => job.Id == dispatch.JobId && job.Phase == "Pending"
                    && job.HangfireJobId == null)
                .ExecuteUpdateAsync(setters => setters.SetProperty(job => job.HangfireJobId, deliveryId), ct);
        }
        await transaction.CommitAsync(ct);
    }

    public Task RetryAsync(JobDispatchEntity dispatch, string error, CancellationToken ct)
    {
        if (dispatch.ClaimToken is not { } token)
            return Task.CompletedTask;

        return context.JobDispatches.Where(row => row.JobId == dispatch.JobId && row.ClaimToken == token)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(row => row.ClaimToken, (Guid?)null)
                .SetProperty(row => row.LeaseExpiresAtUtc, (DateTimeOffset?)null)
                .SetProperty(row => row.AvailableAtUtc, timeProvider.GetUtcNow().AddSeconds(30))
                .SetProperty(row => row.LastError, error.Length > 1000 ? error.Substring(0, 1000) : error), ct);
    }
}
