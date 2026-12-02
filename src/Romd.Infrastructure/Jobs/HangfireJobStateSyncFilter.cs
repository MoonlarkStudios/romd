using System.Text.Json;
using Hangfire.States;
using Hangfire.Storage;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Realtime;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Application.Common.Systems;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Realtime;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Realtime;

namespace Romd.Infrastructure.Jobs;

public sealed class HangfireJobStateSyncFilter(
    IServiceScopeFactory scopeFactory,
    TimeProvider timeProvider,
    ILogger<HangfireJobStateSyncFilter> logger) : IApplyStateFilter
{
    public void OnStateApplied(ApplyStateContext context, IWriteOnlyTransaction transaction)
    {
        if (context.NewState is not FailedState failedState ||
            !TryGetRomdJobId(context.BackgroundJob.Job.Args, out var jobId))
        {
            return;
        }

        try
        {
            using var scope = scopeFactory.CreateScope();
            var dbContext = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            using var applicationTransaction = dbContext.Database.BeginTransaction();
            // Serialize the transport failure with checkpoints and claim handoffs before reading.
            dbContext.Jobs.Where(job => job.Id == jobId)
                .ExecuteUpdate(setters => setters.SetProperty(job => job.UpdatedAt, job => job.UpdatedAt));
            var job = dbContext.Jobs
                .AsTracking()
                .FirstOrDefault(j => j.Id == jobId);

            if (job is null)
            {
                logger.LogWarning(
                    "Hangfire job {HangfireJobId} failed, but ROMD job {JobId} was not found",
                    context.BackgroundJob.Id,
                    jobId);
                return;
            }

            if (job.CompletedAt is not null
                || job.HangfireJobId != context.BackgroundJob.Id
                || (job.ExecutionFenceToken != null && job.ExecutionLeaseExpiresAtUtc > timeProvider.GetUtcNow()))
            {
                return;
            }

            if (job is MetadataRematerializationJobEntity or MediaReconciliationJobEntity or ProviderIdentityFingerprintRefreshJobEntity)
            {
                // Scheduler exhaustion cannot prove that the native run stopped or release its source.
                // Durable dispatch resumes the fenced executor, which owns terminal reconciliation.
                var retryAt = timeProvider.GetUtcNow().AddSeconds(30);
                job.ExecutionFenceToken = null;
                job.ExecutionLeaseExpiresAtUtc = null;
                job.HangfireJobId = null;
                job.NextAttemptAtUtc = retryAt;
                job.LastDeferralError = job switch
                {
                    MetadataRematerializationJobEntity => "Metadata transport failed; awaiting durable reconciliation.",
                    ProviderIdentityFingerprintRefreshJobEntity => "Fingerprint refresh transport failed; awaiting durable redispatch.",
                    _ => "Media transport failed; awaiting durable reconciliation."
                };
                int reset = dbContext.JobDispatches.Where(dispatch => dispatch.JobId == jobId)
                    .ExecuteUpdate(setters => setters.SetProperty(dispatch => dispatch.DeliveredAtUtc, (DateTimeOffset?)null)
                        .SetProperty(dispatch => dispatch.ClaimToken, (Guid?)null)
                        .SetProperty(dispatch => dispatch.LeaseExpiresAtUtc, (DateTimeOffset?)null)
                        .SetProperty(dispatch => dispatch.HangfireJobId, (string?)null)
                        .SetProperty(dispatch => dispatch.AvailableAtUtc, retryAt));
                if (reset != 1)
                    throw new InvalidOperationException("Durable recovery requires exactly one dispatch row.");
                dbContext.SaveChanges();
                applicationTransaction.Commit();
                return;
            }

            if (job is UploadJobEntity uploadRow)
            {
                var upload = uploadRow.ToDomain();
                if (upload.CanReconcileRecordedOutcomes)
                {
                    var outcomes = dbContext.JobItems.Where(item => item.JobId == job.Id)
                        .OrderBy(item => item.CreatedAt).ThenBy(item => item.Id)
                        .AsEnumerable().Select(item => item.ToDomain()).ToArray();
                    if (upload.TryRestoreRecordedIngestionProgress(outcomes))
                        uploadRow.SetIngestionProgress(upload);
                }
            }

            job.Phase = "Failed";
            job.NextAttemptAtUtc = null;
            job.ExecutionFenceToken = null;
            job.ExecutionLeaseExpiresAtUtc = null;
            var failedAt = new DateTimeOffset(failedState.FailedAt);

            job.CompletedAt = failedAt;
            job.CurrentItem = null;
            job.ErrorsJson = AppendFailure(job.ErrorsJson, GetFailureMessage(failedState), failedAt);
            var now = timeProvider.GetUtcNow();
            job.UpdatedAt = now;
            var keys = new SystemKeys(dbContext.Platforms.Where(x => x.CanonicalKey != null).ToDictionary(x => x.Id, x => x.CanonicalKey!));

            dbContext.AdminRealtimeOutboxEvents.Add(new AdminRealtimeOutboxEventEntity
            {
                EventType = AdminRealtimeEventTypes.JobUpdated,
                PayloadJson = AdminRealtimePayloadSerializer.Serialize(ToDomain(job).ToContract(keys, now)),
                SchemaVersion = AdminRealtimeSchemaVersions.CurrentFor(AdminRealtimeEventTypes.JobUpdated),
                CreatedAtUtc = now,
                AvailableAtUtc = now
            });

            if (job is ArtworkImportJobEntity artwork)
                dbContext.ArtworkSelections
                    .Where(selection => selection.TitleId == artwork.TitleId && selection.Role == artwork.Role &&
                        selection.Revision == artwork.SelectionRevision && selection.PendingRequestId == artwork.Id)
                    .ExecuteUpdate(setters => setters.SetProperty(selection => selection.PendingRequestId, (Guid?)null));

            dbContext.SaveChanges();
            applicationTransaction.Commit();
        }
        catch (Exception ex)
        {
            logger.LogError(
                ex,
                "Failed to sync Hangfire failed state for job {HangfireJobId}",
                context.BackgroundJob.Id);
        }
    }

    public void OnStateUnapplied(ApplyStateContext context, IWriteOnlyTransaction transaction)
    {
    }

    private static bool TryGetRomdJobId(IReadOnlyList<object> args, out Guid jobId)
    {
        jobId = default;
        return args.Count > 0 && args[0] is Guid id && (jobId = id) != Guid.Empty;
    }

    private static string GetFailureMessage(FailedState failedState)
        => failedState.Exception.Message is { Length: > 0 } message
            ? message
            : failedState.Reason ?? "Hangfire job failed";

    private static string AppendFailure(string errorsJson, string message, DateTimeOffset failedAt)
    {
        List<JobError> errors;

        try
        {
            errors = JsonSerializer.Deserialize<List<JobError>>(errorsJson) ?? [];
        }
        catch (JsonException)
        {
            errors = [];
        }

        errors.Add(new JobError("job", message, failedAt));
        return JsonSerializer.Serialize(errors);
    }

    private static Job ToDomain(JobEntity entity) =>
        entity switch
        {
            UploadJobEntity upload => upload.ToDomain(),
            ReplaceDatJobEntity replace => replace.ToDomain(),
            EnrichmentJobEntity enrichment => enrichment.ToDomain(),
            ArtworkCompletionJobEntity completion => completion.ToDomain(),
            MetadataRematerializationJobEntity metadata => metadata.ToDomain(),
            BulkEnrichmentJobEntity bulk => bulk.ToDomain(),
            ExportJobEntity export => export.ToDomain(),
            MaterializationJobEntity materialization => materialization.ToDomain(),
            ArtworkImportJobEntity artwork => artwork.ToDomain(),
            _ => throw new InvalidOperationException($"Unknown job type: {entity.JobType}")
        };
}
