using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Realtime;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Contracts.Management.Models;
using Romd.Domain.Jobs;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;

using ContractJob = Romd.Contracts.Management.Models.Job;

using Job = Romd.Domain.Jobs.Job;

namespace Romd.Infrastructure.Realtime;

public sealed class OutboxJobNotifier(
    IAdminEventOutbox outbox,
    RomdDbContext context,
    AdminRealtimeOutboxNotifierCommitGate commitGate,
    ILogger<OutboxJobNotifier> logger,
    TimeProvider? clock = null) : IJobNotifier
{
    public Task NotifyJobUpdatedAsync(Job job, CancellationToken ct = default)
    {
        if (job is ProviderIdentityFingerprintRefreshJob)
            return Task.CompletedTask;

        return commitGate.RunNotifierCommitAsync(async () =>
        {
            var snapshot = job;
            if (job is ArtworkCompletionJob { IsTerminal: true })
            {
                // A settlement can commit without the worker receiving its acknowledgement.
                if (await new ArtworkCompletionJobRepository(context).GetByIdAsync(job.Id, ct) is not { IsTerminal: true } persisted)
                    return;
                snapshot = persisted;
            }

            ContractJob payload = snapshot.ToContract(await new Romd.Persistence.Queries.SystemSummaryReader(context).ReadKeysAsync(ct),
                (clock ?? TimeProvider.System).GetUtcNow());
            var previouslyTrackedEvents = CaptureTrackedEvents();

            try
            {
                await outbox.EnqueueAsync(AdminRealtimeEventTypes.JobUpdated, payload, ct);

                // Notifier ports are standalone best-effort publication boundaries,
                // so they persist their own outbox intent. Transactional mutation
                // handlers instead enlist IAdminEventOutbox in their owning unit of work.
                await context.SaveChangesAsync(ct);
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Failed to enqueue admin realtime job update for job {JobId}", job.Id);
            }
            finally
            {
                DetachNewlyAddedEvents(previouslyTrackedEvents);
            }
        }, ct);
    }

    public Task NotifyTitleEnrichedAsync(
        int titleId,
        int platformId,
        int? coverMediaId = null,
        CancellationToken ct = default) =>
        commitGate.RunNotifierCommitAsync(async () =>
        {
            var previouslyTrackedEvents = CaptureTrackedEvents();

            try
            {
                await outbox.EnqueueAsync(
                    AdminRealtimeEventTypes.TitleEnriched,
                    new AdminRealtimeTitleEnrichedOutboxPayload(titleId, platformId, coverMediaId),
                    ct);

                // Notifier ports are standalone best-effort publication boundaries,
                // so they persist their own outbox intent. Transactional mutation
                // handlers instead enlist IAdminEventOutbox in their owning unit of work.
                await context.SaveChangesAsync(ct);
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Failed to enqueue admin realtime title enrichment for title {TitleId}", titleId);
            }
            finally
            {
                DetachNewlyAddedEvents(previouslyTrackedEvents);
            }
        }, ct);

    private HashSet<AdminRealtimeOutboxEventEntity> CaptureTrackedEvents()
    {
        var events = new HashSet<AdminRealtimeOutboxEventEntity>(ReferenceEqualityComparer.Instance);
        events.UnionWith(context.ChangeTracker
            .Entries<AdminRealtimeOutboxEventEntity>()
            .Select(entry => entry.Entity));
        return events;
    }

    private void DetachNewlyAddedEvents(IReadOnlySet<AdminRealtimeOutboxEventEntity> previouslyTrackedEvents)
    {
        // A worker can publish many events from one scope. Release only the rows this publish owned.
        foreach (var entry in context.ChangeTracker.Entries<AdminRealtimeOutboxEventEntity>()
                     .Where(entry => !previouslyTrackedEvents.Contains(entry.Entity)))
        {
            entry.State = Microsoft.EntityFrameworkCore.EntityState.Detached;
        }
    }
}
