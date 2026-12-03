using System.IO.Abstractions;
using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Ingestion.Extraction;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Infrastructure.Import;

namespace Romd.Infrastructure.Jobs.Executors;

/// <summary>
///     Recursively extracts archives inside an upload workspace under a job-wide
///     <see cref="ExtractionBudget" />. The workspace root is scanned once; that scan counts
///     every staged entry so the entry budget opens at the ceiling minus staged content, and a
///     workspace whose staged entries plus top-level archives' declared output cannot fit that
///     ceiling is rejected via <see cref="ImportPreflight.ValidateExtractionEntries" /> before any
///     archive is extracted. Each round then scans only the extraction directories created by the
///     previous round, so nested archives are re-checked without whole-workspace rescans. Before extracting each
///     archive the workspace volume's free space is compared against the extraction floor and
///     the byte budget is re-clamped to it, the archive's declared shape is validated via
///     <see cref="ImportPreflight.ValidateArchiveExpansion" />, and its declared totals are
///     pre-checked against the remaining budget. The budget is then charged live by the extractor
///     for every created file, directory, and write chunk, so declared lies are stopped at the
///     budget boundary mid-write. Extraction always targets a fresh, collision-free directory —
///     staged files are never overwritten — and archives whose entries collide on one extracted
///     path are rejected outright. Violations throw and fail the job with the named error; budget
///     overruns are permanent failures because the journaled budget never grows on retry.
/// </summary>
public sealed class ArchiveExtractionStep
{
    private readonly IArchiveExtractorResolver _archiveResolver;
    private readonly IFileSystem _fileSystem;
    private readonly ArchiveExtractionLimits _limits;
    private readonly ILogger<ArchiveExtractionStep> _logger;
    private readonly long _maxJournalBytes;

    public ArchiveExtractionStep(
        IArchiveExtractorResolver archiveResolver,
        IFileSystem fileSystem,
        ArchiveExtractionLimits limits,
        ILogger<ArchiveExtractionStep> logger)
        : this(archiveResolver, fileSystem, limits, logger, ArchiveExtractionJournal.DefaultMaxBytes)
    {
    }

    internal ArchiveExtractionStep(
        IArchiveExtractorResolver archiveResolver,
        IFileSystem fileSystem,
        ArchiveExtractionLimits limits,
        ILogger<ArchiveExtractionStep> logger,
        long maxJournalBytes)
    {
        _archiveResolver = archiveResolver;
        _fileSystem = fileSystem;
        _limits = limits;
        _logger = logger;
        _maxJournalBytes = maxJournalBytes;
    }

    /// <param name="sourcePaths">
    ///     Workspace-relative keys ('/' separated) of files ingestion reads in place from the source.
    ///     They and their folders are never chosen as extraction output.
    /// </param>
    public async Task<IReadOnlyDictionary<string, string>> ExtractRecursivelyAsync(string directory, CancellationToken ct,
        Func<string, CancellationToken, Task>? onArchive = null, bool recordArchiveRoots = false,
        IEnumerable<string>? sourcePaths = null, IReadOnlyDictionary<string, SourceFileIdentity>? copyArchiveIdentities = null)
    {
        directory = Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory));
        var reserved = ReserveSourcePaths(sourcePaths ?? []);
        bool recordCopyArchiveRoots = copyArchiveIdentities is { Count: > 0 };
        long availableBytes = _fileSystem.DriveInfo.New(directory).AvailableFreeSpace;
        var recovered = await ArchiveExtractionJournal.OpenAsync(directory, _limits, _maxJournalBytes, ct);
        using var journal = recovered
            ?? await CreateJournalAsync(directory, availableBytes, recordArchiveRoots, recordCopyArchiveRoots, ct);

        await DrainAsync(journal, reserved, availableBytes, recordArchiveRoots, recordCopyArchiveRoots,
            recovered is null ? copyArchiveIdentities : null, onArchive, ct);
        // A previous extraction attempt can recover its workspace, but the checkpoint does
        // not identify each original output leaf. Its root map alone cannot certify cache membership.
        if (journal.RecordsCopyArchiveRoots && recovered is not null ||
            recordCopyArchiveRoots && !journal.RecordsCopyArchiveRoots)
            return new Dictionary<string, string>();
        return journal.PublishedRoots ?? new Dictionary<string, string>();
    }

    internal async Task ExtractDeferredAsync(string directory, string source, string target, SourceFileIdentity identity,
        Func<CancellationToken, Task> stage, CancellationToken ct)
    {
        using var journal = await ArchiveExtractionJournal.OpenAsync(directory, _limits, _maxJournalBytes, ct)
            ?? throw new JobPermanentFailureException("A deferred archive is missing its extraction checkpoint.");
        journal.FinishSourceCleanup();
        var next = journal.Next;
        var recorded = journal.DeferredArchive;
        if (recorded?.Source == source)
        {
            if (recorded.Target != target)
                throw new JobPermanentFailureException("A deferred archive's extraction path changed.");
            if (next is null)
                return;
        }

        string stagedPath = ArchiveExtractionJournal.Resolve(directory, source);
        if (next is null)
        {
            int stagedEntries = 1;
            for (string? parent = Path.GetDirectoryName(stagedPath); parent is not null && !Directory.Exists(parent);
                 parent = Path.GetDirectoryName(parent))
                stagedEntries++;
            if (stagedEntries > journal.RemainingEntries)
                throw new JobPermanentFailureException("A deferred archive cannot fit the remaining extraction entry budget.");
            await journal.EnqueueDeferredAsync(new ArchiveExtractionWork(source, 1, identity.SizeBytes, identity.LastWriteTimeUtc),
                target, stagedEntries, ct);
        }
        else if (recorded?.Source != source || (next.Source != source &&
                 !next.Source.StartsWith(target + Path.DirectorySeparatorChar, StringComparison.Ordinal)))
            throw new JobPermanentFailureException("A different deferred archive owns the remaining extraction work.");

        // The journal charges the source and its directories before the copy may create them.
        // A delivery interrupted before the rename can restage the same exact version.
        if (journal.Next is { Depth: 1, Source: var pending } && pending == source && !File.Exists(stagedPath))
            await stage(ct);

        await DrainAsync(journal, [], _fileSystem.DriveInfo.New(directory).AvailableFreeSpace,
            requireCompleteExtraction: true, recordCopyArchiveRoots: false, null, null, ct);
    }

    private async Task DrainAsync(ArchiveExtractionJournal journal, HashSet<string> reserved, long availableBytes,
        bool requireCompleteExtraction, bool recordCopyArchiveRoots,
        IReadOnlyDictionary<string, SourceFileIdentity>? copyArchiveIdentities,
        Func<string, CancellationToken, Task>? onArchive, CancellationToken ct)
    {
        string directory = journal.Workspace;
        // Publication was recorded before unlinking the source. Finish an interrupted unlink
        // before touching nested archives or admitting the workspace to classification.
        journal.FinishSourceCleanup();
        var budget = ExtractionBudget.Restore(_limits, availableBytes, journal.RemainingEntries, journal.RemainingBytes);

        while (journal.Next is { } archive)
        {
            ct.ThrowIfCancellationRequested();
            if (archive.Depth > _limits.MaxNestingDepth)
                throw new InvalidOperationException($"Archive nesting exceeds the limit of {_limits.MaxNestingDepth} levels.");
            archive.ValidateSource(directory);
            string source = ArchiveExtractionJournal.Resolve(directory, archive.Source);
            if (onArchive is not null)
                await onArchive(archive.Source, ct);

            // The chosen name precedes every output mutation; the last completion holds the
            // pre-attempt quota.
            if (archive.Target is null)
                archive = await journal.RecordTargetAsync(
                    Path.GetRelativePath(directory, ChooseExtractionDirectory(source, directory, reserved)), ct);
            string target = ArchiveExtractionJournal.Resolve(directory, archive.Target!);
            if (Directory.Exists(target))
                Directory.Delete(target, recursive: true);
            if (File.Exists(target))
                throw new JobPermanentFailureException("The extraction output path was replaced by a file.");

            bool needsCopyProof = recordCopyArchiveRoots && archive.Depth == 1;
            SourceFileIdentity? expectedCopy = journal.RecordsCopyArchiveRoots && needsCopyProof
                ? copyArchiveIdentities?.GetValueOrDefault(archive.Source)
                : null;
            var (complete, copyVerified) = await ExtractArchiveAsync(source, directory, target, budget, requireCompleteExtraction,
                expectedCopy, ct);
            foreach (string output in Directory.EnumerateFiles(target, "*", SearchOption.AllDirectories))
                if (Path.GetRelativePath(directory, output).Length > Romd.Domain.Jobs.JobItem.MaxFileNameLength)
                    throw new JobPermanentFailureException("An extracted upload path exceeds the 1000-character journal limit.");
            var nested = FindArchives(target).Select(path => ArchiveExtractionWork.Create(directory, path, archive.Depth + 1)).ToList();
            await journal.RecordCompletionAsync(budget.RemainingEntries, budget.RemainingBytes, nested, ct,
                complete && (!needsCopyProof || copyVerified));
            journal.FinishSourceCleanup();
        }
        // A drained queue is also a checkpoint: a crash before the DB phase transition must not
        // rescan extracted archives as new inputs or reset cumulative quotas/depth.
        journal.Sync();
    }

    private async Task<ArchiveExtractionJournal> CreateJournalAsync(
        string directory, long availableBytes, bool recordArchiveRoots, bool recordCopyArchiveRoots, CancellationToken ct)
    {
        (long stagedEntryCount, List<string> archives) = ScanStagedWorkspace(directory);
        await ValidateWorkspaceFitsEntryBudgetAsync(stagedEntryCount, archives, ct);
        var initialBudget = new ExtractionBudget(_limits, availableBytes, stagedEntryCount);
        return await ArchiveExtractionJournal.CreateAsync(
            directory, _limits, initialBudget, archives, recordArchiveRoots, _maxJournalBytes, ct, recordCopyArchiveRoots);
    }

    private async Task<(bool Complete, bool CopyVerified)> ExtractArchiveAsync(
        string file,
        string workspaceDirectory,
        string targetDir,
        ExtractionBudget budget,
        bool requireCompleteExtraction,
        SourceFileIdentity? expectedCopy,
        CancellationToken ct)
    {
        string archiveName = Path.GetFileName(file);
        var extractor = GetExtractor(archiveName);

        // Compressed inputs can expand well past the preflight estimate, so re-check free space
        // on the workspace volume before extracting each archive.
        long availableBytes = _fileSystem.DriveInfo.New(workspaceDirectory).AvailableFreeSpace;
        if (availableBytes < _limits.SpaceFloorBytes)
        {
            throw new InvalidOperationException(
                $"Insufficient disk space to extract '{archiveName}': " +
                $"{availableBytes:N0} bytes available on the workspace volume; at least " +
                $"{_limits.SpaceFloorBytes:N0} bytes required.");
        }

        // Other jobs can consume the volume mid-import: the byte budget captured at job start
        // must shrink to what the volume can actually hold right now.
        budget.ClampBytesToAvailableSpace(availableBytes);

        var declared = await ReadDeclaredTotalsAsync(extractor, file, ct);
        ThrowIfError(ImportPreflight.ValidateArchiveExpansion(
            archiveName, declared.EntryCount, declared.UncompressedBytes, declared.CompressedBytes, _limits));
        ThrowIfBudgetError(budget.ValidateDeclared(archiveName, declared.EntryCount, declared.UncompressedBytes));

        try
        {
            if (!budget.TryChargeEntry())
                throw new ExtractionQuotaExceededException("Creating the extraction directory exceeds the entry budget.");
            Directory.CreateDirectory(targetDir);
            _logger.LogDebug("Extracting {Archive} to {Target}", file, targetDir);

            await using (var stream = File.OpenRead(file))
            {
                bool isStagedCopy = expectedCopy is not null && MatchesCopy(stream, expectedCopy);
                var extracted = await extractor.ExtractAllAsync(stream, targetDir, budget, ct);
                bool complete = extracted.Count == declared.EntryCount;
                if (requireCompleteExtraction && !complete)
                    throw new InvalidDataException($"'{archiveName}' contains entries that could not be safely extracted.");
                return (complete, isStagedCopy && MatchesCopy(stream, expectedCopy!));
            }
        }
        catch (ExtractionQuotaExceededException)
        {
            throw new JobPermanentFailureException(ImportErrors.ExtractionBudgetExceededDuringExtraction(
                archiveName, budget.RemainingEntries, budget.RemainingBytes).Description);
        }
        catch (ArchiveEntryCollisionException ex)
        {
            throw new InvalidOperationException(
                ImportErrors.ArchiveEntryCollision(archiveName, ex.EntryPath).Description);
        }
    }

    private static bool MatchesCopy(FileStream stream, SourceFileIdentity expected)
    {
        try
        {
            return SourceFileIdentity.Of(stream.SafeFileHandle) == expected;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ObjectDisposedException)
        {
            return false;
        }
    }

    /// <summary>
    ///     Single walk of the staged workspace that counts every staged entry (files AND
    ///     directories — both are inodes) and collects the archives to extract. The entry budget
    ///     opens at <see cref="ArchiveExtractionLimits.MaxTotalEntries" /> minus this count, so
    ///     extraction can never grow the workspace past the import-wide ceiling. Policy for
    ///     archives: a staged archive counts in the staged total AND its extracted contents
    ///     charge the budget, with no credit-back when the extracted archive file is deleted —
    ///     conservative and monotonic, matching the byte budget's no-credit-back policy. If
    ///     staged content alone meets or exceeds the ceiling, the budget opens at zero and the
    ///     first archive fails with the named budget error.
    /// </summary>
    private (long StagedEntryCount, List<string> Archives) ScanStagedWorkspace(string root)
    {
        long stagedEntryCount = 0;
        var archives = new List<string>();
        var directories = new Stack<string>();
        directories.Push(root);
        while (directories.TryPop(out string? directory))
        {
            if ((File.GetAttributes(directory) & FileAttributes.ReparsePoint) != 0)
                throw new JobPermanentFailureException("Extraction cannot traverse symbolic links.");
            foreach (FileSystemInfo entry in new DirectoryInfo(directory).EnumerateFileSystemInfos())
            {
                if (++stagedEntryCount > _limits.MaxTotalEntries)
                    throw new JobPermanentFailureException("The upload workspace exceeds the extraction entry limit.");
                if ((entry.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new JobPermanentFailureException("Extraction cannot traverse symbolic links.");
                if (entry is DirectoryInfo)
                    directories.Push(entry.FullName);
                else if (_archiveResolver.IsArchive(entry.Name))
                    archives.Add(entry.FullName);
            }
        }

        archives.Sort(StringComparer.Ordinal);
        return (stagedEntryCount, archives);
    }

    private List<string> FindArchives(string root) => ScanStagedWorkspace(root).Archives;

    /// <summary>
    ///     Rejects a workspace that cannot fit the entry budget before any archive output exists,
    ///     instead of failing partway through extraction.
    /// </summary>
    private async Task ValidateWorkspaceFitsEntryBudgetAsync(
        long stagedEntryCount,
        List<string> archives,
        CancellationToken ct)
    {
        var declaredEntryCounts = new List<int>(archives.Count);
        foreach (string archive in archives)
        {
            var declared = await ReadDeclaredTotalsAsync(GetExtractor(Path.GetFileName(archive)), archive, ct);
            declaredEntryCounts.Add(declared.EntryCount);
        }

        ThrowIfBudgetError(ImportPreflight.ValidateExtractionEntries(stagedEntryCount, declaredEntryCounts, _limits));
    }

    private IArchiveExtractor GetExtractor(string archiveName) =>
        _archiveResolver.GetExtractor(archiveName)
        ?? throw new InvalidOperationException($"No archive extractor available for '{archiveName}'.");

    private static void ThrowIfError(ErrorOr<Success> result)
    {
        if (result.IsError)
        {
            throw new InvalidOperationException(result.FirstError.Description);
        }
    }

    /// <summary>The budget is journaled and never grows, so a retry cannot fit an overrun.</summary>
    private static void ThrowIfBudgetError(ErrorOr<Success> result)
    {
        if (result.IsError)
        {
            throw new JobPermanentFailureException(result.FirstError.Description);
        }
    }

    /// <summary>
    ///     Chooses a fresh, collision-free extraction directory next to the archive. Staged paths
    ///     are never writable by extraction: if the archive's base name is already taken (file or
    ///     directory, in the workspace or as a source read in place), a ".extracted" /
    ///     ".extracted-N" suffix is probed until unused, so a manifest entry's workspace-relative
    ///     path always binds to exactly its staged bytes. The caller journals this choice before
    ///     creation; creating the directory charges the entry budget.
    /// </summary>
    internal static string ChooseExtractionDirectory(
        string archivePath,
        string workspaceDirectory,
        HashSet<string> reservedSourcePaths,
        Action<string>? observeCandidate = null)
    {
        string parent = Path.GetDirectoryName(archivePath) ?? workspaceDirectory;
        string baseName = Path.GetFileNameWithoutExtension(archivePath);
        string candidate = Path.Combine(parent, baseName);
        for (int attempt = 1; ; attempt++)
        {
            string relative = ImportManifest.NormalizeRelativePath(Path.GetRelativePath(workspaceDirectory, candidate));
            observeCandidate?.Invoke(relative);
            if (!File.Exists(candidate) && !Directory.Exists(candidate) && !reservedSourcePaths.Contains(relative))
                return candidate;

            string suffix = attempt == 1 ? ".extracted" : $".extracted-{attempt}";
            candidate = Path.Combine(parent, baseName + suffix);
        }
    }

    /// <summary>Source keys plus every folder above them, all '/' separated and workspace-relative.</summary>
    internal static HashSet<string> ReserveSourcePaths(IEnumerable<string> sourcePaths)
    {
        var reserved = new HashSet<string>(StringComparer.Ordinal);
        foreach (string path in sourcePaths)
            for (string? current = path; current is not null && reserved.Add(current);)
                current = current.LastIndexOf('/') is var slash and > 0 ? current[..slash] : null;
        return reserved;
    }

    private static async Task<DeclaredArchiveTotals> ReadDeclaredTotalsAsync(
        IArchiveExtractor extractor,
        string file,
        CancellationToken ct)
    {
        long compressedBytes = new FileInfo(file).Length;
        int entryCount = 0;
        long uncompressedBytes = 0;

        await using var stream = File.OpenRead(file);
        await foreach (var entry in extractor.EnumerateAsync(stream, ct))
        {
            entryCount = checked(entryCount + 1);
            if (!entry.IsDirectory)
            {
                if (entry.UncompressedSize < 0 || entry.UncompressedSize > long.MaxValue - uncompressedBytes)
                    throw new InvalidDataException("Archive declared uncompressed totals exceed the supported size range.");
                uncompressedBytes += entry.UncompressedSize;
            }
        }

        return new DeclaredArchiveTotals(entryCount, uncompressedBytes, compressedBytes);
    }

    private sealed record DeclaredArchiveTotals(
        int EntryCount,
        long UncompressedBytes,
        long CompressedBytes);
}
