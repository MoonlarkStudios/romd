using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Romd.Admin.Application.Artwork;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Configuration;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Source.Platform;
using Romd.Admin.Application.Storage.Files;
using Romd.Admin.Application.Titles;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Domain.Catalog;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Platform;

namespace Romd.Infrastructure.Jobs.Executors;

/// <summary>
/// Publishes one bulk enrichment result in a short-lived scope. Provider streaming keeps its own
/// lifetime; tracked title, media and artwork rows are released when this processor's scope ends.
/// </summary>
public sealed class BulkEnrichmentTitleProcessor(
    ITitleAggregateReader titleAggregates,
    ITitleMetadataStore titleMetadata,
    ITitleRowLock titleLock,
    ITitleEnrichmentLock enrichmentLock,
    IEnrichmentJobRepository enrichmentJobs,
    IPlatformRepository platformRepo,
    IFileStorageService fileStorage,
    IUnitOfWork unitOfWork,
    IJobNotifier notifier,
    ILibraryMaterializationService materializationService,
    IOptions<EnrichmentOptions> options,
    ILogger<BulkEnrichmentTitleProcessor> logger,
    IAutomaticArtworkService artwork,
    TimeProvider clock,
    IArtworkAcquisitionStore? acquisition = null)
{
    private readonly EnrichmentOptions _options = options.Value;

    public async Task ProcessArtworkAsync(BulkEnrichmentJob job, JobContext context, int titleId)
    {
        var ct = context.CancellationToken;
        var title = await titleAggregates.GetAggregateAsync(titleId, ct);
        var platform = title is null ? null : await platformRepo.GetByIdAsync(title.PlatformId, ct);
        if (title is null || platform is null)
        {
            job.RecordSkipped();
            return;
        }
        job.SetCurrentItem(title.Name);
        await artwork.FillAsync(title, platform, context, ct);
        if (context.DeferredUntil is not null)
            return;
        if (acquisition is not null)
        {
            var outcomes = await acquisition.GetOutcomesAsync(titleId, ct);
            foreach (var outcome in outcomes.Outcomes)
                job.RecordArtworkOutcome(outcome.Role, outcome.Status);
        }
        job.RecordEnriched();
    }

    /// <summary>
    ///     Records the item's outcome and returns true, or returns false without recording when another enrichment
    ///     writer holds the title, a single-title job may still produce its outcome, or a newer attempt failed after
    ///     this snapshot loaded, leaving the item retryable.
    /// </summary>
    public async Task<bool> ProcessResultAsync(BulkEnrichmentJob job, JobContext context, Title title,
        Platform platform, OrchestrationResult result, IReadOnlySet<int> originalMediaFileIds)
    {
        var ct = context.CancellationToken;
        var snapshotOutcomeAt = title.LastEnrichedAt;
        bool hasProviderMetadata = result.Enriched || result.ProvisionalMetadata.Count > 0;
        // Persist provider contributions before artwork acquisition can defer. Keep the title
        // nonterminal until artwork finishes so crash recovery revisits this title.
        if (hasProviderMetadata)
        {
            var contribution = await CommitTitleAsync(context, title.Id, snapshotOutcomeAt, async token =>
            {
                if (result.StagedMedia.Count > 0)
                {
                    if (!await titleLock.LockAsync(title.Id, token))
                        throw new InvalidOperationException("Title was removed during enrichment.");
                    var publication = await fileStorage.PublishStagedAsync(result.StagedMedia.Select(media => media.File).ToArray(), token);
                    if (publication.RequiresFlush)
                        await unitOfWork.FlushAsync(token);
                    title.AttachPublishedMedia(result.StagedMedia, publication.ReadAfterFlush(), clock.GetUtcNow());
                }
                await titleMetadata.ApplyEnrichmentStagedAsync(title, token);
                if (result.ProvisionalMetadata.Count > 0)
                    await titleMetadata.ApplyProvisionalMetadataStagedAsync(title, result.ProvisionalMetadata, token);
                if (result.Enriched)
                    await materializationService.FlagAffectedLibrariesAsync(platform.Id, token);
            }, ct);
            if (contribution != TitleCommit.Written)
                return Settle(job, contribution);
            title = await titleAggregates.GetAggregateAsync(title.Id, ct)
                ?? throw new InvalidOperationException("Title was removed during enrichment.");

            // The contribution commit releases the enrichment lock. Reload for its revision, but retain
            // the original outcome timestamp so an interactive commit in that gap wins or is retried.
            switch (BulkEnrichmentStaleSnapshotPolicy.ResolveNewerOutcome(snapshotOutcomeAt, title.LastEnrichedAt,
                title.EnrichmentStatus == EnrichmentStatus.Failed))
            {
                case BulkEnrichmentStaleSnapshotResolution.Superseded:
                    return Settle(job, TitleCommit.Superseded);
                case BulkEnrichmentStaleSnapshotResolution.Unresolved:
                    return false;
            }
        }
        await artwork.FillAsync(title, platform, context, ct, result.ArtworkResults);
        if (context.DeferredUntil is not null)
            return true;
        var occurredAt = clock.GetUtcNow();
        ApplyTitleResult(title, result, occurredAt);
        var outcome = await CommitTitleAsync(context, title.Id, snapshotOutcomeAt, async mutationCt =>
        {
            if (hasProviderMetadata)
                await titleMetadata.UpdateMaterializedMetadataStagedAsync(title, mutationCt);
            else
            {
                if (result.StagedMedia.Count > 0)
                {
                    if (!await titleLock.LockAsync(title.Id, mutationCt))
                        throw new InvalidOperationException("Title was removed during enrichment.");
                    var publication = await fileStorage.PublishStagedAsync(result.StagedMedia.Select(media => media.File).ToArray(), mutationCt);
                    if (publication.RequiresFlush)
                        await unitOfWork.FlushAsync(mutationCt);
                    title.AttachPublishedMedia(result.StagedMedia, publication.ReadAfterFlush(), clock.GetUtcNow());
                }
                await titleMetadata.ApplyEnrichmentStagedAsync(title, mutationCt);
            }
        }, ct);
        if (outcome != TitleCommit.Written)
            return Settle(job, outcome);
        // An unacknowledged final write is a processing failure, not an enriched/not-found
        // outcome. The executor records that failure once; only this successful await advances progress.
        RecordResult(job, title, result, occurredAt);

        if (result.Enriched)
        {
            int? coverMediaId = title.Media
                .FirstOrDefault(m => m.Type == MediaType.Cover)?.Id;
            try
            {
                await notifier.NotifyTitleEnrichedAsync(title.Id, platform.Id, coverMediaId, ct);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception error)
            {
                logger.LogWarning(error, "Failed to notify after enrichment committed for title {TitleId}", title.Id);
            }
        }

        // Cleanup replaced media
        var currentMediaFileIds = title.Media.Select(m => m.FileId).ToHashSet();
        foreach (int fileId in originalMediaFileIds.Except(currentMediaFileIds))
        {
            try
            {
                await fileStorage.DeleteIfUnreferencedAsync(fileId, ct);
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex,
                    "Failed to cleanup replaced media file {FileId} for title {TitleId}",
                    fileId, title.Id);
            }
        }
        return true;
    }

    /// <summary>
    ///     Writes the title only while no other enrichment writer holds it. A stale snapshot is superseded once a
    ///     newer result has committed and unresolved after a newer failed attempt or while a single-title job is
    ///     active; otherwise it fails.
    /// </summary>
    private async Task<TitleCommit> CommitTitleAsync(JobContext context, int titleId, DateTimeOffset? snapshotOutcomeAt,
        Func<CancellationToken, Task> write, CancellationToken ct)
    {
        bool held = false;
        try
        {
            await context.ExecuteOwnedMutationAsync(async token =>
            {
                held = !await enrichmentLock.TryLockInTransactionAsync(titleId, token);
                if (!held)
                    await write(token);
            }, ct);
        }
        catch (PersistenceConflictException)
        {
            switch (await ResolveStaleSnapshotAsync(titleId, snapshotOutcomeAt, ct))
            {
                case BulkEnrichmentStaleSnapshotResolution.Superseded:
                    return TitleCommit.Superseded;
                case BulkEnrichmentStaleSnapshotResolution.Unresolved:
                    return TitleCommit.Unresolved;
                default:
                    throw;
            }
        }
        return held ? TitleCommit.Unresolved : TitleCommit.Written;
    }

    /// <summary>Classifies a stale snapshot; a failed follow-up read keeps the original conflict as the outcome.</summary>
    private async Task<BulkEnrichmentStaleSnapshotResolution> ResolveStaleSnapshotAsync(int titleId,
        DateTimeOffset? snapshotOutcomeAt, CancellationToken ct)
    {
        try
        {
            var current = await titleAggregates.GetAggregateAsync(titleId, ct);
            bool singleTitleJobActive = await enrichmentJobs.GetActiveForTitleAsync(titleId, ct) is not null;
            return BulkEnrichmentStaleSnapshotPolicy.Resolve(snapshotOutcomeAt, current?.LastEnrichedAt,
                current?.EnrichmentStatus == EnrichmentStatus.Failed, singleTitleJobActive);
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            logger.LogWarning(error,
                "Could not classify the stale enrichment snapshot of title {TitleId}; recording the conflict", titleId);
            return BulkEnrichmentStaleSnapshotResolution.Conflict;
        }
    }

    private static bool Settle(BulkEnrichmentJob job, TitleCommit commit)
    {
        if (commit == TitleCommit.Unresolved)
            return false;
        job.RecordSkipped();
        return true;
    }

    private enum TitleCommit
    {
        Written,
        Superseded,
        Unresolved
    }

    private void ApplyTitleResult(Title title, OrchestrationResult result, DateTimeOffset occurredAt)
    {
        if (result.Enriched)
        {
            bool hasConfirmedLink = title.ExternalIds.Any(e => e.IsConfirmed);
            if (hasConfirmedLink || result.BestConfidence >= _options.MinimumAutoEnrichConfidence)
            {
                title.MarkEnrichmentCompleted(occurredAt);
            }
            else
            {
                title.MarkEnrichmentLowConfidence(occurredAt);
            }
        }
        else if (result.ProvisionalMetadata.Count > 0)
        {
            title.MarkEnrichmentLowConfidence(occurredAt);
        }
        else if (result.AllErrored)
        {
            title.MarkEnrichmentFailed(occurredAt);
        }
        else
        {
            title.MarkEnrichmentNotFound(occurredAt);
        }
    }

    private static void RecordResult(BulkEnrichmentJob job, Title title, OrchestrationResult result, DateTimeOffset occurredAt)
    {
        if (result.Enriched || result.ProvisionalMetadata.Count > 0)
            job.RecordEnriched();
        else if (result.AllErrored)
            job.RecordFailed(title.Id, title.Name, "All providers failed", JobErrorReason.ProviderError, occurredAt);
        else
            job.RecordNotFound();
    }
}
