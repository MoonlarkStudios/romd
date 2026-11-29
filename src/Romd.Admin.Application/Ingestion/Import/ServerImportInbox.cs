using ErrorOr;
using Romd.Admin.Application.Ingestion.Preparation;
using Romd.Application.Common.Configuration;
using Romd.Domain.Jobs;

namespace Romd.Admin.Application.Ingestion.Import;

public sealed record ServerImportFile(string RelativePath, long Bytes, DateTime LastWriteUtc);

public sealed record ServerImportSelection(IReadOnlyList<ServerImportFile> Files);

/// <summary>
///     Declared archive entry counts read before acceptance locks the folder. A file it lacks, or
///     one whose size or write time has changed since, counts only toward the lower bound.
/// </summary>
public sealed record ServerImportEntryCounts(IReadOnlyDictionary<ServerImportFile, int> DeclaredEntries)
{
    public static ServerImportEntryCounts None { get; } = new(new Dictionary<ServerImportFile, int>());
}

public sealed record ServerImportRetryBatch(Guid CorrelationId, ServerImportSelection Selection);

public enum ServerImportRetryFileState
{
    Ready,
    Changed,
    Missing,
    Unavailable
}

public sealed record ServerImportRetryFile(string RelativePath, ServerImportRetryFileState State, ServerImportFile? Current = null);

public sealed record ServerImportScan(
    IReadOnlyList<ServerImportFile> Files, int WaitingFiles, string? Warning);

public enum ServerImportCheck
{
    Queued,
    NoNewFiles,
    WaitingForFiles,
    Failed
}

public sealed record ServerImportActivity(
    DateTimeOffset CheckedAt, ServerImportCheck Outcome, int WaitingFiles, string? Message,
    Guid? JobId, int LastQueuedFiles);

public sealed record ServerImportJob(Guid Id, UploadPhase Phase, bool IsTerminal, bool HasRejectedFiles = false)
{
    public bool CanRetry => HasRejectedFiles && Phase == UploadPhase.Completed ||
        Phase is UploadPhase.CompletedWithErrors or UploadPhase.Failed or UploadPhase.Cancelled;
}

public sealed record ServerImportView(
    string? Directory, int? IntervalMinutes, DateTimeOffset? NextCheckAt,
    ServerImportActivity? Activity, ServerImportJob? Job)
{
    public static ServerImportView Create(
        IServerImportOptions options, TimeProvider clock, ServerImportActivity? activity = null, ServerImportJob? job = null) =>
        new(options.ServerImportDirectory, options.ServerImportIntervalMinutes,
            ServerImportSchedule.NextCheck(clock.GetUtcNow(), options.ServerImportIntervalMinutes), activity, job);
}

public interface IServerImportSource
{
    ErrorOr<ServerImportScan> Scan(string directory, DateTimeOffset now, CancellationToken ct);
    ErrorOr<IReadOnlyList<ServerImportRetryFile>> ObserveRetry(
        string directory, ServerImportSelection selection, DateTimeOffset now, CancellationToken ct);

    /// <summary>
    ///     Reads declared archive entry counts for a likely selection before acceptance locks the
    ///     folder, so the lock never waits on archive I/O. The read is bounded by a deadline and may
    ///     return no counts.
    /// </summary>
    Task<ServerImportEntryCounts> ReadEntryCountsAsync(string directory, IReadOnlyList<ServerImportFile> files, CancellationToken ct);

    /// <summary>
    ///     Checks workspace capacity and the extraction entry budget for the accepted selection,
    ///     reusing counts read earlier without reading any archive.
    /// </summary>
    ErrorOr<Success> ValidateCapacity(string directory, IReadOnlyList<ServerImportFile> files, ServerImportEntryCounts entryCounts);
}

public interface IServerImportStore
{
    Task AcquireAcceptanceLockAsync(CancellationToken ct);
    Task<ServerImportActivity?> ReadActivityAsync(string directory, CancellationToken ct);
    Task<ServerImportJob?> ReadJobAsync(Guid? jobId, CancellationToken ct);
    Task<IReadOnlyList<ServerImportFile>> FindUnsubmittedFilesAsync(
        string directory, IReadOnlyList<ServerImportFile> ready, CancellationToken ct);
    Task<ServerImportSelection?> ReadSelectionAsync(Guid jobId, CancellationToken ct);
    Task<ServerImportRetryBatch?> ReadRetryBatchAsync(string directory, Guid jobId, CancellationToken ct);
    Task StageActivityAsync(string directory, ServerImportActivity activity, CancellationToken ct);
    void StageSelection(Guid jobId, ServerImportSelection selection);
}
