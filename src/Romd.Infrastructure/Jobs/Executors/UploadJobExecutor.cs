using Romd.Admin.Application.Titles.Commands.QueueBulkEnrichmentJob;
using Romd.Application.Common.Cqrs;
using System.Diagnostics;
using ErrorOr;
using System.Runtime.ExceptionServices;
using Romd.Application.Common.Content;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Extraction;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Rom.Commands.IngestRom;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Admin.Application.Titles;
using Romd.Domain.Identity;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs.Processors;
using Romd.Persistence.Identity;

namespace Romd.Infrastructure.Jobs.Executors;

public sealed partial class UploadJobExecutor : IJobExecutor<UploadJob>
{
    private const int _progressSaveInterval = 50;

    private readonly IFileClassifier _classifier;
    private readonly ImportSourceSkips _sourceSkips;
    private readonly DatProcessor _datProcessor;
    private readonly ICommandHandler<QueueBulkEnrichmentJobCommand, Guid> _enrichmentAcceptance;
    private readonly ArchiveExtractionStep _extraction;
    private readonly PathImportStaging _staging;
    private readonly ILogger<UploadJobExecutor> _logger;
    private readonly IEnumerable<IMetadataProvider> _metadataProviders;
    private readonly RomProcessor _romProcessor;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly UserManager<RomdUser> _userManager;
    private readonly TimeProvider _clock;

    public UploadJobExecutor(
        ArchiveExtractionStep extraction,
        PathImportStaging staging,
        IFileClassifier classifier,
        DatProcessor datProcessor,
        RomProcessor romProcessor,
        UserManager<RomdUser> userManager,
        ICommandHandler<QueueBulkEnrichmentJobCommand, Guid> enrichmentAcceptance,
        IEnumerable<IMetadataProvider> metadataProviders,
        IServiceScopeFactory scopeFactory,
        ILogger<UploadJobExecutor> logger,
        TimeProvider? clock = null)
    {
        _extraction = extraction;
        _staging = staging;
        _classifier = classifier;
        _datProcessor = datProcessor;
        _romProcessor = romProcessor;
        _userManager = userManager;
        _enrichmentAcceptance = enrichmentAcceptance;
        _metadataProviders = metadataProviders;
        _scopeFactory = scopeFactory;
        _logger = logger;
        _clock = clock ?? TimeProvider.System;
        _sourceSkips = new(scopeFactory, _clock);
    }

    public async Task ExecuteAsync(UploadJob job, JobContext context)
    {
        var ct = context.CancellationToken;
        var workDirectory = context.WorkspacePath
            ?? throw new InvalidOperationException("Upload job requires a workspace");
        IReadOnlyDictionary<string, string>? freshArchiveRoots = null;

        if (job.TrackedOnly)
        {
            using var scope = _scopeFactory.CreateScope();
            if (!await scope.ServiceProvider.GetRequiredService<ITrackedTitleReader>().HasTrackedAsync(cancellationToken: ct))
                throw new InvalidOperationException("Track at least one title before importing tracked-title ROMs.");
        }

        // Re-entry dispatches on the durable phase. A path import is accepted with an empty
        // workspace: the worker copies its source here, keeping recorded copies of unchanged sources on redelivery.
        if (job.PhaseEnum == UploadPhase.Copying)
        {
            _logger.LogInformation("Job {Id}: Copying the server-local import source", job.Id);
            using var copyGate = new SemaphoreSlim(1);
            ErrorOr<PathImportStaging.StagedSource> staged = default;
            try
            {
                await WithHeartbeatAsync(async token =>
                {
                    async Task OnFileAsync(string path, CancellationToken updateToken)
                    {
                        await copyGate.WaitAsync(updateToken);
                        try
                        { job.SetCurrentItem(path); }
                        finally { copyGate.Release(); }
                    }

                    bool useSourceIndex = CanReuseImportSources(job);
                    var recovered = useSourceIndex ? await _sourceSkips.TryRecoverAsync(job, workDirectory, token) : null;
                    if (recovered is not null)
                    {
                        staged = recovered;
                        return;
                    }

                    staged = await _staging.StageAsync(job, workDirectory, OnFileAsync, token, useSourceIndex);
                    if (staged.IsError)
                        return;
                    var uncachedArchivePaths = staged.Value.UncachedArchivePaths;
                    bool retryWithoutCache = staged.Value.NeedsUncachedRetry;
                    if (staged.Value.Manifest is { } manifest && manifest.UnchangedEntries().Any())
                    {
                        bool allowCachedUnidentified = job.AllowUnidentified && await CanUserUploadUnidentifiedRomsAsync(job.CreatedByUserId);
                        retryWithoutCache = !await _sourceSkips.TryRecordUnchangedOutcomesAsync(job, manifest, allowCachedUnidentified, token);
                    }
                    if (retryWithoutCache)
                    {
                        staged = await _staging.StageAsync(job, workDirectory, OnFileAsync, token,
                            useSourceIndex, deferLooseMatches: true, deferArchiveMatches: true,
                            uncachedArchivePaths: uncachedArchivePaths);
                        if (!staged.IsError && staged.Value.NeedsUncachedRetry)
                            staged = await _staging.StageAsync(job, workDirectory, OnFileAsync, token,
                                useSourceIndex, deferLooseMatches: true);
                    }
                }, async token =>
                {
                    await copyGate.WaitAsync(token);
                    try
                    { await context.CheckpointAsync(token); }
                    finally { copyGate.Release(); }
                }, ct);
            }
            catch (IOException ex) when (ex is not PathTooLongException)
            {
                // Only recorded copies stay; the source is only read. Retry the remaining copies later.
                ct.ThrowIfCancellationRequested();
                context.RequestDeferral(_clock.GetUtcNow().Add(JobContext.UploadRetryDelay(job.DeferralCount)), ex.Message);
                _logger.LogWarning(ex, "Job {Id} deferred after copying its import source failed", job.Id);
                return;
            }
            catch (UploadOutcomeUncertainException ex)
            {
                ct.ThrowIfCancellationRequested();
                context.RequestDeferral(_clock.GetUtcNow().Add(JobContext.UploadRetryDelay(job.DeferralCount)), ex.Message);
                _logger.LogWarning(ex, "Job {Id} deferred while settling unchanged source outcomes", job.Id);
                return;
            }
            if (staged.IsError)
                throw new JobPermanentFailureException(staged.FirstError.Description);
            if (!staged.Value.HasFiles)
            {
                job.RecordCopyIssues(staged.Value.Issues);
                throw new JobPermanentFailureException("No files could be copied from the import source.");
            }
            job.BeginExtraction(staged.Value.Issues);
            await context.CheckpointAsync(ct);
        }

        // Extraction has its own worker-owned checkpoint; ingestion never re-extracts files
        // that completed imports reference.
        if (job.PhaseEnum == UploadPhase.Extracting)
        {
            _logger.LogInformation("Job {Id}: Starting extraction", job.Id);
            using var extractionGate = new SemaphoreSlim(1);
            async Task CheckpointExtractionAsync(CancellationToken token)
            {
                try
                { await context.CheckpointAsync(token); }
                catch (Exception ex) when (ex is not (OperationCanceledException or JobExecutionOwnershipLostException))
                {
                    // A failed DB/notification acknowledgement cannot discard the accepted
                    // inputs or a completed filesystem checkpoint. Let the runner redeliver.
                    context.RequestDeferral(_clock.GetUtcNow().Add(JobContext.UploadRetryDelay(job.DeferralCount)), ex.Message);
                    throw;
                }
            }
            try
            {
                await WithHeartbeatAsync(async token =>
                {
                    string manifestPath = ImportManifest.PathForWorkspace(workDirectory);
                    var manifest = await ImportManifest.ReadAsync(manifestPath, token);
                    if (manifest is { IsSupportedVersion: true } && manifest.UnchangedEntries().Any() &&
                        manifest.Entries.All(entry => entry.Kind != ImportManifestEntryKind.Workspace))
                        return;
                    bool serverMove = job.ImportMove && manifest is { IsSupportedVersion: true, ServerFolder: true };
                    bool cacheArchives = manifest?.ShouldIndex(job) == true && manifest.Entries.Any(entry =>
                        entry.Kind == ImportManifestEntryKind.Workspace && entry.StableSourceIdentity);
                    IReadOnlyDictionary<string, SourceFileIdentity>? copyArchiveIdentities = null;
                    if (cacheArchives)
                    {
                        try
                        {
                            copyArchiveIdentities = await manifest!.ReadCopyArchiveIdentitiesAsync(workDirectory, token);
                        }
                        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                        {
                            token.ThrowIfCancellationRequested();
                            _logger.LogWarning(error, "Job {Id} could not read the staged archive identities for its source import index", job.Id);
                        }
                    }
                    int archivesStarted = 0;
                    var sinceSave = Stopwatch.StartNew();
                    var archiveRoots = await _extraction.ExtractRecursivelyAsync(workDirectory, token, async (path, updateToken) =>
                    {
                        await extractionGate.WaitAsync(updateToken);
                        try
                        {
                            job.SetCurrentItem(path);
                            if (++archivesStarted % _progressSaveInterval == 0 || sinceSave.Elapsed >= TimeSpan.FromSeconds(1))
                            {
                                await CheckpointExtractionAsync(updateToken);
                                sinceSave.Restart();
                            }
                        }
                        finally { extractionGate.Release(); }
                    }, recordArchiveRoots: serverMove, sourcePaths: manifest?.ReservedSourcePaths(),
                        copyArchiveIdentities: copyArchiveIdentities);
                    if (serverMove || cacheArchives)
                    {
                        try
                        {
                            await manifest!.RecordArchiveMembersAsync(manifestPath, workDirectory, archiveRoots, token);
                            if (cacheArchives)
                                freshArchiveRoots = archiveRoots;
                        }
                        catch (Exception error) when (!serverMove && error is (IOException or UnauthorizedAccessException))
                        {
                            token.ThrowIfCancellationRequested();
                            _logger.LogWarning(error, "Job {Id} could not record archive members for its source import index", job.Id);
                        }
                    }
                }, async token =>
                {
                    await extractionGate.WaitAsync(token);
                    try
                    { await CheckpointExtractionAsync(token); }
                    finally { extractionGate.Release(); }
                }, ct);
            }
            catch (InvalidDataException ex)
            {
                throw new JobPermanentFailureException(ex.Message);
            }
            catch (IOException ex) when (ex is not PathTooLongException)
            {
                ct.ThrowIfCancellationRequested();
                context.RequestDeferral(_clock.GetUtcNow().Add(JobContext.UploadRetryDelay(job.DeferralCount)), ex.Message);
                _logger.LogWarning(ex, "Job {Id} deferred after extraction I/O failed; source and checkpoint retained", job.Id);
                return;
            }
            job.BeginClassification();
            await CheckpointExtractionAsync(ct);
        }

        // Copy-mode path imports read non-archive files in place; the manifest names and classifies them.
        var sourceManifest = await ImportManifest.ReadAsync(ImportManifest.PathForWorkspace(workDirectory), ct);
        var skipped = ImportSourceSkips.Members(sourceManifest);
        var deferredArchives = ImportSourceSkips.DeferredMembers(sourceManifest);
        int archivedRomCount = skipped.Count + deferredArchives.Count;
        bool canReuseSources = CanReuseImportSources(job) && sourceManifest?.ShouldIndex(job) == true;
        if (deferredArchives.Count > 0 && !canReuseSources)
            throw new JobPermanentFailureException("Deferred archive reuse does not match this import's source or mode.");
        var (dats, roms, unsupportedArchives) = await ClassifyFilesAsync(workDirectory, sourceManifest, job, context, archivedRomCount, ct);
        if (job.PhaseEnum == UploadPhase.Classifying)
        {
            job.SetDiscoveredFiles(dats.Count, roms.Count + archivedRomCount);
            await context.CheckpointAsync(ct);
        }
        else if (job.DatsDiscovered != dats.Count || job.RomsDiscovered != roms.Count + archivedRomCount)
        {
            throw new JobPermanentFailureException("The upload workspace changed after classification; ingestion cannot safely resume.");
        }

        IReadOnlyList<JobItem> outcomes;
        try
        {
            using var recoveryScope = _scopeFactory.CreateScope();
            outcomes = await recoveryScope.ServiceProvider.GetRequiredService<IJobItemRepository>()
                .GetOutcomesAsync(job.Id, ct);
        }
        catch (Exception ex) when (ex is not (OperationCanceledException or JobExecutionOwnershipLostException))
        {
            // An unavailable journal cannot establish which members remain unfinished.
            // Preserve inputs and let the durable handoff/retry protocol recover the read.
            context.RequestDeferral(_clock.GetUtcNow().Add(JobContext.UploadRetryDelay(job.DeferralCount)), ex.Message);
            _logger.LogWarning(ex, "Job {Id} deferred because its outcome journal could not be read", job.Id);
            return;
        }
        if (outcomes.Count > job.DatsProcessed + job.RomsProcessed)
            context.ReportUploadProgress(); // Recover a committed outcome whose aggregate checkpoint was lost.
        ImportSourceSkips.AssertOutcomes(skipped, outcomes,
            canReuseSources && job.PhaseEnum == UploadPhase.IngestingRoms ? sourceManifest : null);
        if (job.PhaseEnum == UploadPhase.Classifying && archivedRomCount > 0)
            job.BeginDatIngestion();
        if (job.PhaseEnum is UploadPhase.IngestingDats or UploadPhase.IngestingRoms)
            job.RestoreIngestionProgress(outcomes);
        var completed = outcomes.Select(item => (item.Kind, item.FileName)).ToHashSet();
        var discovered = dats.Select(input => (JobItemKind.Dat, input.RelativePath))
            .Concat(roms.Select(input => (JobItemKind.Rom, input.RelativePath)))
            .Concat(skipped.Concat(deferredArchives).Select(member => (JobItemKind.Rom, member.JournalPath))).ToHashSet();
        if (!completed.IsSubsetOf(discovered))
            throw new JobPermanentFailureException("The upload workspace no longer contains a recorded file.");
        dats.RemoveAll(input => completed.Contains((JobItemKind.Dat, input.RelativePath)));
        roms.RemoveAll(input => completed.Contains((JobItemKind.Rom, input.RelativePath)));
        if (job.PhaseEnum == UploadPhase.IngestingRoms && dats.Count > 0)
            throw new JobPermanentFailureException("The completed DAT phase has missing file outcomes.");
        if (SourceFolderUnavailable(dats.Concat(roms)))
        {
            // An unmounted share would otherwise fail every remaining item. Retry after remount.
            context.RequestDeferral(_clock.GetUtcNow().Add(JobContext.UploadRetryDelay(job.DeferralCount)),
                "The import source folder is not available.");
            _logger.LogWarning("Job {Id} deferred because its import source folder is not available", job.Id);
            return;
        }
        var matchedPlatformIds = outcomes
            .Where(item => item.Kind == JobItemKind.Rom && item.PlatformId.HasValue && item.MatchedTitleIds.Count > 0)
            .Select(item => item.PlatformId!.Value).ToHashSet();

        // Honor the per-upload "Allow Unidentified" choice, but only for users permitted to keep
        // unmatched ROMs. When false (or the user lacks permission), unmatched ROMs are rejected.
        bool allowUnidentified = job.AllowUnidentified
            && await CanUserUploadUnidentifiedRomsAsync(job.CreatedByUserId);
        _logger.LogInformation(
            "Job {Id}: CreatedByUserId={UserId}, Requested={Requested}, AllowUnidentified={AllowUnidentified}",
            job.Id, job.CreatedByUserId, job.AllowUnidentified, allowUnidentified);

        // Per-file provenance buffer, flushed on the checkpoint cadence + once per phase.
        var sink = new JobItemSink(_scopeFactory, context.ReportUploadProgress);
        var recoveredCdPaths = new HashSet<string>(StringComparer.Ordinal);

        // Phase 3: Process DATs sequentially
        Exception? workFailure = null;
        try
        {
            try
            {
                if (job.PhaseEnum is UploadPhase.Classifying or UploadPhase.IngestingDats)
                {
                    var routedPlatformIds = await ProcessDatsAsync(job, dats, context, sink);
                    await sink.FlushAsync(ct);
                    routedPlatformIds.UnionWith(outcomes
                        .Where(item => item.Outcome == JobItemOutcome.DatRouted && item.PlatformId.HasValue)
                        .Select(item => item.PlatformId!.Value));
                    await RebuildRoutedCatalogsAsync(routedPlatformIds, context);
                }
                if (job.PhaseEnum == UploadPhase.IngestingDats)
                {
                    job.BeginRomIngestion();
                    await context.CheckpointAsync(ct);
                }
                var archiveTracking = new Dictionary<string, RetainedRomTrackingEvidence>(StringComparer.Ordinal);
                IReadOnlyList<JobItem> reusedArchives = [];
                if (deferredArchives.Count > 0 && canReuseSources)
                {
                    await WithHeartbeatAsync(async token =>
                    {
                        (sourceManifest, reusedArchives) = await ResolveDeferredArchivesAsync(job, workDirectory,
                            sourceManifest!, completed, roms, allowUnidentified, archiveTracking, token);
                    }, context.CheckpointAsync, ct);
                    foreach (var outcome in reusedArchives)
                        job.RecordRomResult(RomIngestOutcome.Deduplicated, outcome.CreatedAt);
                    if (reusedArchives.Count > 0)
                        context.ReportUploadProgress();
                }
                matchedPlatformIds.UnionWith(await ProcessRomsAsync(
                    job, roms, job.MaxParallelRoms, allowUnidentified, context, sink, unsupportedArchives,
                    canReuseSources, canReuseSources && (skipped.Count > 0 || reusedArchives.Count > 0 ||
                        outcomes.Any(outcome => outcome.Reason == JobItemReason.UnchangedSource)), recoveredCdPaths,
                    archiveTracking));
            }
            catch (Exception ex) when (IngestionFailure.RequiresDeferral(ex))
            {
                workFailure = ex;
                // All parallel work has settled before handoff. Persist completed siblings first;
                // redelivery consults the journal before retrying any pressured or uncertain item.
                ct.ThrowIfCancellationRequested();
                // Record retry intent before flushing, so a failed journal acknowledgement also
                // preserves the workspace. The final flush chooses the delay from durable progress.
                context.RequestDeferral(_clock.GetUtcNow().Add(JobContext.UploadRetryDelay(job.DeferralCount)), ex.Message);
                _logger.LogInformation("Job {Id} deferred for retry: {Reason}", job.Id, ex.Message);
            }
        }
        catch (Exception error)
        {
            workFailure = error;
            throw;
        }
        finally
        {
            // Keep successfully completed outcomes even if a later item is cancelled or fails.
            try
            {
                await sink.FlushAsync(CancellationToken.None);
            }
            catch (Exception ex)
            {
                if (IngestionFailure.RequiresDeferral(ex))
                    // A final journal failure must preserve the same retry handoff as an earlier one.
                    context.RequestDeferral(_clock.GetUtcNow().Add(JobContext.UploadRetryDelay(job.DeferralCount)), ex.Message);
                if (workFailure is not null)
                {
                    _logger.LogWarning(ex, "Final outcome flush also failed for upload job {Id}; preserving its original failure", job.Id);
                    ExceptionDispatchInfo.Capture(workFailure).Throw();
                }
                throw;
            }
            context.RefreshUploadRetry(_clock.GetUtcNow(), job.DeferralCount);
        }

        // Redelivery filters out settled ROMs, so preserve their exact source proofs before handing off.
        // A pending retry cannot prove that the freshly extracted archives have settled.
        if (sourceManifest?.ShouldIndex(job) == true && sourceManifest.Entries.Any(entry => entry.StableSourceIdentity))
            await RecordImportSourcesAsync(job, context, sourceManifest, roms, outcomes,
                context.DeferredUntil is null ? freshArchiveRoots : null, recoveredCdPaths, ct);
        if (context.DeferredUntil is not null)
            return;

        // All sibling outcomes committed. Association candidates no longer depend on enumeration order.
        using (var descriptorScope = _scopeFactory.CreateScope())
        {
            var intake = descriptorScope.ServiceProvider.GetService<Romd.Admin.Application.Catalog.IOriginalDiscDescriptorIntake>();
            if (intake is not null)
                await intake.ReconcileAsync(job.Id, ct);
        }
        _logger.LogInformation(
            "Job {Id} complete: {Dats} DATs, {Roms} ROMs ingested, {Dupes} dupes, {Rejected} rejected, {Errors} errors",
            job.Id, job.DatsSucceeded, job.RomsIngested,
            job.RomsDeduplicated, job.RomsRejected, job.Errors.Count);

        // Auto-enrich: one bulk job per platform this import touched, deferred until ingest is done
        // so it never contends with the import. The bulk executor processes only titles needing
        // enrichment, so re-importing or already-enriched platforms cost almost nothing.
        var enrichmentPlatformIds = new HashSet<int>(matchedPlatformIds);
        if (job.DatsSucceeded > 0 && job.PlatformId.HasValue)
        {
            enrichmentPlatformIds.Add(job.PlatformId.Value);
        }

        foreach (int platformId in enrichmentPlatformIds)
        {
            await TryEnqueueAutoEnrichmentAsync(platformId, job.CreatedByUserId);
        }

    }

    private async Task RecordImportSourcesAsync(UploadJob job, JobContext context, ImportManifest manifest,
        List<IngestInput> roms, IReadOnlyList<JobItem> priorOutcomes, IReadOnlyDictionary<string, string>? freshArchiveRoots,
        IReadOnlySet<string> recoveredCdPaths, CancellationToken ct)
    {
        // Ordinary ROM and archive indexing needs a current-delivery read or extraction. CD receipts
        // also prove an earlier delivery's exact source when its full identity still matches.
        var exactReads = roms.Where(rom => rom.Source?.ReadExactStagedIdentity == true)
            .Select(rom => ImportManifest.NormalizeRelativePath(rom.RelativePath)).ToHashSet(StringComparer.Ordinal);
        var recovered = manifest.SourceEntries()
            .Where(entry => entry.DeferredCdRecovery is not null &&
                (entry.DeferredCdSource is null || recoveredCdPaths.Contains(entry.WorkspaceRelativePath))).ToArray();
        bool hasDeferredArchives = manifest.DeferredArchives().Any();
        if (exactReads.Count == 0 && freshArchiveRoots is not { Count: > 0 } && recovered.Length == 0 && !hasDeferredArchives &&
            !priorOutcomes.Any(IsOrdinaryCompoundOutcome))
            return;

        try
        {
            await context.EnsureExecutionOwnershipAsync(ct);
            using var scope = _scopeFactory.CreateScope();
            var items = scope.ServiceProvider.GetRequiredService<IJobItemRepository>();
            var outcomes = await items.GetOutcomesAsync(job.Id, ct);
            if (hasDeferredArchives)
                manifest = await ImportManifest.ReadAsync(ImportManifest.PathForWorkspace(context.WorkspacePath!), ct)
                    ?? throw new IOException("The deferred archive manifest was missing after ingestion.");
            var cdSources = await ReadVerifiedCdSourcesAsync(scope.ServiceProvider, job.Id, manifest, outcomes, ct);
            var records = ImportSourceIndexRecords.Create(job, manifest, outcomes, exactReads, freshArchiveRoots, ct, cdSources);
            if (records.Count == 0 && recovered.Length == 0)
                return;
            var index = scope.ServiceProvider.GetRequiredService<IImportSourceIndex>();
            if (records.Count > 0)
                await index.RecordAsync(job.Id, records, ct);
            if (recovered.Length == 0)
                return;

            // A reused receipt has passed the live binding and source checks. Promote it for reuse
            // after the original job's journal is eventually removed, with its original tracking authority.
            var reused = outcomes.Where(item => item.Reason == JobItemReason.UnchangedSource && item.RomFileId is null)
                .Select(item => ImportManifest.NormalizeRelativePath(item.FileName)).ToHashSet(StringComparer.Ordinal);
            foreach (var receipts in recovered.Where(entry => reused.Contains(entry.WorkspaceRelativePath))
                         .GroupBy(entry => entry.DeferredCdRecovery!.JobId))
            {
                var promotions = new List<ImportSourceRecord>();
                foreach (var entry in receipts)
                {
                    string path = manifest.SourcePathOf(entry);
                    var recovery = entry.DeferredCdRecovery!;
                    if (entry.SourceFingerprint() is { } fingerprint &&
                        PathImportFiles.ReadCacheIdentity(path, _clock) == entry.Identity)
                        promotions.Add(new(path, entry.SourceRelativePath, fingerprint, recovery.Source.Members, recovery.TrackingApplied)
                        {
                            CdProof = recovery.Source.Proof
                        });
                }
                if (promotions.Count > 0)
                    await index.RecordAsync(receipts.Key, promotions, ct);
            }
        }
        catch (Exception error) when (error is not (OperationCanceledException or JobExecutionOwnershipLostException))
        {
            // Import outcomes are durable already. An unavailable cache only costs work on the next import.
            _logger.LogWarning(error, "Job {Id} could not record its source import index", job.Id);
        }
    }

    private async Task<IReadOnlyDictionary<string, ImportSourceCd>?> ReadVerifiedCdSourcesAsync(
        IServiceProvider services, Guid jobId, ImportManifest manifest, IReadOnlyList<JobItem> outcomes, CancellationToken ct)
    {
        var candidates = outcomes.Where(IsOrdinaryCompoundOutcome).ToArray();
        if (candidates.Length == 0)
            return null;
        var receipts = await services.GetRequiredService<IImportSourceCdReader>().ReadReceiptsAsync(jobId, ct);
        if (receipts.Count == 0)
            return null;
        var settled = candidates.Where(item => receipts.ContainsKey(item.Id))
            .ToDictionary(item => ImportManifest.NormalizeRelativePath(item.FileName), item => receipts[item.Id], StringComparer.Ordinal);
        var sources = new Dictionary<string, ImportSourceCd>(StringComparer.Ordinal);
        foreach (var entry in manifest.SourceEntries())
        {
            ct.ThrowIfCancellationRequested();
            if (!settled.TryGetValue(entry.WorkspaceRelativePath, out var receipt) || entry.SourceFingerprint() is not { } fingerprint)
                continue;
            string path = manifest.SourcePathOf(entry);
            if (fingerprint.Witness(path) == receipt.SourceWitness && PathImportFiles.ReadCacheIdentity(path, _clock) == entry.Identity)
                sources.Add(entry.WorkspaceRelativePath, receipt.Source);
        }
        return sources;
    }

    private static bool IsOrdinaryCompoundOutcome(JobItem item) => item is
    {
        Kind: JobItemKind.Rom, Outcome: JobItemOutcome.Ingested or JobItemOutcome.Deduplicated, RomFileId: null, Reason: null,
        MatchedTitleIds.Count: 1
    };

    private async Task TryEnqueueAutoEnrichmentAsync(int platformId, Guid? createdByUserId)
    {
        try
        {
            foreach (var provider in _metadataProviders)
            {
                await provider.InitializeAsync();
            }
            var hasConfiguredProvider = _metadataProviders.Any(p => p.IsConfigured);
            if (!hasConfiguredProvider)
            {
                _logger.LogDebug("Skipping auto-enrichment: no configured metadata providers");
                return;
            }

            var result = await _enrichmentAcceptance.HandleAsync(new(platformId, CreatedByUserId: createdByUserId));
            if (result.IsError)
                _logger.LogWarning("Failed to accept auto-enrichment for platform {PlatformId}: {ErrorCodes}", platformId,
                    string.Join(", ", result.Errors.Select(error => error.Code)));
        }
        catch (Exception ex)
        {
            // Auto-enrichment failure should not fail the upload job
            _logger.LogWarning(ex, "Failed to enqueue auto-enrichment for platform {PlatformId}", platformId);
        }
    }

    private async Task<HashSet<int>> ProcessDatsAsync(
        UploadJob job,
        List<IngestInput> dats,
        JobContext context,
        JobItemSink sink)
    {
        var ct = context.CancellationToken;
        if (job.PhaseEnum == UploadPhase.Classifying)
        {
            job.BeginDatIngestion();
            await context.CheckpointAsync(ct);
        }

        var routedPlatformIds = new HashSet<int>();
        foreach (var dat in dats.OrderBy(input => Path.GetFileName(input.Path)))
        {
            ct.ThrowIfCancellationRequested();

            job.SetCurrentItem(Path.GetFileName(dat.Path));
            await context.CheckpointAsync(ct);
            DatProcessingResult result = default;
            await WithHeartbeatAsync(async token =>
            {
                result = await _datProcessor.ProcessAsync(dat.Path, job.PlatformId, token,
                    new UploadItemContext(job.Id, dat.RelativePath), dat.Source);
            }, context.CheckpointAsync, ct);

            var occurredAt = result.JournaledOutcome?.CreatedAt ?? _clock.GetUtcNow();
            job.RecordDatResult(result.Success, occurredAt, result.Error);
            // Provenance keys on the workspace-relative path so move-mode cleanup can join a
            // JobItem back to its manifest entry exactly (leaf names can collide across folders).
            sink.Add(result.JournaledOutcome ?? JobItem.ForDat(
                job.Id, dat.RelativePath, result.SizeBytes,
                result.Success, result.Routed,
                result.PlatformId, result.DatFileId, result.GameCount, result.Error, createdAt: occurredAt));
            if (result.Routed && result.PlatformId is int platformId)
                routedPlatformIds.Add(platformId);

            await context.CheckpointAsync(ct);
        }

        return routedPlatformIds;
    }

    // DAT ingestion leaves the post-commit rebuild to the upload, so each routed platform is rebuilt
    // once after the DAT phase rather than once per DAT. Best-effort acceleration: Dirty state is
    // already durable and the recovery dispatcher converges if this never runs.
    private async Task RebuildRoutedCatalogsAsync(IReadOnlyCollection<int> platformIds, JobContext context)
    {
        if (platformIds.Count == 0)
            return;
        using var scope = _scopeFactory.CreateScope();
        var projection = scope.ServiceProvider.GetRequiredService<ICatalogProjectionService>();
        await WithHeartbeatAsync(async token =>
        {
            foreach (int platformId in platformIds.Order())
            {
                try
                {
                    await projection.RebuildPlatformAsync(platformId, token);
                }
                catch (Exception ex) when (!token.IsCancellationRequested && ex is not JobExecutionOwnershipLostException)
                {
                    _logger.LogWarning(ex,
                        "Catalog rebuild after the DAT phase failed for platform {PlatformId}; recovery will retry", platformId);
                }
            }
        }, context.CheckpointAsync, context.CancellationToken);
    }

    private static bool CanReuseImportSources(UploadJob job) => !job.ImportMove && !job.TrackedOnly && !job.ImportRescan;

    private async Task<HashSet<int>> ProcessRomsAsync(
        UploadJob job,
        List<IngestInput> roms,
        int maxParallelRoms,
        bool allowUnidentified,
        JobContext context,
        JobItemSink sink,
        HashSet<string> unsupportedArchives,
        bool canReuseSources,
        bool reuseDescriptors,
        HashSet<string> recoveredCdPaths, IReadOnlyDictionary<string, RetainedRomTrackingEvidence> archiveTracking)
    {
        var ct = context.CancellationToken;
        var candidates = roms.Where(input => canReuseSources && input.DeferredRomId.HasValue && !unsupportedArchives.Contains(input.Path))
            .Select(input => new ImportSourceSkips.DeferredMember(
                input.Path, input.RelativePath, input.DeferredRomId!.Value, input.Source!.Staged, input.DeferredPriorJobId)).ToArray();
        var deferred = new ImportSourceSkips.DeferredOutcomes([]);
        if (candidates.Length > 0)
        {
            await WithHeartbeatAsync(async token =>
            {
                deferred = await _sourceSkips.RecordDeferredLooseOutcomesAsync(job, candidates, allowUnidentified, token);
            }, context.CheckpointAsync, ct);
        }
        var cdCandidates = roms.Where(input => canReuseSources && !unsupportedArchives.Contains(input.Path) &&
                input is { DeferredCdSource: not null } or { DeferredCdRecovery: not null })
            .Select(input => new ImportSourceSkips.DeferredCd(
                input.Path, input.RelativePath, input.Source!.Staged, input.DeferredCdSource, input.DeferredCdRecovery?.Source)).ToArray();
        var deferredCds = new ImportSourceSkips.DeferredCdOutcomes([], [], []);
        if (cdCandidates.Length > 0)
        {
            await WithHeartbeatAsync(async token =>
            {
                deferredCds = await _sourceSkips.RecordDeferredCdOutcomesAsync(job, cdCandidates, token);
            }, context.CheckpointAsync, ct);
            recoveredCdPaths.UnionWith(deferredCds.RecoveredPaths.Select(ImportManifest.NormalizeRelativePath));
        }
        bool hasReusedOutcomes = deferred.Reused.Count > 0 || deferredCds.Reused.Count > 0;
        if (hasReusedOutcomes || deferredCds.BusyPaths.Count > 0)
        {
            var reused = deferred.Reused.Concat(deferredCds.Reused);
            foreach (var outcome in reused)
                job.RecordRomResult(RomIngestOutcome.Deduplicated, outcome.CreatedAt);
            if (hasReusedOutcomes)
                context.ReportUploadProgress();
            var excludedPaths = reused.Select(outcome => outcome.FileName).Concat(deferredCds.BusyPaths)
                .ToHashSet(StringComparer.Ordinal);
            roms.RemoveAll(input => excludedPaths.Contains(input.RelativePath));
            reuseDescriptors |= deferred.Reused.Count > 0;
        }

        using var semaphore = new SemaphoreSlim(maxParallelRoms);
        int processedCount = 0;
        using var progressGate = new SemaphoreSlim(1);
        var sinceSave = Stopwatch.StartNew();
        var matchedPlatformIds = new HashSet<int>();
        Exception? retryFailure = null;
        string? publicationRetry = null;

        await WithHeartbeatAsync(token => Parallel.ForEachAsync(roms, new ParallelOptions { CancellationToken = token, MaxDegreeOfParallelism = maxParallelRoms }, async (rom, innerCt) =>
        {
            await semaphore.WaitAsync(innerCt);
            try
            {
                await progressGate.WaitAsync(innerCt);
                try
                { job.SetCurrentItem(rom.RelativePath); }
                finally { progressGate.Release(); }
                // An unsupported archive read in place is never opened again; its staged size stands.
                var result = unsupportedArchives.Contains(rom.Path)
                    ? new RomProcessingResult(RomIngestOutcome.Failed,
                        ImportErrors.UnsupportedArchive(rom.RelativePath).Description,
                        rom.Source?.Staged.SizeBytes ?? new FileInfo(rom.Path).Length, Reason: JobItemReason.UnsupportedArchive)
                    : await _romProcessor.ProcessAsync(
                    rom.Path, allowUnidentified, job.ArchiveOnly, innerCt, job.TrackedOnly,
                    new UploadItemContext(job.Id, rom.RelativePath) { Source = rom.Source }, rom.Source, reuseDescriptors,
                    deferred.PriorTracking?.GetValueOrDefault(rom.RelativePath) ?? archiveTracking.GetValueOrDefault(rom.RelativePath));

                if (result.RetryReason is { } reason)
                {
                    Interlocked.CompareExchange(ref publicationRetry, reason, null);
                    return;
                }

                await progressGate.WaitAsync(CancellationToken.None);
                try
                {
                    job.SetCurrentItem(rom.RelativePath);
                    var occurredAt = result.JournaledOutcome?.CreatedAt ?? _clock.GetUtcNow();
                    job.RecordRomResult(result.Outcome, occurredAt, result.Error);
                    if (result.PlatformId is int platformId && result.MatchedTitleIds is { Count: > 0 })
                    {
                        matchedPlatformIds.Add(platformId);
                    }
                    processedCount++;

                    // Provenance keys on the workspace-relative path so move-mode cleanup can join a
                    // JobItem back to its manifest entry exactly (leaf names can collide across folders).
                    sink.Add(result.JournaledOutcome ?? JobItem.ForRom(
                        job.Id, rom.RelativePath, result.SizeBytes, result.Outcome,
                        result.RomFileId, result.MatchedTitleIds, result.PlatformId, result.Error,
                        createdAt: occurredAt, job.ArchiveOnly || job.TrackedOnly, result.Reason));

                    if (processedCount % _progressSaveInterval == 0 || sinceSave.Elapsed >= TimeSpan.FromSeconds(1))
                    {
                        await sink.FlushAsync(CancellationToken.None);
                        await context.CheckpointAsync(CancellationToken.None);
                        sinceSave.Restart();
                    }
                }
                finally { progressGate.Release(); }
            }
            catch (Exception ex) when (IngestionFailure.RequiresDeferral(ex))
            {
                // A queued file cannot cancel inspections already holding a slot. Continue
                // admitting siblings, journal their results, then hand off unfinished files.
                Interlocked.CompareExchange(ref retryFailure, ex, null);
            }
            finally
            {
                semaphore.Release();
            }
        }), async token =>
        {
            await progressGate.WaitAsync(token);
            try
            {
                await sink.FlushAsync(CancellationToken.None);
                await context.CheckpointAsync(CancellationToken.None);
            }
            finally { progressGate.Release(); }
        }, ct);

        ct.ThrowIfCancellationRequested();
        if (retryFailure is not null)
            ExceptionDispatchInfo.Capture(retryFailure).Throw();
        if (deferredCds.BusyPaths.Count > 0)
            publicationRetry ??= "An unchanged CD source is waiting for its retained catalog or media evidence.";
        if (publicationRetry is not null)
            context.RequestDeferral(_clock.GetUtcNow().Add(JobContext.UploadRetryDelay(job.DeferralCount)), publicationRetry);
        return matchedPlatformIds;
    }

    internal static async Task WithHeartbeatAsync(
        Func<CancellationToken, Task> work,
        Func<CancellationToken, Task> checkpoint,
        CancellationToken ct)
    {
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(ct);
        async Task ReportAsync()
        {
            using var timer = new PeriodicTimer(TimeSpan.FromSeconds(2));
            try
            {
                while (await timer.WaitForNextTickAsync(lifetime.Token))
                    await checkpoint(lifetime.Token);
            }
            catch (OperationCanceledException) when (lifetime.IsCancellationRequested) { }
            catch
            {
                await lifetime.CancelAsync();
                throw;
            }
        }

        var heartbeat = ReportAsync();
        try
        { await work(lifetime.Token); }
        finally
        {
            await lifetime.CancelAsync();
            await heartbeat;
        }
    }

    /// <summary>
    ///     Classifies workspace files plus the manifest's <see cref="ImportManifestEntryKind.Source" />
    ///     entries, all keyed by workspace-relative path so outcomes and move cleanup join as one set.
    /// </summary>
    private async Task<(List<IngestInput> Dats, List<IngestInput> Roms, HashSet<string> UnsupportedArchives)> ClassifyFilesAsync(
        string directory,
        ImportManifest? manifest,
        UploadJob job,
        JobContext context,
        int skippedCount,
        CancellationToken ct)
    {
        var dats = new List<IngestInput>();
        var roms = new List<IngestInput>();
        var unsupportedArchives = new HashSet<string>(StringComparer.Ordinal);
        var sinceSave = Stopwatch.StartNew();
        var archivePaths = DeferredWorkspacePaths(manifest);
        var inputs = Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories)
            .Select(file => new IngestInput(file, Path.GetRelativePath(directory, file), null))
            .Where(input => !IsDeferredWorkspacePath(input.RelativePath, archivePaths))
            .Concat(SourceInputs(manifest));

        foreach (var input in inputs)
        {
            ct.ThrowIfCancellationRequested();

            if (input.RelativePath.Length > JobItem.MaxFileNameLength)
                throw new JobPermanentFailureException("An upload relative path exceeds the 1000-character journal limit.");
            switch (await ClassifyAsync(input, ct))
            {
                case FileType.Dat:
                    dats.Add(input);
                    break;
                case FileType.Rom:
                    roms.Add(input);
                    break;
                case FileType.Archive:
                    // Extraction already finished. A surviving archive has no supported
                    // extractor for its name; record a failed outcome without ingesting it.
                    roms.Add(input);
                    unsupportedArchives.Add(input.Path);
                    break;
            }
            if (sinceSave.Elapsed >= TimeSpan.FromSeconds(1))
            {
                job.SetCurrentItem(input.RelativePath);
                if (job.PhaseEnum == UploadPhase.Classifying)
                    job.SetDiscoveredFiles(dats.Count, roms.Count + skippedCount);
                await context.CheckpointAsync(ct);
                sinceSave.Restart();
            }
        }

        dats.Sort((left, right) => string.CompareOrdinal(left.RelativePath, right.RelativePath));
        roms.Sort((left, right) => string.CompareOrdinal(left.RelativePath, right.RelativePath));
        return (dats, roms, unsupportedArchives);
    }

    private static IEnumerable<IngestInput> SourceInputs(ImportManifest? manifest)
    {
        if (manifest is null)
            yield break;
        string root = manifest.SourceDirectory();
        foreach (var entry in manifest.SourceEntries())
        {
            if (entry.Identity is not { } identity || entry.Classification is not { } classification)
                throw new JobPermanentFailureException("An import manifest source entry has no recorded identity or classification.");
            yield return new IngestInput(manifest.SourcePathOf(entry),
                entry.WorkspaceRelativePath.Replace('/', Path.DirectorySeparatorChar),
                new SourceFileFence(root, identity) { StagedRoot = manifest.StagedRoot },
                classification, entry.DeferredRomId, entry.DeferredPriorJobId, entry.DeferredCdSource, entry.DeferredCdRecovery);
        }
    }

    /// <summary>
    ///     Whether none of the originals still to read in place is there and the import folder looks
    ///     unmounted, by the rule the fence applies to each read (<see cref="SourceFileFence.RootUnavailable" />).
    ///     Otherwise a missing original fails only its own item.
    /// </summary>
    private static bool SourceFolderUnavailable(IEnumerable<IngestInput> remaining)
    {
        var sources = remaining.Where(input => input.Source is not null).ToList();
        return sources.Count > 0 && !sources.Any(input => File.Exists(input.Path)) && sources[0].Source!.RootUnavailable();
    }

    /// <summary>
    ///     Classifies a workspace file by its content. An original read in place keeps the classification
    ///     staging recorded, so a later change or removal fails only its own item through the fence.
    /// </summary>
    private async Task<FileType> ClassifyAsync(IngestInput input, CancellationToken ct)
    {
        if (input.StagedClassification is { } staged)
            return staged;
        await using var stream = File.OpenRead(input.Path);
        return (await _classifier.ClassifyAsync(stream, Path.GetFileName(input.Path), ct)).Type;
    }

    private async Task<bool> CanUserUploadUnidentifiedRomsAsync(Guid? userId)
    {
        if (userId is null)
        {
            return false;
        }

        var user = await _userManager.FindByIdAsync(userId.Value.ToString());
        if (user is null)
        {
            return false;
        }

        var roles = await _userManager.GetRolesAsync(user);

        if (roles.Contains(RomdRoleType.Manager.ToString()) ||
            roles.Contains(RomdRoleType.Admin.ToString()))
        {
            return true;
        }

        return false;
    }

    /// <summary>
    ///     A file to ingest: where its bytes are read, its journal key, and its fence and staged
    ///     classification when read in place.
    /// </summary>
    private sealed record IngestInput(
        string Path, string RelativePath, SourceFileFence? Source, FileType? StagedClassification = null,
        int? DeferredRomId = null, Guid? DeferredPriorJobId = null, ImportSourceCd? DeferredCdSource = null, ImportSourceCdRecovery? DeferredCdRecovery = null);
}
