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
///     The entries staging admitted, and the import folder's identity measured before staging began
///     (null when the import reads nothing in place).
/// </summary>
internal sealed record StagedEntries(List<ImportManifestEntry> Entries, SourceRootIdentity? Root);
internal sealed record UnchangedImportSource(SourceFileIdentity Identity, ImportSourceMatch Match);

internal sealed record InspectedPathImport(
    string DataDirectory, string RequestedPath, string AllowedRoot, ImmutableArray<ImportFile> Files, PathImportFacts Facts,
    bool VerifyFileVersions = false) : IPathImportPlan;

/// <summary>
///     Shared source inspection and copying; it never saves jobs or deletes source originals.
///     Admin acceptance inspects; the worker's <see cref="PathImportStaging" /> inspects again and copies.
///     Move mode copies every file. Copy mode copies only archives, decided by filename, and
///     ingestion reads every other file in place from the source. Each copy is written under a
///     fresh name in the job's partial-copy directory beside the workspace
///     (<see cref="PathImportCopyJournal.PartialCopiesFor" />), renamed into place and recorded in the
///     <see cref="PathImportCopyJournal" />, so a redelivered attempt keeps it while it and its source are unchanged.
/// </summary>
internal static class PathImportFiles
{
    internal const string TargetCleanupFailureKey = "Romd.PathImport.TargetCleanupFailure";

    internal static bool CopiesIntoWorkspace(ImportFile file, bool move, IArchiveExtractorResolver archives) =>
        move || archives.IsArchive(Path.GetFileName(file.AbsolutePath));

    internal static ErrorOr<InspectedPathImport> Inspect(
        string dataDirectory, string sourcePath, bool move, IArchiveExtractorResolver archives, IPathValidator validator,
        IFileSystem fileSystem, CancellationToken ct, bool deferOfflineSource = false, long workspaceBytes = 0,
        bool deferArchiveCopyCapacity = false)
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
        long reservedBytes = !move && deferArchiveCopyCapacity ? 0
            : files.Where(file => CopiesIntoWorkspace(file, move, archives)).Sum(file => file.SizeBytes);
        var preflight = CheckCapacity(dataDirectory, fileSystem, files.Count, reservedBytes, workspaceBytes);
        if (preflight.IsError)
            return preflight.Errors;
        return new InspectedPathImport(Path.GetFullPath(dataDirectory), sourcePath, rootValidation.Value, files.ToImmutableArray(),
            new PathImportFacts(sourceRoot, $"{Path.GetFileName(sourceRoot)}/", files.Count,
                skipped.Select(issue => new ImportPreparationIssue(issue.Path, issue.Reason)).ToImmutableArray()));
    }

    internal static ErrorOr<InspectedPathImport> InspectSelection(
        string dataDirectory, string sourcePath, ServerImportSelection selection, IPathValidator validator, IFileSystem fileSystem,
        long workspaceBytes = 0)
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

        var capacity = CheckCapacity(dataDirectory, fileSystem, files.Count, files.Sum(file => file.SizeBytes), workspaceBytes);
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

    /// <summary>
    ///     Sizes the workspace for the bytes to copy. <paramref name="workspaceBytes" /> already in the
    ///     workspace count as free: staging either keeps them as copies the plan needs or removes them.
    /// </summary>
    internal static ErrorOr<Success> CheckCapacity(string dataDirectory, IFileSystem fileSystem, int count, long bytes, long workspaceBytes)
    {
        string jobs = Path.Combine(dataDirectory, "temp", "jobs");
        Directory.CreateDirectory(jobs);
        long available = fileSystem.DriveInfo.New(jobs).AvailableFreeSpace;
        return ImportPreflight.Validate(count, bytes, available > long.MaxValue - workspaceBytes ? long.MaxValue : available + workspaceBytes);
    }

    /// <summary>The bytes of the regular files a workspace holds, never following a link.</summary>
    internal static long WorkspaceBytes(string workspace) =>
        new DirectoryInfo(workspace).EnumerateFiles("*",
                new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint })
            .Sum(file => file.Length);

    /// <summary>
    ///     Prepares the workspace for this attempt's copies. A completed copy is kept only when the
    ///     journal records it for the same source, the copy and its source both still have their
    ///     recorded identities in every field, and, for a saved selection, the source still has the
    ///     selected size and mtime. Every other file, directory and link the plan does not keep is
    ///     removed, never followed, so unrecorded copies and an earlier attempt's extraction output
    ///     are gone before any copy starts. A matching source-index candidate also releases its prior
    ///     copy here. Staging rechecks the candidate's identity before reusing it.
    /// </summary>
    internal static async Task<PathImportCopyJournal> ResumeCopiesAsync(
        InspectedPathImport plan, Guid jobId, bool move, IArchiveExtractorResolver archives, CancellationToken ct,
        IReadOnlyDictionary<string, UnchangedImportSource>? reuseCandidates)
    {
        string workDirectory = WorkspaceInputCopies.DirectoryFor(plan.DataDirectory, jobId);
        var planned = plan.Files.Where(file => CopiesIntoWorkspace(file, move, archives))
            .ToDictionary(file => ImportManifest.NormalizeRelativePath(file.RelativePath), StringComparer.Ordinal);
        var directories = planned.Keys.SelectMany(AncestorsOf).ToHashSet(StringComparer.Ordinal);
        var records = await PathImportCopyJournal.ReadAsync(workDirectory, ct);
        var kept = new List<PathImportCopyJournal.CompletedCopy>();
        Prune(new DirectoryInfo(workDirectory), "");
        return await PathImportCopyJournal.StartAsync(workDirectory, kept, ct);

        void Prune(DirectoryInfo directory, string prefix)
        {
            foreach (var entry in directory.GetFileSystemInfos())
            {
                string relative = prefix + entry.Name;
                if ((entry.Attributes & FileAttributes.ReparsePoint) != 0 || entry is DirectoryInfo && !directories.Contains(relative))
                    DeleteEntry(entry);
                else if (entry is DirectoryInfo child)
                    Prune(child, relative + "/");
                else if (records.TryGetValue(relative, out var copy) && planned.TryGetValue(relative, out var file) &&
                    (reuseCandidates?.GetValueOrDefault(file.AbsolutePath) is not { Match: { CdProof: null, CdRecovery: null } } candidate ||
                        candidate.Identity != copy.Identity) &&
                    StillCopied(plan, file, copy, (FileInfo)entry))
                    kept.Add(copy);
                else
                    entry.Delete();
            }
        }

        static IEnumerable<string> AncestorsOf(string path)
        {
            for (int end = path.IndexOf('/'); end >= 0; end = path.IndexOf('/', end + 1))
                yield return path[..end];
        }
    }

    // A link is removed itself; its target is never touched.
    private static void DeleteEntry(FileSystemInfo entry)
    {
        if (entry is DirectoryInfo directory && (entry.Attributes & FileAttributes.ReparsePoint) == 0)
            directory.Delete(recursive: true);
        else if (entry is DirectoryInfo && OperatingSystem.IsWindows())
            Directory.Delete(entry.FullName);
        else
            File.Delete(entry.FullName);
    }

    private static bool StillCopied(InspectedPathImport plan, ImportFile file, PathImportCopyJournal.CompletedCopy copy, FileInfo target)
    {
        if (copy.SourceRelativePath != ImportManifest.NormalizeRelativePath(Path.GetRelativePath(plan.AllowedRoot, file.AbsolutePath)) ||
            plan.VerifyFileVersions && !MatchesVersion(copy.Identity, file))
            return false;
        // A record without the copy's identity cannot tell an older copy under the same name from its own.
        return copy.Destination is { } destination && FileUnchanged(destination, target.FullName) &&
            FileUnchanged(copy.Identity, file.AbsolutePath);
    }

    /// <summary>Whether a file still has the recorded identity in every field; a file that cannot be measured has not.</summary>
    private static bool FileUnchanged(SourceFileIdentity recorded, string path)
    {
        try
        {
            return PathImportCopyJournal.StillMatches(recorded, SourceFileIdentity.OfRegularFile(path));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            return false;
        }
    }

    /// <summary>
    ///     Copies or records each file. Staging that reads any file in place measures the source
    ///     folder before it copies or records anything, so it can detect a replacement even before
    ///     the first original is opened. Deferred archives also need the root identity for replay. A copy
    ///     the journal kept is reused without reading its source again once, after progress for that
    ///     file, the source's full identity is checked again; one whose source changed is copied anew.
    /// </summary>
    internal static async Task<ErrorOr<StagedEntries>> PopulateAsync(
        InspectedPathImport plan, Guid jobId, bool move, IArchiveExtractorResolver archives, IFileClassifier classifier,
        IPathValidator validator, IFileSystem fileSystem, TimeProvider clock, PathImportCopyJournal copies,
        Action<ImportCopyIssue> recordIssue, Func<SourceRootIdentity, SourceRootIdentity> measuredRoot, bool recordSourceIdentity, CancellationToken ct,
        Func<ImportFile, CancellationToken, Task>? beforeCopy = null, Action<string>? beforeSourceOpen = null,
        Action<string>? beforeCopyRecorded = null,
        IReadOnlyDictionary<string, UnchangedImportSource>? skipped = null, bool deferLooseMatches = false,
        bool checkArchiveCopyCapacity = false, bool deferArchiveMatches = false)
    {
        string workDirectory = WorkspaceInputCopies.DirectoryFor(plan.DataDirectory, jobId);
        Directory.CreateDirectory(workDirectory);
        string partials = Directory.CreateDirectory(PathImportCopyJournal.PartialCopiesFor(workDirectory)).FullName;
        var copied = new List<ImportManifestEntry>(plan.Files.Length);
        // Retained copies occupy space even when they come later in the source order.
        long stagedArchiveBytes = copies.CompletedBytes;
        bool needsSourceRoot = deferArchiveMatches || plan.Files.Any(file => !CopiesIntoWorkspace(file, move, archives));
        SourceRootIdentity? root = needsSourceRoot ? MeasureRoot(plan, measuredRoot) : null;
        foreach (var file in plan.Files)
        {
            ct.ThrowIfCancellationRequested();
            string workspacePath = ImportManifest.NormalizeRelativePath(file.RelativePath);
            string targetPath = Path.Combine(workDirectory, file.RelativePath);
            var kept = copies.Find(workspacePath);
            var revalidation = validator.ValidateImportFile(file.AbsolutePath);
            if (revalidation.IsError)
            {
                DiscardKeptCopy(targetPath, kept);
                recordIssue(new(file.AbsolutePath, revalidation.FirstError.Description, clock.GetUtcNow()));
                continue;
            }
            if (beforeCopy is not null)
                await beforeCopy(file, ct);
            var unchanged = skipped?.GetValueOrDefault(file.AbsolutePath);
            bool deferredArchive = deferArchiveMatches &&
                unchanged?.Match.Members is [{ MemberPath.Length: > 0 }, ..];
            if ((!deferLooseMatches || deferredArchive) && unchanged is { Match: { CdProof: null, CdRecovery: null } } &&
                ReadCacheIdentity(file.AbsolutePath, clock) == unchanged.Identity)
            {
                DiscardKeptCopy(targetPath, kept);
                copied.Add(new ImportManifestEntry(
                    ImportManifest.NormalizeRelativePath(Path.GetRelativePath(plan.AllowedRoot, file.AbsolutePath)),
                    workspacePath, unchanged.Identity.SizeBytes, unchanged.Identity.LastWriteTimeUtc)
                {
                    Kind = ImportManifestEntryKind.Unchanged,
                    Identity = unchanged.Identity,
                    StableSourceIdentity = true,
                    DeferredArchive = deferredArchive,
                    UnchangedMembers = unchanged.Match.Members,
                    UnchangedArchiveJobId = unchanged.Match.Members is [{ MemberPath.Length: > 0 }, ..]
                        ? unchanged.Match.JobId : null
                });
                continue;
            }
            if (!CopiesIntoWorkspace(file, move, archives))
            {
                if (await ReadInPlaceAsync(plan, file, classifier, fileSystem, recordIssue, clock, beforeSourceOpen,
                        recordSourceIdentity, ct) is { } source)
                {
                    if (source.Classification == FileType.Rom && source.StableSourceIdentity &&
                        unchanged is not null && source.Identity == unchanged.Identity)
                    {
                        if (unchanged.Match is { CdProof: not null } or { CdRecovery: not null })
                            source = source with
                            {
                                DeferredCdSource = unchanged.Match.CdProof is { } cdProof ? new(cdProof, unchanged.Match.Members) : null,
                                DeferredCdRecovery = unchanged.Match.CdRecovery
                            };
                        else if (deferLooseMatches && unchanged.Match.Members is [{ MemberPath.Length: 0, RomId: > 0 } member])
                            source = source with { DeferredRomId = member.RomId, DeferredPriorJobId = unchanged.Match.JobId };
                    }
                    copied.Add(source);
                }
                continue;
            }
            string sourcePath = ImportManifest.NormalizeRelativePath(Path.GetRelativePath(plan.AllowedRoot, file.AbsolutePath));
            if (kept is not null)
            {
                // Time has passed since pruning checked the source. A copy of an older version is
                // discarded and the file is copied, or refused, like one that was never copied.
                if (FileUnchanged(kept.Identity, file.AbsolutePath))
                {
                    copied.Add(WorkspaceEntry(sourcePath, workspacePath, kept.Identity,
                        recordSourceIdentity && kept.StableSourceIdentity && ReadCacheIdentity(file.AbsolutePath, clock) == kept.Identity));
                    continue;
                }
                DiscardKeptCopy(targetPath, kept);
            }
            // A fresh name outside the workspace never meets a planned file or folder.
            string partialPath = Path.Combine(partials, Guid.NewGuid().ToString("N"));
            try
            {
                // The original size+mtime fence remains authoritative for later move-mode deletion.
                var observedAt = recordSourceIdentity ? clock.GetUtcNow() : default;
                await using var opened = SourceFileIdentity.OpenRegularFile(file.AbsolutePath);
                var identity = SourceFileIdentity.Of(opened.SafeFileHandle);
                bool stableSourceIdentity = recordSourceIdentity &&
                    SourceFileIdentity.SupportsImportIndex(opened.SafeFileHandle, identity, observedAt);
                if (plan.VerifyFileVersions && !MatchesVersion(identity, file))
                    throw new IOException("The source file changed after the folder was checked.");

                if (checkArchiveCopyCapacity)
                {
                    // A cached fingerprint can become stale during staging. Charge the actual size
                    // of the open source before creating a payload file. Existing copies count
                    // toward proportional headroom and their bytes are already on disk.
                    var fits = CheckCapacity(plan.DataDirectory, fileSystem, plan.Files.Length,
                        checked(stagedArchiveBytes + identity.SizeBytes), stagedArchiveBytes);
                    if (fits.IsError)
                        return fits.Errors;
                }

                Directory.CreateDirectory(Path.GetDirectoryName(targetPath)!);
                FileSystemStream? partial = null;
                await CopyOwnedAsync(() => fileSystem.FileStream.Wrap(opened), () => partial = fileSystem.File.Create(partialPath), ct, () =>
                {
                    // The copy holds exactly the version the handle measured at open, and it is on
                    // disk before its rename lets a record vouch for it.
                    if (partial!.Length != identity.SizeBytes || SourceFileIdentity.Of(opened.SafeFileHandle) != identity)
                        throw new IOException("The source file changed while it was being copied.");
                    partial.Flush(flushToDisk: true);
                });

                // A buffered target can still fail while disposing. Admit only fully settled copies.
                // Both directories are under temp/jobs, so the move is an atomic rename.
                File.Move(partialPath, targetPath);
                var destination = SourceFileIdentity.OfRegularFile(targetPath);
                beforeCopyRecorded?.Invoke(workspacePath);
                await copies.RecordAsync(new(workspacePath, sourcePath, identity, destination, stableSourceIdentity), ct);
                copied.Add(WorkspaceEntry(sourcePath, workspacePath, identity, stableSourceIdentity));
                stagedArchiveBytes += identity.SizeBytes;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException)
            {
                try
                {
                    foreach (string path in new[] { partialPath, targetPath }.Where(fileSystem.File.Exists))
                    {
                        fileSystem.File.Delete(path);
                        if (fileSystem.File.Exists(path))
                            throw new IOException("The failed copy remains in the import workspace.");
                    }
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
        // An attempt can retain every copy without reaching the check for a new payload.
        if (checkArchiveCopyCapacity && CheckCapacity(plan.DataDirectory, fileSystem, plan.Files.Length,
                stagedArchiveBytes, stagedArchiveBytes) is { IsError: true } capacity)
            return capacity.Errors;

        return new StagedEntries(copied, root);

        void DiscardKeptCopy(string targetPath, PathImportCopyJournal.CompletedCopy? kept)
        {
            if (kept is null)
                return;
            File.Delete(targetPath);
            stagedArchiveBytes -= kept.Identity.SizeBytes;
        }
    }

    private static ImportManifestEntry WorkspaceEntry(string sourcePath, string workspacePath, SourceFileIdentity identity,
        bool stableSourceIdentity) => new(sourcePath, workspacePath, identity.SizeBytes, identity.LastWriteTimeUtc)
        {
            Identity = stableSourceIdentity ? identity : null,
            StableSourceIdentity = stableSourceIdentity
        };

    internal static SourceFileIdentity? ReadCacheIdentity(string path, TimeProvider clock)
    {
        try
        {
            var observedAt = clock.GetUtcNow();
            using var opened = SourceFileIdentity.OpenRegularFile(path);
            var identity = SourceFileIdentity.Of(opened.SafeFileHandle);
            return SourceFileIdentity.SupportsImportIndex(opened.SafeFileHandle, identity, observedAt) &&
                identity == SourceFileIdentity.OfRegularFile(path) ? identity : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            return null;
        }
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
        Action<string>? beforeSourceOpen, bool recordSourceIdentity, CancellationToken ct)
    {
        try
        {
            var observedAt = recordSourceIdentity ? clock.GetUtcNow() : default;
            var identity = SourceFileIdentity.OfRegularFile(file.AbsolutePath);
            beforeSourceOpen?.Invoke(file.AbsolutePath);
            await using var opened = SourceFileIdentity.OpenRegularFile(file.AbsolutePath);
            if (SourceFileIdentity.Of(opened.SafeFileHandle) != identity)
                return Failed("The source file changed after it was checked.");
            bool stableSourceIdentity = recordSourceIdentity &&
                SourceFileIdentity.SupportsImportIndex(opened.SafeFileHandle, identity, observedAt);
            await using var read = fileSystem.FileStream.Wrap(opened);
            var classification = await classifier.ClassifyAsync(read, Path.GetFileName(file.AbsolutePath), ct);
            if (SourceFileIdentity.Of(opened.SafeFileHandle) != identity || SourceFileIdentity.Of(file.AbsolutePath) != identity)
                return Failed("The source file changed while it was being staged.");
            return new ImportManifestEntry(
                ImportManifest.NormalizeRelativePath(Path.GetRelativePath(plan.AllowedRoot, file.AbsolutePath)),
                ImportManifest.NormalizeRelativePath(file.RelativePath), identity.SizeBytes, identity.LastWriteTimeUtc)
            {
                Kind = ImportManifestEntryKind.Source,
                Identity = identity,
                StableSourceIdentity = stableSourceIdentity,
                Classification = classification.Type
            };
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            return Failed(ex.Message);
        }

        ImportManifestEntry? Failed(string reason)
        {
            recordIssue(new(file.AbsolutePath, $"Failed to read the source file: {reason}", clock.GetUtcNow()));
            return null;
        }
    }

    private static bool MatchesVersion(SourceFileIdentity identity, ImportFile file) =>
        identity.SizeBytes == file.SizeBytes && identity.LastWriteTimeUtc == file.LastWriteTimeUtc;

    /// <summary>Copies one stream to another; <paramref name="beforeClose" /> runs after the copy, before either is disposed.</summary>
    internal static async Task CopyOwnedAsync(
        Func<Stream> openSource, Func<Stream> openTarget, CancellationToken ct, Action? beforeClose = null)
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
            beforeClose?.Invoke();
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
    ///     Writes the manifest after staging revalidates the source. Only manifests with reads in
    ///     place record the source folder's identity.
    /// </summary>
    internal static async Task<ImportManifest> WriteManifestAsync(
        InspectedPathImport plan, Guid jobId, bool move, bool serverFolder, List<ImportManifestEntry> entries,
        SourceRootIdentity? sourceRoot, CancellationToken ct, IReadOnlyList<JobError>? stagingIssues = null)
    {
        var manifest = new ImportManifest(ImportManifest.CurrentVersion, plan.AllowedRoot,
            ImportManifest.NormalizeRelativePath(Path.GetRelativePath(plan.AllowedRoot, plan.Facts.SourceRoot)), move, entries)
        {
            ServerFolder = serverFolder,
            StagedRoot = sourceRoot,
            StagingIssues = stagingIssues
        };
        string path = ImportManifest.PathFor(plan.DataDirectory, jobId);
        if (stagingIssues is null)
            await ImportManifest.WriteAsync(path, manifest, ct);
        else
            await ImportManifest.WriteCheckpointAsync(path, manifest, ct);
        return manifest;
    }

    /// <summary>
    ///     Measures the import folder. One that is gone reports the folder as unavailable, as the
    ///     delivery fence does, and stays retryable I/O so the job defers.
    /// </summary>
    internal static SourceRootIdentity MeasureRoot(InspectedPathImport plan, Func<SourceRootIdentity, SourceRootIdentity> measuredRoot)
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
