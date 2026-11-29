using System.Collections.Frozen;
using System.IO.Abstractions;
using ErrorOr;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Romd.Admin.Application.Ingestion.Extraction;

namespace Romd.Infrastructure.Import;

/// <summary>
///     Request-time mirror of the worker's whole-workspace entry check, so a path or server import
///     that cannot fit the extraction entry budget is rejected before anything is copied. Staged
///     entries plus one extraction folder per archive is a lower bound that needs no archive I/O.
///     Declared entry counts are read on a background thread that the request waits on for at most
///     <see cref="ScanDeadline" />, because opening an archive or reading its metadata can block on a
///     network mount without observing cancellation. A selection whose scan does not finish in time,
///     or that finds another scan still running, is accepted on its lower bound, and the worker's
///     check in <see cref="Jobs.Executors.ArchiveExtractionStep" /> still rejects it before any
///     extraction. Abandoning a scan, skipping one, and an abandoned scan's end are logged, so a read
///     that never returns shows up as a held gate rather than as silently skipped scans.
/// </summary>
public sealed class ImportEntryBudgetCheck
{
    /// <summary>
    ///     The most archive metadata reading adds to an acceptance request. It keeps a 40,000-archive
    ///     selection well inside common proxy timeouts (Cloudflare's is 100 seconds).
    /// </summary>
    public static readonly TimeSpan ScanDeadline = TimeSpan.FromSeconds(5);

    /// <summary>
    ///     How long one scan can hold the gate before a skipped request warns that it looks stuck.
    ///     Any hold past <see cref="ScanDeadline" /> means a read is ignoring its cancellation.
    /// </summary>
    internal static readonly TimeSpan StuckScanWarningAfter = TimeSpan.FromMinutes(1);

    private readonly IArchiveExtractorResolver _archives;
    private readonly ArchiveExtractionLimits _limits;
    private readonly IFileSystem _fileSystem;
    private readonly ImportEntryScanGate _scanGate;
    private readonly TimeProvider _clock;
    private readonly ILogger<ImportEntryBudgetCheck> _logger;
    private readonly TimeSpan _scanDeadline;

    public ImportEntryBudgetCheck(IArchiveExtractorResolver archives, ArchiveExtractionLimits limits, IFileSystem fileSystem,
        ImportEntryScanGate scanGate, TimeProvider clock, ILogger<ImportEntryBudgetCheck> logger)
        : this(archives, limits, fileSystem, scanGate, clock, logger, ScanDeadline)
    {
    }

    internal ImportEntryBudgetCheck(
        IArchiveExtractorResolver archives, ArchiveExtractionLimits limits, IFileSystem fileSystem, TimeSpan scanDeadline,
        ILogger<ImportEntryBudgetCheck>? logger = null, TimeProvider? clock = null)
        : this(archives, limits, fileSystem, new ImportEntryScanGate(), clock ?? TimeProvider.System,
            logger ?? NullLogger<ImportEntryBudgetCheck>.Instance, scanDeadline)
    {
    }

    private ImportEntryBudgetCheck(IArchiveExtractorResolver archives, ArchiveExtractionLimits limits, IFileSystem fileSystem,
        ImportEntryScanGate scanGate, TimeProvider clock, ILogger<ImportEntryBudgetCheck> logger, TimeSpan scanDeadline)
    {
        _archives = archives;
        _limits = limits;
        _fileSystem = fileSystem;
        _scanGate = scanGate;
        _clock = clock;
        _logger = logger;
        _scanDeadline = scanDeadline;
    }

    public async Task<ErrorOr<Success>> ValidateAsync(IReadOnlyCollection<ImportFile> files, CancellationToken ct) =>
        Validate(files, await ReadDeclaredEntriesAsync(files, ct));

    /// <summary>
    ///     Reads the selection's declared archive entry counts within <see cref="ScanDeadline" />.
    ///     An archive missing from the result was not read in time, could not be read, or was skipped
    ///     because the lower bound already fails or another scan holds the gate.
    /// </summary>
    public async Task<IReadOnlyDictionary<ImportFile, int>> ReadDeclaredEntriesAsync(
        IReadOnlyCollection<ImportFile> files, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        ImportFile[] archives = SelectArchives(files);
        // Declared entries the selection can absorb before it provably overruns the budget.
        long allowance = _limits.MaxTotalEntries - CountStagedEntries(files) - archives.Length;
        if (archives.Length == 0 || allowance < 0 || _scanDeadline <= TimeSpan.Zero)
            return FrozenDictionary<ImportFile, int>.Empty;
        if (!_scanGate.TryEnter(_clock, out var heldFor))
        {
            LogSkippedScan(archives.Length, heldFor);
            return FrozenDictionary<ImportFile, int>.Empty;
        }

        long startedAt = _clock.GetTimestamp();
        var scan = Task.Factory.StartNew(() => ScanAsync(archives, allowance), CancellationToken.None,
            TaskCreationOptions.LongRunning, TaskScheduler.Default).Unwrap();
        try
        {
            return await scan.WaitAsync(_scanDeadline, ct);
        }
        catch (TimeoutException)
        {
            _logger.LogWarning(
                "Stopped waiting for entry counts of {ArchiveCount} archives after {ScanDeadline}; accepting on the lower bound and leaving the entry check to the import job.",
                archives.Length, _scanDeadline);
            ObserveAbandonedScan(scan, archives.Length, startedAt);
            return FrozenDictionary<ImportFile, int>.Empty;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            ObserveAbandonedScan(scan, archives.Length, startedAt);
            throw;
        }
    }

    private void LogSkippedScan(int archiveCount, TimeSpan heldFor)
    {
        if (heldFor >= StuckScanWarningAfter)
            _logger.LogWarning(
                "Skipped reading entry counts of {ArchiveCount} archives because an earlier archive scan has not returned after {HeldFor}; it may be blocked on the import source, and imports are accepted on the lower bound until it returns.",
                archiveCount, heldFor);
        else
            _logger.LogDebug(
                "Skipped reading entry counts of {ArchiveCount} archives because another archive scan has run for {HeldFor}.",
                archiveCount, heldFor);
    }

    /// <summary>
    ///     Reports how an abandoned scan ends. Observing its fault here also keeps it off
    ///     UnobservedTaskException; the worker reads the same archive and reports the failure.
    /// </summary>
    private void ObserveAbandonedScan(Task scan, int archiveCount, long startedAt) =>
        _ = scan.ContinueWith(task =>
            {
                if (task.Exception is { } error)
                    _logger.LogWarning(error, "An abandoned scan of {ArchiveCount} archives failed after {Elapsed}.",
                        archiveCount, _clock.GetElapsedTime(startedAt));
                else
                    _logger.LogInformation("An abandoned scan of {ArchiveCount} archives finished after {Elapsed}.",
                        archiveCount, _clock.GetElapsedTime(startedAt));
            }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);

    /// <summary>
    ///     Checks the selection against the budget using only counts already read; archives without
    ///     one contribute just their extraction folder.
    /// </summary>
    public ErrorOr<Success> Validate(IReadOnlyCollection<ImportFile> files, IReadOnlyDictionary<ImportFile, int> declaredEntries) =>
        ImportPreflight.ValidateExtractionEntries(CountStagedEntries(files),
            SelectArchives(files).Select(archive => declaredEntries.GetValueOrDefault(archive)), _limits);

    private ImportFile[] SelectArchives(IEnumerable<ImportFile> files) =>
        files.Where(file => _archives.IsArchive(Path.GetFileName(file.AbsolutePath))).ToArray();

    /// <summary>
    ///     Runs off the request and owns everything it touches, so an abandoned scan only finishes its
    ///     blocked read, disposes the archive and releases the gate. Its own deadline stops readers
    ///     that do observe cancellation.
    /// </summary>
    private async Task<IReadOnlyDictionary<ImportFile, int>> ScanAsync(ImportFile[] archives, long allowance)
    {
        try
        {
            var declared = new Dictionary<ImportFile, int>();
            using var deadline = new CancellationTokenSource(_scanDeadline);
            foreach (var archive in archives)
            {
                if (deadline.IsCancellationRequested || allowance < 0)
                    break;
                try
                {
                    int entryCount = await ReadDeclaredEntryCountAsync(archive.AbsolutePath, deadline.Token);
                    declared[archive] = entryCount;
                    allowance -= entryCount;
                }
                catch (OperationCanceledException) when (deadline.IsCancellationRequested)
                {
                    break;
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException)
                {
                    // The worker reports an unreadable archive; here it keeps only its lower-bound entry.
                }
            }

            return declared.ToFrozenDictionary();
        }
        finally
        {
            _scanGate.Exit();
        }
    }

    /// <summary>
    ///     Counts the files and folders the copy creates in the workspace, which mirrors the relative
    ///     paths. Case-insensitive keys keep the count a lower bound on any workspace volume.
    /// </summary>
    private static long CountStagedEntries(IEnumerable<ImportFile> files)
    {
        var entries = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var file in files)
        {
            string? entry = file.RelativePath;
            while (!string.IsNullOrEmpty(entry) && entries.Add(entry))
                entry = Path.GetDirectoryName(entry);
        }

        return entries.Count;
    }

    private async Task<int> ReadDeclaredEntryCountAsync(string archive, CancellationToken ct)
    {
        var extractor = _archives.GetExtractor(Path.GetFileName(archive))
            ?? throw new InvalidOperationException($"No archive extractor available for '{Path.GetFileName(archive)}'.");
        int entryCount = 0;
        await using var stream = _fileSystem.File.Open(archive, FileMode.Open, FileAccess.Read, FileShare.Read);
        await foreach (var _ in extractor.EnumerateAsync(stream, ct))
            entryCount++;
        return entryCount;
    }
}
