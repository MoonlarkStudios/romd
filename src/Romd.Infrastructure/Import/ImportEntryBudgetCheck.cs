using System.IO.Abstractions;
using ErrorOr;
using Romd.Admin.Application.Ingestion.Extraction;

namespace Romd.Infrastructure.Import;

/// <summary>
///     Request-time mirror of the worker's whole-workspace entry check, so a path or server import
///     that cannot fit the extraction entry budget is rejected before anything is copied. Staged
///     entries plus one extraction folder per archive is a lower bound that needs no archive I/O.
///     Declared entry counts are then read until <see cref="ScanDeadline" />; a selection whose scan
///     does not finish in time is accepted, and the worker's check in
///     <see cref="Jobs.Executors.ArchiveExtractionStep" /> still rejects it before any extraction.
/// </summary>
public sealed class ImportEntryBudgetCheck
{
    /// <summary>
    ///     The most archive metadata reading adds to an acceptance request. It keeps a 40,000-archive
    ///     selection well inside common proxy timeouts (Cloudflare's is 100 seconds).
    /// </summary>
    public static readonly TimeSpan ScanDeadline = TimeSpan.FromSeconds(5);

    private readonly IArchiveExtractorResolver _archives;
    private readonly ArchiveExtractionLimits _limits;
    private readonly IFileSystem _fileSystem;
    private readonly TimeSpan _scanDeadline;

    public ImportEntryBudgetCheck(IArchiveExtractorResolver archives, ArchiveExtractionLimits limits, IFileSystem fileSystem)
        : this(archives, limits, fileSystem, ScanDeadline)
    {
    }

    internal ImportEntryBudgetCheck(
        IArchiveExtractorResolver archives, ArchiveExtractionLimits limits, IFileSystem fileSystem, TimeSpan scanDeadline)
    {
        _archives = archives;
        _limits = limits;
        _fileSystem = fileSystem;
        _scanDeadline = scanDeadline;
    }

    public async Task<ErrorOr<Success>> ValidateAsync(IReadOnlyCollection<ImportFile> files, CancellationToken ct)
    {
        string[] archives = files.Select(file => file.AbsolutePath)
            .Where(path => _archives.IsArchive(Path.GetFileName(path))).ToArray();
        long stagedEntryCount = CountStagedEntries(files);
        // An archive that is not scanned yet contributes only its extraction folder.
        int[] declaredEntryCounts = new int[archives.Length];
        var lowerBound = ImportPreflight.ValidateExtractionEntries(stagedEntryCount, declaredEntryCounts, _limits);
        if (lowerBound.IsError)
            return lowerBound;

        long remainingEntries = _limits.MaxTotalEntries - stagedEntryCount - archives.Length;
        using var deadline = new CancellationTokenSource(_scanDeadline);
        using var scan = CancellationTokenSource.CreateLinkedTokenSource(ct, deadline.Token);
        for (int index = 0; index < archives.Length; index++)
        {
            ct.ThrowIfCancellationRequested();
            if (deadline.IsCancellationRequested)
                return Result.Success;
            try
            {
                declaredEntryCounts[index] = await ReadDeclaredEntryCountAsync(archives[index], scan.Token);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                return Result.Success;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException)
            {
                // The worker reports an unreadable archive; here it keeps only its lower-bound entry.
                continue;
            }

            remainingEntries -= declaredEntryCounts[index];
            if (remainingEntries < 0)
                return ImportPreflight.ValidateExtractionEntries(stagedEntryCount, declaredEntryCounts, _limits);
        }

        return Result.Success;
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
