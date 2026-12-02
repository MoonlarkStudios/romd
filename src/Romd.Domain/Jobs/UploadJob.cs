namespace Romd.Domain.Jobs;

/// <summary>
///     Represents an upload job that processes files (DATs and ROMs).
///     This is a state machine that tracks progress through distinct phases.
/// </summary>
public sealed class UploadJob : CancellableJob
{
    /// <summary>
    ///     EF Core constructor.
    /// </summary>
    private UploadJob()
    {
    }

    /// <summary>
    ///     Creates a new upload job.
    /// </summary>
    public static UploadJob Create(string sourceFilename, DateTimeOffset createdAt, int? platformId = null, Guid? createdByUserId = null,
        Guid? requestId = null, Guid? batchId = null)
    {
        return new UploadJob
        {
            Id = requestId ?? Guid.NewGuid(),
            CorrelationId = batchId ?? Guid.NewGuid(),
            SourceFilename = sourceFilename,
            PlatformId = platformId,
            PhaseEnum = UploadPhase.Pending,
            CreatedAt = createdAt,
            CreatedByUserId = createdByUserId
        };
    }

    /// <summary>
    ///     Rehydrates an upload job from persistence. Trusts that data is valid.
    /// </summary>
    internal static UploadJob Rehydrate(
        Guid id,
        Guid correlationId,
        string sourceFilename,
        int? platformId,
        UploadPhase phase,
        string? hangfireJobId,
        int datsDiscovered,
        int romsDiscovered,
        int datsProcessed,
        int datsSucceeded,
        int romsProcessed,
        int romsIngested,
        int romsDeduplicated,
        int romsRejected,
        int maxParallelRoms,
        bool allowUnidentified,
        bool archiveOnly,
        string? importSourcePath,
        bool importMove,
        string? currentItem,
        IReadOnlyList<JobError> errors,
        DateTimeOffset createdAt,
        DateTimeOffset? startedAt,
        DateTimeOffset? completedAt,
        bool isArchived,
        DateTimeOffset? archivedAt,
        Guid? createdByUserId,
        bool trackedOnly = false,
        bool importRescan = false)
    {
        var job = new UploadJob
        {
            Id = id,
            CorrelationId = correlationId,
            SourceFilename = sourceFilename,
            PlatformId = platformId,
            PhaseEnum = phase,
            HangfireJobId = hangfireJobId,
            DatsDiscovered = datsDiscovered,
            RomsDiscovered = romsDiscovered,
            DatsProcessed = datsProcessed,
            DatsSucceeded = datsSucceeded,
            RomsProcessed = romsProcessed,
            RomsIngested = romsIngested,
            RomsDeduplicated = romsDeduplicated,
            RomsRejected = romsRejected,
            MaxParallelRoms = maxParallelRoms,
            AllowUnidentified = allowUnidentified,
            ArchiveOnly = archiveOnly,
            TrackedOnly = trackedOnly,
            ImportSourcePath = importSourcePath,
            ImportMove = importMove,
            ImportRescan = importRescan,
            CurrentItem = currentItem,
            CreatedAt = createdAt,
            StartedAt = startedAt,
            CompletedAt = completedAt,
            IsArchived = isArchived,
            ArchivedAt = archivedAt,
            CreatedByUserId = createdByUserId
        };
        job._errors.AddRange(errors);
        return job;
    }

    /// <summary>
    ///     Current phase of the job.
    /// </summary>
    public UploadPhase PhaseEnum { get; private set; }

    public bool IsIngesting => PhaseEnum is UploadPhase.IngestingDats or UploadPhase.IngestingRoms;

    /// <summary>Whether closing this job needs to check for committed file outcomes.</summary>
    public bool CanReconcileRecordedOutcomes => IsIngesting || CanHaveEarlySourceOutcomes;

    private bool CanHaveEarlySourceOutcomes => ImportSourcePath is not null && !ImportMove && !TrackedOnly &&
        PhaseEnum is UploadPhase.Copying or UploadPhase.Extracting or UploadPhase.Classifying;

    /// <summary>
    ///     Maximum number of ROMs to process in parallel.
    /// </summary>
    public int MaxParallelRoms { get; private set; } = 4;

    /// <summary>
    ///     Whether ROMs that match no DAT entry are stored as unidentified (true) or rejected and
    ///     discarded (false, default). The executor additionally gates this on the creator's role.
    /// </summary>
    public bool AllowUnidentified { get; private set; }

    /// <summary>
    ///     Whether matched ROM titles remain outside the tracked collection. Files are still
    ///     ingested and playable when this is true.
    /// </summary>
    public bool ArchiveOnly { get; private set; }

    /// <summary>Retain only ROMs matching existing tracked titles, without tracking more titles.</summary>
    public bool TrackedOnly { get; private set; }

    public void SetTrackedOnly(bool value) => TrackedOnly = value;

    /// <summary>
    ///     Server-local directory this job was imported from, when created via path import.
    /// </summary>
    public string? ImportSourcePath { get; private set; }

    /// <summary>
    ///     Whether path-import source originals should be deleted after a fully successful
    ///     completion. Population always copies; sources are never at risk before then.
    /// </summary>
    public bool ImportMove { get; private set; }

    /// <summary>Whether this path import processes unchanged sources as well as changed ones.</summary>
    public bool ImportRescan { get; private set; }

    /// <inheritdoc />
    public override string Phase => PhaseEnum.ToString();

    /// <summary>
    ///     Number of DAT files discovered during classification.
    /// </summary>
    public int DatsDiscovered { get; private set; }

    /// <summary>
    ///     Number of ROM files discovered during classification.
    /// </summary>
    public int RomsDiscovered { get; private set; }

    /// <summary>
    ///     Number of DAT files processed (attempted).
    /// </summary>
    public int DatsProcessed { get; private set; }

    /// <summary>
    ///     Number of DAT files successfully imported.
    /// </summary>
    public int DatsSucceeded { get; private set; }

    /// <summary>
    ///     Number of ROM files processed (attempted).
    /// </summary>
    public int RomsProcessed { get; private set; }

    /// <summary>
    ///     Number of ROM files successfully ingested.
    /// </summary>
    public int RomsIngested { get; private set; }

    /// <summary>
    ///     Number of ROM files deduplicated (already existed).
    /// </summary>
    public int RomsDeduplicated { get; private set; }

    /// <summary>
    ///     Number of ROM files skipped by the import filter or rejected as unidentified.
    /// </summary>
    public int RomsRejected { get; private set; }

    /// <inheritdoc />
    public override bool IsTerminal => PhaseEnum is UploadPhase.Completed
        or UploadPhase.CompletedWithErrors
        or UploadPhase.Failed
        or UploadPhase.Cancelled;

    /// <inheritdoc />
    public override double ProgressPercent => CalculateProgress();

    /// <summary>
    ///     Sets the maximum number of ROMs to process in parallel.
    /// </summary>
    public void SetMaxParallelRoms(int value) => MaxParallelRoms = value;

    /// <summary>
    ///     Sets whether unmatched ROMs are stored as unidentified rather than rejected.
    /// </summary>
    public void SetAllowUnidentified(bool value) => AllowUnidentified = value;

    /// <summary>Sets whether this upload should avoid creating tracked-title intent.</summary>
    public void SetArchiveOnly(bool value) => ArchiveOnly = value;

    /// <summary>Records the path import source and its requested copy behavior.</summary>
    public void SetImportSource(string sourcePath, bool move, bool rescan = false)
    {
        ImportSourcePath = sourcePath;
        ImportMove = move;
        ImportRescan = rescan;
    }

    /// <summary>
    ///     Completes the worker's path-import copy and moves to extraction. Issues found while
    ///     enumerating or copying the source are recorded in the same in-memory transition, so one
    ///     checkpoint persists both and a redelivered copy never records them twice.
    /// </summary>
    public void BeginExtraction(IEnumerable<JobError> copyIssues)
    {
        RecordCopyIssues(copyIssues);
        PhaseEnum = UploadPhase.Extracting;
        CurrentItem = null;
    }

    public void RecordCopyIssues(IEnumerable<JobError> issues)
    {
        EnsurePhase(UploadPhase.Copying);
        foreach (var issue in issues)
            AddError(issue.Item, issue.Message, null, JobErrorReason.ImportSourceCopy, issue.OccurredAt);
    }

    /// <summary>
    ///     Transitions to classification phase.
    /// </summary>
    public void BeginClassification()
    {
        EnsurePhase(UploadPhase.Extracting);
        PhaseEnum = UploadPhase.Classifying;
    }

    /// <summary>
    ///     Records the number of discovered files after classification.
    /// </summary>
    public void SetDiscoveredFiles(int dats, int roms)
    {
        EnsurePhase(UploadPhase.Classifying);
        DatsDiscovered = dats;
        RomsDiscovered = roms;
    }

    /// <summary>
    ///     Transitions to DAT ingestion phase.
    /// </summary>
    public void BeginDatIngestion()
    {
        EnsurePhase(UploadPhase.Classifying);
        PhaseEnum = UploadPhase.IngestingDats;
    }

    /// <summary>
    ///     Records the result of processing a DAT file.
    /// </summary>
    public void RecordDatResult(bool success, DateTimeOffset occurredAt, string? error = null)
    {
        EnsurePhase(UploadPhase.IngestingDats);
        DatsProcessed++;

        if (success)
        {
            DatsSucceeded++;
        }
        else if (error is not null)
        {
            AddError(CurrentItem ?? "unknown", error, occurredAt);
        }
    }

    /// <summary>
    ///     Transitions to ROM ingestion phase.
    /// </summary>
    public void BeginRomIngestion()
    {
        EnsurePhase(UploadPhase.IngestingDats);
        PhaseEnum = UploadPhase.IngestingRoms;
        CurrentItem = null;
    }

    /// <summary>
    ///     Records the result of processing a ROM file.
    /// </summary>
    public void RecordRomResult(RomIngestOutcome outcome, DateTimeOffset occurredAt, string? error = null)
    {
        EnsurePhase(UploadPhase.IngestingRoms);
        RomsProcessed++;

        switch (outcome)
        {
            case RomIngestOutcome.Ingested:
                RomsIngested++;
                break;
            case RomIngestOutcome.Deduplicated:
                RomsDeduplicated++;
                break;
            case RomIngestOutcome.Rejected:
                RomsRejected++;
                break;
            case RomIngestOutcome.Failed:
                if (error is not null)
                {
                    AddError(CurrentItem ?? "unknown", error, occurredAt);
                }

                break;
        }
    }

    /// <summary>
    /// Rebuilds aggregate progress from durable per-file outcomes after an interrupted attempt.
    /// The ledger can be ahead of, or behind, the last aggregate checkpoint.
    /// </summary>
    public void RestoreIngestionProgress(IReadOnlyList<JobItem> outcomes)
    {
        if (!IsIngesting)
            throw new InvalidOperationException("Only ingestion phases can restore file outcomes.");
        ValidateRecordedOutcomes(outcomes);
        if (PhaseEnum == UploadPhase.IngestingDats &&
            outcomes.Any(item => item.Kind == JobItemKind.Rom && item.Reason != JobItemReason.UnchangedSource))
            throw new InvalidOperationException("ROM outcomes cannot precede the ROM ingestion phase.");

        DatsProcessed = DatsSucceeded = RomsProcessed = RomsIngested = RomsDeduplicated = RomsRejected = 0;
        // The ingestion journal can rebuild ingestion failures only. Copy issues belong
        // to the earlier copy checkpoint, including legacy issues recorded by absolute path.
        _errors.RemoveAll(error => error.Reason != JobErrorReason.ImportSourceCopy &&
            !(ImportSourcePath is not null && error.Reason == JobErrorReason.Unknown &&
              Path.IsPathFullyQualified(error.Item)));
        foreach (var item in outcomes)
        {
            if (item.Kind == JobItemKind.Dat)
            {
                DatsProcessed++;
                if (item.Outcome is JobItemOutcome.DatRouted or JobItemOutcome.DatUnrouted)
                    DatsSucceeded++;
            }
            else
            {
                RomsProcessed++;
                switch (item.Outcome)
                {
                    case JobItemOutcome.Ingested:
                        RomsIngested++;
                        break;
                    case JobItemOutcome.Deduplicated:
                        RomsDeduplicated++;
                        break;
                    case JobItemOutcome.Rejected:
                        RomsRejected++;
                        break;
                }
            }
            if (item.Outcome == JobItemOutcome.Failed && item.Error is not null)
                _errors.Add(new JobError(item.FileName, item.Error, item.CreatedAt));
        }
        CurrentItem = null;
    }

    /// <summary>Settles interrupted progress from the file journal when one is present.</summary>
    public bool TryRestoreRecordedIngestionProgress(IReadOnlyList<JobItem> outcomes)
    {
        // Older checkpoints can exist without a journal. When it exists, the journal
        // wins even if last checkpoint counts are equal or ahead of durable outcomes.
        if (outcomes.Count == 0)
            return false;

        if (CanHaveEarlySourceOutcomes)
        {
            // Copying can commit skips before classifying the remaining files. Set a known
            // minimum discovered count, while preserving any earlier copy or extraction errors.
            var skipped = outcomes.Where(item => item.Reason == JobItemReason.UnchangedSource).ToArray();
            if (skipped.Length == 0)
                return false;
            ValidateRecordedOutcomes(skipped);
            if (skipped.Any(item => item.Kind != JobItemKind.Rom || item.Outcome != JobItemOutcome.Deduplicated ||
                    item.RomFileId is not > 0))
                throw new InvalidOperationException("Early upload outcomes must be deduplicated ROMs from unchanged sources.");
            RomsProcessed = RomsDeduplicated = skipped.Length;
            RomsIngested = RomsRejected = 0;
            RomsDiscovered = Math.Max(RomsDiscovered, skipped.Length);
            CurrentItem = null;
        }
        else
            RestoreIngestionProgress(outcomes);
        return true;
    }

    private void ValidateRecordedOutcomes(IReadOnlyList<JobItem> outcomes)
    {
        if (outcomes.Any(item => item.JobId != Id)
            || outcomes.Select(item => (item.Kind, item.FileName)).Distinct().Count() != outcomes.Count)
            throw new InvalidOperationException("Upload outcomes must belong to this job and have unique file keys.");
    }

    /// <inheritdoc />
    protected override void TransitionFromPending()
    {
        EnsurePhase(UploadPhase.Pending);
        // Path imports are accepted with an empty workspace; the worker copies the source first.
        PhaseEnum = ImportSourcePath is null ? UploadPhase.Extracting : UploadPhase.Copying;
    }

    /// <inheritdoc />
    protected override void ValidateCanComplete() => EnsurePhase(UploadPhase.IngestingRoms);

    /// <inheritdoc />
    protected override void SetTerminalPhase(bool hasErrors) =>
        PhaseEnum = hasErrors ? UploadPhase.CompletedWithErrors : UploadPhase.Completed;

    /// <inheritdoc />
    protected override void SetFailedPhase() => PhaseEnum = UploadPhase.Failed;

    /// <inheritdoc />
    protected override void SetCancelledPhase() => PhaseEnum = UploadPhase.Cancelled;

    private void EnsurePhase(UploadPhase expected)
    {
        if (PhaseEnum != expected)
        {
            throw new InvalidOperationException(
                $"Invalid phase transition: expected {expected}, was {PhaseEnum}");
        }
    }

    private double CalculateProgress()
    {
        return PhaseEnum switch
        {
            UploadPhase.Pending => 0,
            UploadPhase.Copying => 2,
            UploadPhase.Extracting => 5,
            UploadPhase.Classifying => 10,
            UploadPhase.IngestingDats when DatsDiscovered == 0 => 20,
            UploadPhase.IngestingDats => 20 + 30.0 * DatsProcessed / DatsDiscovered,
            UploadPhase.IngestingRoms when RomsDiscovered == 0 => 50,
            UploadPhase.IngestingRoms => 50 + 50.0 * RomsProcessed / RomsDiscovered,
            _ => 100
        };
    }
}
