using System.Collections.Immutable;
using System.IO.Abstractions;
using System.Runtime.ExceptionServices;
using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Extraction;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Preparation;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Jobs;

namespace Romd.Infrastructure.Import;

/// <summary>
///     The entries staging admitted, and the import folder's device and inode measured before the
///     first original read in place was recorded (null when nothing was read in place).
/// </summary>
internal sealed record StagedEntries(List<ImportManifestEntry> Entries, (ulong? Device, ulong? Inode)? Root);

internal sealed record InspectedPathImport(
    string DataDirectory, string RequestedPath, string AllowedRoot, ImmutableArray<ImportFile> Files, PathImportFacts Facts,
    bool VerifyFileVersions = false) : IPathImportPlan;

/// <summary>
///     Shared source inspection and copying; it never saves jobs or deletes source originals.
///     Admin acceptance inspects; the worker's <see cref="PathImportStaging" /> inspects again and copies.
///     Move mode copies every file. Copy mode copies only archives, decided by filename, and
///     ingestion reads every other file in place from the source.
/// </summary>
internal static class PathImportFiles
{
    internal const string TargetCleanupFailureKey = "Romd.PathImport.TargetCleanupFailure";

    internal static bool CopiesIntoWorkspace(ImportFile file, bool move, IArchiveExtractorResolver archives) =>
        move || archives.IsArchive(Path.GetFileName(file.AbsolutePath));

    internal static ErrorOr<InspectedPathImport> Inspect(
        string dataDirectory, string sourcePath, bool move, IArchiveExtractorResolver archives, IPathValidator validator,
        IFileSystem fileSystem, CancellationToken ct, bool deferOfflineSource = false)
    {
        var rootValidation = validator.ValidateImportRoot(sourcePath);
        if (rootValidation.IsError)
            return rootValidation.Errors;
        string sourceRoot = Path.TrimEndingDirectorySeparator(Path.GetFullPath(sourcePath));
        var enumeration = new ImportSourceEnumerator(validator).Enumerate(sourceRoot, ImportPreflight.MaxFileCount, ct);
        if (enumeration.IsError)
            return enumeration.Errors;
        var (files, skipped) = enumeration.Value;
        if (files.Count == 0)
        {
            // Before staging has an identity for the source, an empty directory can be an uncovered mount point.
            if (deferOfflineSource && SourceFileFence.IsMissingOrEmpty(sourceRoot))
                throw SourceFileFence.Unavailable();
            return ImportErrors.NoFilesFound(sourcePath);
        }
        if (files.Any(file => file.RelativePath.Length > JobItem.MaxFileNameLength))
            return Error.Validation("Import.PathTooLong", "Upload relative paths must fit the 1000-character outcome journal.");
        var preflight = CheckCapacity(dataDirectory, fileSystem, files.Count,
            files.Where(file => CopiesIntoWorkspace(file, move, archives)).Sum(file => file.SizeBytes));
        if (preflight.IsError)
            return preflight.Errors;
        return new InspectedPathImport(Path.GetFullPath(dataDirectory), sourcePath, rootValidation.Value, files.ToImmutableArray(),
            new PathImportFacts(sourceRoot, $"{Path.GetFileName(sourceRoot)}/", files.Count,
                skipped.Select(issue => new ImportPreparationIssue(issue.Path, issue.Reason)).ToImmutableArray()));
    }

    internal static ErrorOr<InspectedPathImport> InspectSelection(
        string dataDirectory, string sourcePath, ServerImportSelection selection, IPathValidator validator, IFileSystem fileSystem)
    {
        var allowed = validator.ValidateImportRoot(sourcePath);
        if (allowed.IsError)
            return allowed.Errors;

        string root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(sourcePath));
        var files = ImmutableArray.CreateBuilder<ImportFile>(selection.Files.Count);
        foreach (var file in selection.Files)
        {
            string? path = ResolveSelectionPath(root, file.RelativePath);
            if (path is null)
                return Error.Validation("Import.InvalidSelection", "A saved import file is outside the configured folder.");

            files.Add(new ImportFile(path, file.RelativePath, file.Bytes) { LastWriteTimeUtc = file.LastWriteUtc });
        }

        var capacity = CheckCapacity(dataDirectory, fileSystem, files.Count, files.Sum(file => file.SizeBytes));
        if (capacity.IsError)
            return capacity.Errors;

        return new InspectedPathImport(Path.GetFullPath(dataDirectory), sourcePath, allowed.Value, files.MoveToImmutable(),
            new PathImportFacts(root, $"{Path.GetFileName(root)}/", selection.Files.Count, []), VerifyFileVersions: true);
    }

    internal static string? ResolveSelectionPath(string root, string relativePath)
    {
        if (Path.IsPathRooted(relativePath))
            return null;

        string path = Path.GetFullPath(relativePath, root);
        string relative = Path.GetRelativePath(root, path);
        return !string.Equals(relative, relativePath, StringComparison.Ordinal) || relative is "." or ".." ||
            relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal)
            ? null
            : path;
    }

    internal static ErrorOr<Success> CheckCapacity(string dataDirectory, IFileSystem fileSystem, int count, long bytes)
    {
        string jobs = Path.Combine(dataDirectory, "temp", "jobs");
        Directory.CreateDirectory(jobs);
        return ImportPreflight.Validate(count, bytes, fileSystem.DriveInfo.New(jobs).AvailableFreeSpace);
    }

    /// <summary>
    ///     Copies or records each file. Before it records the first original read in place it measures the
    ///     import folder's device and inode, so every recorded identity is from no earlier than that
    ///     measurement. Staging that reads nothing in place never measures the folder.
    /// </summary>
    internal static async Task<StagedEntries> PopulateAsync(
        InspectedPathImport plan, Guid jobId, bool move, IArchiveExtractorResolver archives, IFileClassifier classifier,
        IPathValidator validator, IFileSystem fileSystem, TimeProvider clock, Action<ImportCopyIssue> recordIssue,
        Func<(ulong? Device, ulong? Inode), (ulong? Device, ulong? Inode)> measuredRoot, CancellationToken ct,
        Func<ImportFile, CancellationToken, Task>? beforeCopy = null, Action<string>? beforeSourceOpen = null)
    {
        string workDirectory = WorkspaceInputCopies.DirectoryFor(plan.DataDirectory, jobId);
        Directory.CreateDirectory(workDirectory);
        var copied = new List<ImportManifestEntry>(plan.Files.Length);
        (ulong? Device, ulong? Inode)? root = null;
        foreach (var file in plan.Files)
        {
            ct.ThrowIfCancellationRequested();
            var revalidation = validator.ValidateImportFile(file.AbsolutePath);
            if (revalidation.IsError)
            {
                recordIssue(new(file.AbsolutePath, revalidation.FirstError.Description, clock.GetUtcNow()));
                continue;
            }
            if (beforeCopy is not null)
                await beforeCopy(file, ct);
            if (!CopiesIntoWorkspace(file, move, archives))
            {
                root ??= MeasureRoot(plan, measuredRoot);
                if (await ReadInPlaceAsync(plan, file, classifier, fileSystem, recordIssue, clock, beforeSourceOpen, ct) is { } source)
                    copied.Add(source);
                continue;
            }
            string targetPath = Path.Combine(workDirectory, file.RelativePath);
            try
            {
                // The original size+mtime fence remains authoritative for later move-mode deletion.
                var info = new FileInfo(file.AbsolutePath);
                if (plan.VerifyFileVersions && !MatchesVersion(info, file))
                    throw new IOException("The source file changed after the folder was checked.");

                var entry = new ImportManifestEntry(
                    ImportManifest.NormalizeRelativePath(Path.GetRelativePath(plan.AllowedRoot, file.AbsolutePath)),
                    ImportManifest.NormalizeRelativePath(file.RelativePath), info.Length, info.LastWriteTimeUtc);
                Directory.CreateDirectory(Path.GetDirectoryName(targetPath)!);
                await CopyOwnedAsync(
                    () => fileSystem.File.Open(file.AbsolutePath, FileMode.Open, FileAccess.Read, FileShare.Read),
                    () => fileSystem.File.Create(targetPath), ct);
                if (plan.VerifyFileVersions &&
                    (!MatchesVersion(new FileInfo(file.AbsolutePath), file) || fileSystem.FileInfo.New(targetPath).Length != file.SizeBytes))
                    throw new IOException("The source file changed while it was being copied.");

                // A buffered target can still fail while disposing. Admit only fully settled copies.
                copied.Add(entry);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                try
                {
                    fileSystem.File.Delete(targetPath);
                    if (fileSystem.File.Exists(targetPath))
                        throw new IOException("The failed copy remains in the import workspace.");
                }
                catch (Exception cleanup)
                {
                    // An unsafe target cannot be handed to the worker. Abort preparation without
                    // replacing the copy/flush failure with its secondary cleanup failure.
                    ex.Data[TargetCleanupFailureKey] = cleanup;
                    ExceptionDispatchInfo.Capture(ex).Throw();
                }
                recordIssue(new(file.AbsolutePath, $"Failed to copy into workspace: {ex.Message}", clock.GetUtcNow()));
            }
        }
        return new StagedEntries(copied, root);
    }

    /// <summary>
    ///     Records the source's full identity and classification; ingestion reads it in place behind
    ///     that fence and never re-reads it to classify. Reading it proves it is readable, so an
    ///     unreadable file is a staging issue like a failed copy. It is opened the way the fence opens
    ///     it, so a FIFO, device or symbolic link swapped in after the check is refused without
    ///     blocking. The open handle must hold the recorded file before and after the read, and the
    ///     path must still name it, so the classification read exactly the recorded file.
    /// </summary>
    private static async Task<ImportManifestEntry?> ReadInPlaceAsync(InspectedPathImport plan, ImportFile file,
        IFileClassifier classifier, IFileSystem fileSystem, Action<ImportCopyIssue> recordIssue, TimeProvider clock,
        Action<string>? beforeSourceOpen, CancellationToken ct)
    {
        try
        {
            var identity = SourceFileIdentity.OfRegularFile(file.AbsolutePath);
            if (plan.VerifyFileVersions && (identity.SizeBytes != file.SizeBytes || identity.LastWriteTimeUtc != file.LastWriteTimeUtc))
                throw new IOException("The source file changed after the folder was checked.");
            beforeSourceOpen?.Invoke(file.AbsolutePath);
            await using var opened = SourceFileIdentity.OpenRegularFile(file.AbsolutePath);
            if (SourceFileIdentity.Of(opened.SafeFileHandle) != identity)
                throw new IOException("The source file changed after it was checked.");
            await using var read = fileSystem.FileStream.Wrap(opened);
            var classification = await classifier.ClassifyAsync(read, Path.GetFileName(file.AbsolutePath), ct);
            if (SourceFileIdentity.Of(opened.SafeFileHandle) != identity || SourceFileIdentity.Of(file.AbsolutePath) != identity)
                throw new IOException("The source file changed while it was being staged.");
            return new ImportManifestEntry(
                ImportManifest.NormalizeRelativePath(Path.GetRelativePath(plan.AllowedRoot, file.AbsolutePath)),
                ImportManifest.NormalizeRelativePath(file.RelativePath), identity.SizeBytes, identity.LastWriteTimeUtc)
            {
                Kind = ImportManifestEntryKind.Source,
                Identity = identity,
                Classification = classification.Type
            };
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            recordIssue(new(file.AbsolutePath, $"Failed to read the source file: {ex.Message}", clock.GetUtcNow()));
            return null;
        }
    }

    private static bool MatchesVersion(FileInfo info, ImportFile file) =>
        info.Exists && info.Length == file.SizeBytes && info.LastWriteTimeUtc == file.LastWriteTimeUtc;

    internal static async Task CopyOwnedAsync(Func<Stream> openSource, Func<Stream> openTarget, CancellationToken ct)
    {
        Stream? source = null;
        Stream? target = null;
        Exception? primary = null;
        Exception? cleanupFailure = null;
        try
        {
            source = openSource();
            target = openTarget();
            await source.CopyToAsync(target, ct);
        }
        catch (Exception error)
        {
            primary = error;
            throw;
        }
        finally
        {
            await DisposeAsync(target);
            await DisposeAsync(source);
            if (primary is null && cleanupFailure is not null)
                ExceptionDispatchInfo.Capture(cleanupFailure).Throw();

            async Task DisposeAsync(Stream? stream)
            {
                if (stream is null)
                    return;
                try
                {
                    await stream.DisposeAsync();
                }
                catch (Exception error)
                {
                    // Retain the copy/open fault or the first cleanup fault, including its OCE token.
                    cleanupFailure ??= error;
                }
            }
        }
    }

    /// <summary>
    ///     Writes the manifest. Only a manifest with reads in place records the source folder's
    ///     identity, the one measured before the first original was recorded, and measures the folder
    ///     again first: a folder that is gone, or remounted or replaced since, throws retryable I/O, so
    ///     the job defers and restages instead of pairing the originals with another folder. One that
    ///     holds only workspace copies is written without measuring the folder, so a folder gone after
    ///     the last copy settled leaves the copies to ingest.
    /// </summary>
    internal static Task WriteManifestAsync(
        InspectedPathImport plan, Guid jobId, bool move, bool serverFolder, StagedEntries staged,
        Func<(ulong? Device, ulong? Inode), (ulong? Device, ulong? Inode)> measuredRoot, CancellationToken ct)
    {
        var root = staged.Entries.Any(entry => entry.Kind == ImportManifestEntryKind.Source) ? staged.Root : null;
        if (root is { } recorded && MeasureRoot(plan, measuredRoot) != recorded)
            throw new IOException("The import source folder changed while it was being staged.");
        var (rootDevice, rootInode) = root ?? (null, null);
        var manifest = new ImportManifest(ImportManifest.CurrentVersion, plan.AllowedRoot,
            ImportManifest.NormalizeRelativePath(Path.GetRelativePath(plan.AllowedRoot, plan.Facts.SourceRoot)), move, staged.Entries)
        {
            ServerFolder = serverFolder,
            SourceRootDevice = rootDevice,
            SourceRootInode = rootInode
        };
        return ImportManifest.WriteAsync(ImportManifest.PathFor(plan.DataDirectory, jobId), manifest, ct);
    }

    /// <summary>
    ///     Measures the import folder. One that is gone reports the folder as unavailable, as the
    ///     delivery fence does, and stays retryable I/O so the job defers.
    /// </summary>
    private static (ulong? Device, ulong? Inode) MeasureRoot(
        InspectedPathImport plan, Func<(ulong? Device, ulong? Inode), (ulong? Device, ulong? Inode)> measuredRoot)
    {
        try
        {
            return measuredRoot(SourceFileIdentity.DirectoryOf(plan.Facts.SourceRoot));
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            throw SourceFileFence.Unavailable(error);
        }
    }

    internal static void DeleteWorkspaceAndManifest(string dataDirectory, Guid jobId, ILogger logger)
    {
        string workDirectory = WorkspaceInputCopies.DirectoryFor(dataDirectory, jobId);
        string manifestPath = ImportManifest.PathFor(dataDirectory, jobId);
        try
        {
            if (Directory.Exists(workDirectory))
                Directory.Delete(workDirectory, true);
            if (File.Exists(manifestPath))
                File.Delete(manifestPath);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Failed to clean up path-import staging at {WorkDirectory}", workDirectory);
        }
    }
}
