using System.Collections.Immutable;
using System.IO.Abstractions;
using System.Text;
using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Extraction;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Application.Common.Configuration;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Jobs.Executors;

namespace Romd.Infrastructure.Import;

/// <summary>
///     Worker-side staging of a path-import source, run in the job's Copying phase. Move mode
///     copies every file into the job workspace; copy mode copies only archives and records the
///     identity and classification of every other file, which ingestion reads in place. Every attempt
///     re-inspects the source under the worker's own allowlist and drops any manifest an earlier
///     attempt wrote. It keeps an earlier attempt's copy only while the copy journal records it and
///     the full identities of the copy and its source are unchanged, copies everything else again and removes whatever
///     else the workspace holds, so a redelivered copy never mixes bytes from different source
///     versions. Sources are only read; move-mode deletion stays with completion cleanup.
/// </summary>
public sealed class PathImportStaging(
    IRomdOptions options, IPathValidator validator, IFileSystem fileSystem,
    TimeProvider clock, ILogger<PathImportStaging> logger, IServerImportStore serverImports, IArchiveExtractorResolver archives,
    IFileClassifier classifier, IImportSourceIndex? sourceIndex = null)
{
    /// <summary>Issues to record on the job, in source order: skipped entries, then failed copies.</summary>
    public sealed record StagedSource(bool HasFiles, ImmutableArray<JobError> Issues, ImportManifest? Manifest = null,
        bool NeedsUncachedRetry = false, IReadOnlySet<string>? UncachedArchivePaths = null);

    /// <summary>
    ///     Runs with the path of a source read in place after staging checks it and before staging
    ///     opens it to classify, so tests can replace the file in that window.
    /// </summary>
    internal Action<string>? BeforeSourceOpen { get; init; }

    /// <summary>
    ///     Applied to the import folder's device and inode each time staging measures them, so tests
    ///     can stand in for a remount.
    /// </summary>
    internal Func<SourceRootIdentity, SourceRootIdentity> MeasuredRoot { get; init; } = static root => root;

    /// <summary>
    ///     Runs with a copy's workspace-relative path once it is renamed into place and before the
    ///     journal records it, so tests can stop the worker in that window.
    /// </summary>
    internal Action<string>? BeforeCopyRecorded { get; init; }

    public async Task<ErrorOr<StagedSource>> StageAsync(
        UploadJob job, string workspace, Func<string, CancellationToken, Task> onFile, CancellationToken ct,
        bool useSourceIndex = false, bool deferLooseMatches = false, bool deferArchiveMatches = false,
        IReadOnlySet<string>? uncachedArchivePaths = null)
    {
        if (job.ImportSourcePath is not { } sourcePath)
            throw new InvalidOperationException("Only path imports have a source to copy.");
        string dataDirectory = options.DataDirectory;
        if (Path.GetFullPath(workspace) != Path.GetFullPath(WorkspaceInputCopies.DirectoryFor(dataDirectory, job.Id)))
            throw new ArgumentException("The workspace does not belong to this job.", nameof(workspace));

        DiscardPublished(dataDirectory, job.Id, workspace);
        PathImportCopyJournal.DeletePartialCopies(workspace);
        var selection = await serverImports.ReadSelectionAsync(job.Id, ct);
        bool deferOfflineSource = selection is null && !job.ImportMove;
        bool mayReuseArchives = useSourceIndex && sourceIndex is not null && selection is null &&
            !job.ImportMove && !job.TrackedOnly && !job.ImportRescan;
        bool reuseCachedArchives = !deferLooseMatches || deferArchiveMatches;
        // An earlier attempt's files are kept as copies or removed, so preflight counts their space as free.
        long workspaceBytes = PathImportFiles.WorkspaceBytes(workspace);
        var inspected = selection is null
            ? PathImportFiles.Inspect(dataDirectory, sourcePath, job.ImportMove, archives, validator, fileSystem, ct, deferOfflineSource,
                workspaceBytes, deferArchiveCopyCapacity: mayReuseArchives && reuseCachedArchives)
            : PathImportFiles.InspectSelection(dataDirectory, sourcePath, selection, validator, fileSystem, workspaceBytes);
        if (inspected.IsError)
        {
            // An accepted copy-mode path import may be redelivered while its source is still offline.
            if (deferOfflineSource && inspected.FirstError.Code == ImportErrors.PathNotFoundCode)
                throw SourceFileFence.Unavailable(new DirectoryNotFoundException(inspected.FirstError.Description));
            Reset(dataDirectory, job.Id, workspace);
            return inspected.Errors;
        }
        var plan = inspected.Value;
        var issues = ImmutableArray.CreateBuilder<JobError>();
        foreach (var skipped in plan.Facts.Skipped)
            issues.Add(new JobError(skipped.Path, skipped.Message, clock.GetUtcNow()));
        ImportManifest? manifest;
        try
        {
            var cached = mayReuseArchives
                ? await FindUnchangedAsync(job, plan, !reuseCachedArchives, uncachedArchivePaths, ct) : null;
            using var copies = await PathImportFiles.ResumeCopiesAsync(plan, job.Id, job.ImportMove, archives, ct,
                reuseCandidates: reuseCachedArchives ? cached : null);
            var populated = await PathImportFiles.PopulateAsync(plan, job.Id, job.ImportMove, archives, classifier, validator, fileSystem, clock,
                copies, issue => issues.Add(new JobError(issue.Path, issue.Message, issue.OccurredAt)), MeasuredRoot,
                recordSourceIdentity: selection is null && !job.ImportMove, ct,
                (file, token) => onFile(file.RelativePath, token), BeforeSourceOpen, BeforeCopyRecorded, cached, deferLooseMatches,
                checkArchiveCopyCapacity: mayReuseArchives, deferArchiveMatches: deferArchiveMatches);
            if (populated.IsError)
            {
                copies.Dispose();
                Reset(dataDirectory, job.Id, workspace);
                return populated.Errors;
            }

            var staged = populated.Value;
            bool incomplete = staged.Entries.Count < plan.Files.Length;
            var sourceRoot = staged.Entries.Any(entry => entry.Kind == ImportManifestEntryKind.Source || entry.DeferredArchive)
                ? staged.Root : null;
            // Reads in place and deferred archives still need their source. Workspace copies can
            // proceed on their own, so an import of copied archives defers only when no copy worked.
            if ((incomplete || sourceRoot is not null) && staged.Root is { Device: not null } recorded &&
                PathImportFiles.MeasureRoot(plan, MeasuredRoot) != recorded)
                throw new IOException("The import source folder changed while it was being staged.");
            if (deferOfflineSource && incomplete && (staged.Root is null ? staged.Entries.Count == 0 : staged.Root.Inode is null) &&
                SourceFileFence.IsMissingOrEmpty(plan.Facts.SourceRoot))
                throw SourceFileFence.Unavailable();

            if (staged.Entries.Count == 0)
            {
                copies.Dispose();
                Reset(dataDirectory, job.Id, workspace);
                return new StagedSource(false, issues.ToImmutable());
            }
            bool hasSkips = staged.Entries.Any(entry => entry.Kind == ImportManifestEntryKind.Unchanged);
            if (hasSkips && PlaceSkippedArchives(workspace, staged.Entries) is { Count: > 0 } ambiguous)
                return new StagedSource(true, issues.ToImmutable(), NeedsUncachedRetry: true,
                    UncachedArchivePaths: ambiguous.Select(path => Path.GetFullPath(Path.Combine(plan.AllowedRoot, path)))
                        .ToHashSet(StringComparer.Ordinal));
            manifest = await PathImportFiles.WriteManifestAsync(plan, job.Id, job.ImportMove, selection is not null, staged.Entries,
                sourceRoot, ct, hasSkips ? issues.ToImmutable() : null);
        }
        catch (Exception primary)
        {
            // A manifest must never outlive a failed attempt. Recorded copies stay for the next
            // attempt, which removes anything else first, so a cleanup fault here cannot replace the cause.
            try
            {
                DiscardPublished(dataDirectory, job.Id, workspace);
            }
            catch (Exception cleanup)
            {
                logger.LogWarning(cleanup, "Path import {JobId} could not discard its manifest after {Fault}",
                    job.Id, primary.GetType().Name);
            }
            throw;
        }
        logger.LogInformation("Path import {JobId} staged its source with {IssueCount} issue(s)",
            job.Id, issues.Count);
        return new StagedSource(true, issues.ToImmutable(), manifest);
    }

    internal async Task StageDeferredArchiveAsync(ImportManifest manifest, ImportManifestEntry entry,
        string workspace, CancellationToken ct)
    {
        string source = manifest.SourcePathOf(entry);
        string target = ArchiveExtractionJournal.Resolve(workspace,
            entry.WorkspaceRelativePath.Replace('/', Path.DirectorySeparatorChar));
        var expected = entry.Identity ?? throw new JobPermanentFailureException("A deferred archive has no source identity.");
        var fence = new SourceFileFence(manifest.SourceDirectory(), expected) { StagedRoot = manifest.StagedRoot };
        var allowed = validator.ValidateImportFile(source);
        if (allowed.IsError)
        {
            if (allowed.FirstError.Code == ImportErrors.PathNotFoundCode && fence.RootUnavailable())
                throw SourceFileFence.Unavailable();
            throw new JobPermanentFailureException(allowed.FirstError.Description);
        }
        FileStream opened;
        try
        {
            opened = SourceFileIdentity.OpenRegularFile(source);
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            if (fence.RootUnavailable())
                throw SourceFileFence.Unavailable(error);
            throw new JobPermanentFailureException("The source archive was removed after its members were planned.");
        }
        await using var original = opened;
        var identity = SourceFileIdentity.Of(original.SafeFileHandle);
        if (identity != expected)
            throw new JobPermanentFailureException("The source archive changed after its members were planned.");
        var capacity = PathImportFiles.CheckCapacity(options.DataDirectory, fileSystem, 1, identity.SizeBytes, 0);
        if (capacity.IsError)
            throw new JobPermanentFailureException(capacity.FirstError.Description);

        string partials = Directory.CreateDirectory(PathImportCopyJournal.PartialCopiesFor(workspace)).FullName;
        string partial = Path.Combine(partials, "deferred-archive.partial");
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            FileSystemStream? output = null;
            await PathImportFiles.CopyOwnedAsync(() => fileSystem.FileStream.Wrap(original),
                () => output = fileSystem.File.Create(partial), ct, () =>
                {
                    if (output!.Length != identity.SizeBytes || SourceFileIdentity.Of(original.SafeFileHandle) != identity)
                        throw new IOException("The source archive changed while it was being copied.");
                    output.Flush(flushToDisk: true);
                });
            File.SetLastWriteTimeUtc(partial, identity.LastWriteTimeUtc);
            File.Move(partial, target);
        }
        catch
        {
            try
            {
                File.Delete(partial);
            }
            catch (Exception cleanup) when (cleanup is IOException or UnauthorizedAccessException)
            {
                logger.LogWarning(cleanup, "Could not remove the partial copy of deferred archive {Archive}", entry.WorkspaceRelativePath);
            }
            throw;
        }
    }

    private async Task<IReadOnlyDictionary<string, UnchangedImportSource>?> FindUnchangedAsync(
        UploadJob job, InspectedPathImport plan, bool looseOnly, IReadOnlySet<string>? uncachedArchivePaths,
        CancellationToken ct)
    {
        if (sourceIndex is null)
            return null;
        try
        {
            var probes = new List<ImportSourceProbe>();
            var identities = new Dictionary<string, SourceFileIdentity>(StringComparer.Ordinal);
            foreach (var file in plan.Files)
            {
                ct.ThrowIfCancellationRequested();
                if (uncachedArchivePaths?.Contains(file.AbsolutePath) == true || IsCue(file.AbsolutePath) ||
                    looseOnly && PathImportFiles.CopiesIntoWorkspace(file, move: false, archives) ||
                    PathImportFiles.ReadCacheIdentity(file.AbsolutePath, clock) is not { } identity ||
                    ImportSourceFingerprint.From(identity.SizeBytes, identity.LastWriteTimeUtc, identity.Device,
                        identity.Inode, identity.ChangeTimeNanoseconds, inodesAreStable: true) is not { } fingerprint)
                    continue;
                identities.Add(file.AbsolutePath, identity);
                probes.Add(new(file.AbsolutePath, fingerprint) { RequiresTracking = !job.ArchiveOnly });
            }
            var matches = await sourceIndex.FindUnchangedAsync(probes, ct);
            var cached = new Dictionary<string, UnchangedImportSource>(StringComparer.Ordinal);
            foreach (var file in plan.Files)
            {
                if (!identities.TryGetValue(file.AbsolutePath, out var identity) || !matches.TryGetValue(file.AbsolutePath, out var match))
                    continue;
                if (!job.ArchiveOnly)
                {
                    if (match.CdRecovery is { TrackingApplied: false })
                        match = match with { CdRecovery = null };
                    if (!match.TrackingApplied)
                    {
                        if (match.CdRecovery is null)
                            continue;
                        match = match with { CdProof = null };
                    }
                }
                bool archive = PathImportFiles.CopiesIntoWorkspace(file, move: false, archives);
                if (match.CdProof is not null || match.CdRecovery is not null ? !archive : CanSkipMembers(match.Members, archive))
                    cached.Add(file.AbsolutePath, new(identity, match));
            }
            return cached;
        }
        catch (Exception error) when (error is not (OperationCanceledException or JobExecutionOwnershipLostException))
        {
            logger.LogWarning(error, "Job {JobId} could not look up unchanged import sources", job.Id);
            return null;
        }
    }

    private static bool CanSkipMembers(IReadOnlyList<ImportSourceMember> members, bool archive) =>
        archive
            ? members.Count > 0 && members.All(member => member.RomId > 0 && CanUseMemberPath(member.MemberPath))
            : members is [{ MemberPath.Length: 0, RomId: > 0 }];

    private static bool CanUseMemberPath(string path) =>
        path.Length > 0 && !IsCue(path) && !Path.IsPathRooted(path) && !path.Contains('\0') &&
        path.Split('/').All(component => component is not ("" or "." or ".."));

    private static bool IsCue(string path) => Path.GetExtension(path).Equals(".cue", StringComparison.OrdinalIgnoreCase);

    private static IReadOnlyList<string> PlaceSkippedArchives(string workspace, List<ImportManifestEntry> entries)
    {
        if (entries.Sum(entry => (long)(entry.UnchangedMembers?.Count ?? 0)) > ImportPreflight.MaxFileCount)
            return entries.Where(entry => entry.UnchangedMembers is [{ MemberPath.Length: > 0 }, ..])
                .Select(entry => entry.SourceRelativePath).ToArray();
        if (!entries.Any(entry => entry.UnchangedMembers is [{ MemberPath.Length: > 0 }, ..]))
            return [];

        var reserved = ArchiveExtractionStep.ReserveSourcePaths(entries.Select(entry => entry.WorkspaceRelativePath));
        var reservedAliases = reserved.Select(PathAlias).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var archiveInputs = entries.Select((entry, index) => (Entry: entry, Index: index))
            .Where(input => input.Entry.Kind == ImportManifestEntryKind.Workspace ||
                input.Entry.UnchangedMembers is [{ MemberPath.Length: > 0 }, ..]).ToArray();
        var archiveAliases = archiveInputs.ToLookup(input => PathAlias(input.Entry.WorkspaceRelativePath), input => input.Index,
            StringComparer.OrdinalIgnoreCase);
        var targets = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        var ambiguous = new HashSet<int>();

        // Probe all top-level archives as if none had extracted yet. A fixed source path can
        // force the same suffix for both modes. A probe through an archive file can change when
        // extraction unlinks it, and competing targets are order-dependent, so retry uncached.
        foreach (var (entry, index) in archiveInputs)
        {
            string target = ArchiveExtractionStep.ChooseExtractionDirectory(Path.Combine(workspace, entry.WorkspaceRelativePath),
                workspace, reserved, candidate =>
                {
                    string alias = PathAlias(candidate);
                    if (archiveAliases.Contains(alias))
                    {
                        ambiguous.Add(index);
                        ambiguous.UnionWith(archiveAliases[alias]);
                    }
                    if (reservedAliases.Contains(alias) && !reserved.Contains(candidate))
                        ambiguous.Add(index);
                });
            string relative = ImportManifest.NormalizeRelativePath(Path.GetRelativePath(workspace, target));
            string targetAlias = PathAlias(relative);
            if (targets.TryGetValue(targetAlias, out int other))
            {
                ambiguous.Add(index);
                ambiguous.Add(other);
            }
            else
                targets.Add(targetAlias, index);
            if (entry.UnchangedMembers is { } members)
            {
                if (members.Any(member => relative.Length + 1 + member.MemberPath.Length > JobItem.MaxFileNameLength))
                    ambiguous.Add(index);
                entries[index] = entry with { ArchiveRoot = relative };
            }
        }
        return ambiguous.Select(index => entries[index])
            .Where(entry => entry.Kind == ImportManifestEntryKind.Unchanged)
            .Select(entry => entry.SourceRelativePath).ToArray();
    }

    private static string PathAlias(string path) => path.Normalize(NormalizationForm.FormC);

    /// <summary>
    ///     Empties the workspace, keeping the directory the runner located, and drops the copy
    ///     journal, partial copies and any manifest.
    /// </summary>
    private static void Reset(string dataDirectory, Guid jobId, string workspace)
    {
        if (Directory.Exists(workspace))
        {
            foreach (string directory in Directory.EnumerateDirectories(workspace))
                Directory.Delete(directory, recursive: true);
            foreach (string file in Directory.EnumerateFiles(workspace))
                File.Delete(file);
        }
        PathImportCopyJournal.Delete(workspace);
        DiscardPublished(dataDirectory, jobId, workspace);
    }

    /// <summary>Drops any manifest and extraction checkpoint, keeping the workspace and its copies.</summary>
    private static void DiscardPublished(string dataDirectory, Guid jobId, string workspace)
    {
        Directory.CreateDirectory(workspace);
        JobWorkspace.DeleteExtractionCheckpoint(workspace);
        string manifest = ImportManifest.PathFor(dataDirectory, jobId);
        File.Delete(manifest);
        File.Delete(manifest + ".pending");
    }
}
