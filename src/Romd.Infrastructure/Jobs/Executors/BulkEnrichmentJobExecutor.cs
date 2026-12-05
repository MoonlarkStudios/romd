using System.Runtime.CompilerServices;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Romd.Admin.Application.Configuration;
using Romd.Admin.Application.Dashboard;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Source.Platform;
using Romd.Admin.Application.Titles;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Admin.Application.Titles.ReadModels;
using Romd.Application.Common.Security;
using Romd.Domain.Catalog;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Platform;

namespace Romd.Infrastructure.Jobs.Executors;

public sealed class BulkEnrichmentJobExecutor(
    ITitleAggregateReader titleAggregates,
    ITitleEnrichmentStatusReader enrichmentStatus,
    IPlatformRepository platformRepo,
    IEnrichmentOrchestrator orchestrator,
    IStatsNotifier statsNotifier,
    IOptions<EnrichmentOptions> options,
    ILogger<BulkEnrichmentJobExecutor> logger,
    IServiceScopeFactory scopes, TimeProvider clock) : IJobExecutor<BulkEnrichmentJob>
{
    private readonly EnrichmentOptions _options = options.Value;

    public async Task ExecuteAsync(BulkEnrichmentJob job, JobContext context)
    {
        var ct = context.CancellationToken;

        if (job.ArtworkTitleIds is { } ids)
        {
            foreach (var id in ids.Skip(job.ProcessedCount))
            {
                ct.ThrowIfCancellationRequested();
                await InTitleScopeAsync(job, context,
                    (processor, owned) => processor.ProcessArtworkAsync(job, owned, id));
                if (context.DeferredUntil is not null)
                    return;
                await context.CheckpointAsync(ct);
            }
            return;
        }

        var platform = job.PlatformId.HasValue
            ? await platformRepo.GetByIdAsync(job.PlatformId.Value, ct)
            : null;

        if (platform is null)
        {
            throw new InvalidOperationException($"Platform {job.PlatformId} not found");
        }

        // A deferred run starts again here. A title whose failure this run recorded is not sent again. Nor is a title
        // whose outcome committed since the run started, by this run or a single-title job, unless this run left it
        // unresolved and its latest outcome is a failed attempt. Held titles are selected in the same read whatever
        // their status, so a single-title failure cannot drop one, and a newer result of any other kind supersedes it.
        // A held title not sent again is released. The total is what this run has counted plus what remains, so
        // progress never exceeds it.
        var failedTitleIds = job.Errors.Select(error => error.EntityId).OfType<int>().ToHashSet();
        var heldTitleIds = job.UnresolvedTitleIds;
        var titles = (await enrichmentStatus.GetCandidatesAsync(platform.Id, job.Scope, heldTitleIds, ct))
            .Where(title => (heldTitleIds.Contains(title.TitleId) && title.IsFailed)
                || !(title.LastEnrichedAt >= job.StartedAt))
            .Where(title => !failedTitleIds.Contains(title.TitleId))
            .ToList();
        job.RetainUnresolved(titles.Select(title => title.TitleId));

        job.SetTotalTitles(job.ProcessedCount + titles.Count);
        await context.CheckpointAsync(ct);

        if (titles.Count == 0)
        {
            logger.LogInformation(
                "Bulk enrichment for platform {Platform}: no titles need enrichment",
                platform.ShortName);
            return;
        }

        logger.LogInformation(
            "Bulk enrichment for platform {Platform}: processing {Count} titles",
            platform.ShortName, titles.Count);

        // Sort: owned titles first (prioritize titles with ROM files)
        var sortedTitles = titles
            .OrderByDescending(t => t.HasLocalPayload)
            .ThenBy(t => t.Name)
            .ToList();

        var unresolved = await EnrichAsync(job, context, platform, sortedTitles);
        // A single-title job holding an item usually finishes long before the run does, and an item whose snapshot a
        // failed single-title attempt made stale only needs a fresh one, so retry once in this run.
        if (unresolved.Count > 0 && context.DeferredUntil is null)
            unresolved = await EnrichAsync(job, context, platform, unresolved);
        if (context.DeferredUntil is not null)
            return;
        if (unresolved.Count > 0)
        {
            // The next durable attempt selects the held titles again; waiting on them spends no retry budget.
            context.RequestCapacityDeferral(clock.GetUtcNow().Add(JobContext.CapacityRetryDelay()),
                $"Single-title enrichment left {unresolved.Count} title(s) from this run unresolved.");
            return;
        }

        logger.LogInformation(
            "Bulk enrichment for platform {Platform} complete: {Enriched} enriched, {NotFound} not found, {Failed} failed, {Skipped} skipped",
            platform.ShortName, job.EnrichedCount, job.NotFoundCount, job.FailedCount, job.SkippedCount);

        // Flag affected libraries for rematerialization after enrichment (genre/rating may change)
        if (job.EnrichedCount > 0)
        {
            // Enrichment downloaded/replaced media in CAS — refresh storage stats once for the whole job.
            try
            {
                await statsNotifier.NotifyStorageChangedAsync(CancellationToken.None);
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Failed to send storage notification after bulk enrichment for platform {Platform}", platform.ShortName);
            }
        }
    }

    /// <summary>Streams candidates through the orchestrator and returns those left unresolved for a later retry.</summary>
    private async Task<List<EnrichmentCandidate>> EnrichAsync(BulkEnrichmentJob job, JobContext context,
        Platform platform, List<EnrichmentCandidate> candidates)
    {
        var ct = context.CancellationToken;
        var unresolved = new List<EnrichmentCandidate>();
        // Keep only titles still awaiting a result from the orchestrator's current window.
        var pendingTitles = new Dictionary<int, (Title Title, HashSet<int> OriginalMediaFileIds)>();

        TitleDeferral? deferral = null;
        int processedSinceCheckpoint = 0;

        // Drain accepted results from the current window once a title defers. The input
        // stops before the orchestrator can start provider work on another window.
        await foreach ((int titleId, var result) in orchestrator.EnrichStreamAsync(
                           LoadAndFilterTitlesAsync(job, candidates, platform, pendingTitles, () => deferral is not null, ct), ct))
        {
            await using var ownedResult = result;
            // Transfer both the aggregate and cleanup snapshot out of the pending window before
            // processing. Success, failure, and artwork deferral must not retain finished titles.
            if (!pendingTitles.Remove(titleId, out var pending))
            {
                continue;
            }
            if (result.Throttle is { } throttle)
            {
                RememberDeferral(titleId, new(throttle.RetryAt, ProviderThrottleDeferral.Reason(throttle), throttle.RequestRejected));
                continue;
            }
            var title = pending.Title;
            // Results are processed sequentially. A later scope cleanup failure must not
            // count an acknowledged result a second time as a processing failure.
            int processedBefore = job.ProcessedCount;
            bool newlyHeld = false;
            bool artworkDeferred = false;

            try
            {
                bool resolved = true;
                await InTitleScopeAsync(job, context,
                    async (processor, owned) => resolved = await processor.ProcessResultAsync(job, owned, title, platform,
                        result, pending.OriginalMediaFileIds), wait =>
                    {
                        artworkDeferred = true;
                        RememberDeferral(titleId, wait);
                    });
                if (artworkDeferred)
                    continue;
                if (!resolved)
                {
                    // Hold the title now so any deferral that ends this run, including a later item's artwork
                    // deferral, sends it again.
                    newlyHeld = !job.UnresolvedTitleIds.Contains(title.Id);
                    job.HoldUnresolved([title.Id]);
                    unresolved.Add(candidates.First(candidate => candidate.TitleId == title.Id));
                }
                else
                    job.ReleaseUnresolved(title.Id);
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (JobExecutionOwnershipLostException)
            {
                throw;
            }
            catch (Exception ex)
            {
                if (job.ProcessedCount == processedBefore && !artworkDeferred)
                {
                    logger.LogWarning(ex,
                        "Failed to process enrichment result for title '{TitleName}' (ID: {TitleId})",
                        title.Name, title.Id);
                    job.RecordFailed(title.Id, title.Name, ex.Message, JobErrorReason.ProcessingError, occurredAt: clock.GetUtcNow());
                }
                else
                {
                    logger.LogWarning(ex,
                        "Scoped cleanup failed after the enrichment outcome or deferral for title '{TitleName}' (ID: {TitleId})",
                        title.Name, title.Id);
                }
            }

            processedSinceCheckpoint++;
            // Save a new hold at once, even while stopping: a stop before the batch checkpoint would lose it, and a
            // failed attempt the holder commits next would then drop the title from the redelivered run. This closes
            // that window only after the hold write. It follows the commit that left the title unresolved, so a stop
            // between the two still drops the title, as for one the run never reached. A release waits for the batch
            // checkpoint: redelivery releases a stale hold, or sends its title once more if its latest outcome is a
            // failed attempt.
            if (newlyHeld)
            {
                await context.CheckpointAsync(CancellationToken.None);
                processedSinceCheckpoint = 0;
            }
            else if (processedSinceCheckpoint >= _options.PersistenceBatchSize)
            {
                await context.CheckpointAsync(ct);
                processedSinceCheckpoint = 0;
            }
        }

        // Final checkpoint
        if (processedSinceCheckpoint > 0)
        {
            await context.CheckpointAsync(CancellationToken.None);
        }
        deferral?.Apply(context);
        return unresolved;

        void RememberDeferral(int titleId, TitleDeferral next)
        {
            // Preserve ownership of this unfinished title across a newer interactive failure. The
            // batched checkpoint and the durable deferral both persist the hold with job progress.
            job.HoldUnresolved([titleId]);
            if (deferral is not { } prior)
            {
                deferral = next;
                return;
            }
            // A single handoff must respect all unfinished titles while counting a wire rejection only once.
            var counted = prior.Counted || next.Counted;
            var reason = prior.Counted ? prior.Reason : next.Reason;
            deferral = new(prior.Until > next.Until ? prior.Until : next.Until, reason, counted);
        }
    }

    private async IAsyncEnumerable<(Title Title, Platform Platform)> LoadAndFilterTitlesAsync(
        BulkEnrichmentJob job,
        List<EnrichmentCandidate> candidates,
        Platform platform,
        Dictionary<int, (Title Title, HashSet<int> OriginalMediaFileIds)> pendingTitles,
        Func<bool> stopLoading,
        [EnumeratorCancellation] CancellationToken ct)
    {
        foreach (var candidate in candidates)
        {
            if (stopLoading())
                yield break;
            job.SetCurrentItem(candidate.Name);

            var title = await titleAggregates.GetAggregateAsync(candidate.TitleId, ct);
            // A newer interactive result may have committed since selection, including while a held item waited to retry.
            if (title is null || title.EnrichmentStatus is EnrichmentStatus.Completed or EnrichmentStatus.NotFound ||
                (title.EnrichmentStatus != EnrichmentStatus.Failed && title.LastEnrichedAt >= job.StartedAt))
            {
                job.RecordSkipped();
                job.ReleaseUnresolved(candidate.TitleId);
                continue;
            }

            pendingTitles[title.Id] = (title, title.Media.Select(m => m.FileId).ToHashSet());
            yield return (title, platform);
        }
    }

    private async Task InTitleScopeAsync(BulkEnrichmentJob job, JobContext parent,
        Func<BulkEnrichmentTitleProcessor, JobContext, Task> process, Action<TitleDeferral>? rememberDeferral = null)
    {
        await using var scope = scopes.CreateAsyncScope();
        var services = scope.ServiceProvider;
        if (services.GetService<IAuditContext>() is JobAuditContext audit)
            audit.SetActor(job.CreatedByUserId);
        var fence = JobExecutionFenceScope.Current;
        var guard = fence is not null ? services.GetRequiredService<IJobExecutionMutationGuard>() : null;
        string? countedReason = null;
        string? capacityReason = null;
        var owned = new JobContext(parent.WorkspacePath, parent.CheckpointAsync, parent.CancellationToken,
            async token =>
            {
                await parent.EnsureExecutionOwnershipAsync(token);
                return true;
            },
            (mutation, token) => fence is { } claim
                ? guard!.ExecuteAsync(claim.JobId, claim.Token, mutation, token)
                : parent.ExecuteOwnedMutationAsync(mutation, token),
            parent.JobId, (reason, _) => countedReason = reason,
            parent.ReportProgress, reason => capacityReason = reason);
        try
        {
            await process(services.GetRequiredService<BulkEnrichmentTitleProcessor>(), owned);
        }
        finally
        {
            if (owned.DeferredUntil is { } due)
            {
                var wait = new TitleDeferral(due, countedReason ?? capacityReason ?? "Temporary artwork failure.", countedReason is not null);
                if (rememberDeferral is null)
                    wait.Apply(parent);
                else
                    rememberDeferral(wait);
            }
        }
    }

    private readonly record struct TitleDeferral(DateTimeOffset Until, string Reason, bool Counted)
    {
        public void Apply(JobContext context)
        {
            if (Counted)
                context.RequestDeferral(Until, Reason);
            else
                context.RequestCapacityDeferral(Until, Reason);
        }
    }
}
