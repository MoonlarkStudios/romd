using System.Diagnostics;
using ErrorOr;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Application.Common.Configuration;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Upload;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Import;

/// <summary>
///     The worker's Copying phase: it re-inspects the accepted source under its own allowlist and
///     copies it into the job workspace. A failed or cancelled attempt leaves no manifest and keeps
///     only its recorded copies, so redelivery copies again only what changed or never finished and
///     extraction never sees a partial copy.
/// </summary>
public sealed class PathImportStagingTests : IDisposable
{
    private static readonly byte[] Good = [1, 2, 3, 4];
    private static readonly byte[] Bad = [5, 6, 7, 8];
    private static readonly DateTimeOffset Now = DateTimeOffset.Parse("2026-11-05T12:00:00Z");
    private readonly string root = Directory.CreateTempSubdirectory("romd-path-staging-").FullName;
    private readonly IRomdOptions options = Substitute.For<IRomdOptions>();
    private readonly PathCopyFailureFileSystem files = new();
    private string DataRoot => Path.Combine(root, "data");
    private string AllowedRoot => Path.Combine(root, "allowed");
    private string SourceRoot => Path.Combine(AllowedRoot, "originals");
    private string Workspace(Guid id) => Path.Combine(DataRoot, "temp", "jobs", id.ToString("N"));

    public PathImportStagingTests()
    {
        Directory.CreateDirectory(DataRoot);
        Directory.CreateDirectory(SourceRoot);
        File.WriteAllBytes(Path.Combine(SourceRoot, "good.rom"), Good);
        File.WriteAllBytes(Path.Combine(SourceRoot, "bad.rom"), Bad);
        options.DataDirectory.Returns(DataRoot);
        options.AllowedImportPaths.Returns([AllowedRoot]);
        files.SourceDirectory = SourceRoot;
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Stage_CopiesTreePreservingRelativePathsAndReportsEachFile(bool move)
    {
        Directory.CreateDirectory(Path.Combine(SourceRoot, "nested", "deep"));
        File.WriteAllBytes(Path.Combine(SourceRoot, "nested", "deep", "leaf.rom"), [9]);
        var (job, lease) = await AcceptedAsync(move);
        await using var _ = lease;
        var reported = new List<string>();

        var result = await Staging().StageAsync(job, Workspace(job.Id), (path, _) =>
        { reported.Add(path); return Task.CompletedTask; }, default);

        result.Value.Issues.ShouldBeEmpty();
        reported.ShouldBe(["bad.rom", "good.rom", Path.Combine("nested", "deep", "leaf.rom")], ignoreOrder: true);
        if (move)
        {
            File.ReadAllBytes(Path.Combine(Workspace(job.Id), "good.rom")).ShouldBe(Good);
            File.ReadAllBytes(Path.Combine(Workspace(job.Id), "nested", "deep", "leaf.rom")).ShouldBe(new byte[] { 9 });
        }
        else
        {
            // Copy mode reads ROMs in place from the source.
            Directory.EnumerateFileSystemEntries(Workspace(job.Id)).ShouldBeEmpty();
        }
        File.Exists(ImportManifest.PathFor(DataRoot, job.Id)).ShouldBeTrue();
        AssertOriginals();
    }

    [Fact]
    public async Task Stage_SavedServerSelection_CopiesOnlyTheUnchangedSelectedFiles()
    {
        var (job, lease) = await AcceptedAsync(move: true);
        await using var owned = lease;
        var selection = Substitute.For<IServerImportStore>();
        selection.ReadSelectionAsync(job.Id, Arg.Any<CancellationToken>()).Returns(
            new ServerImportSelection([Stamp("good.rom"), Stamp("bad.rom")]));
        await File.WriteAllBytesAsync(Path.Combine(SourceRoot, "bad.rom"), [1, 2, 3]);
        await File.WriteAllBytesAsync(Path.Combine(SourceRoot, "arrived-later.rom"), [4]);
        var staging = new PathImportStaging(options, new PathValidator(options), new System.IO.Abstractions.FileSystem(),
            new FixedClock(), NullLogger<PathImportStaging>.Instance, selection, Archives, new FileClassifier(Archives));

        var result = (await staging.StageAsync(job, Workspace(job.Id), NoProgress, default)).Value;

        result.HasFiles.ShouldBeTrue();
        result.Issues.ShouldHaveSingleItem().Message.ShouldContain("changed after the folder was checked");
        Directory.EnumerateFiles(Workspace(job.Id)).Select(Path.GetFileName).ShouldBe(["good.rom"]);
        File.ReadAllBytes(Path.Combine(SourceRoot, "bad.rom")).ShouldBe([1, 2, 3]);

        ServerImportFile Stamp(string name)
        {
            var file = new FileInfo(Path.Combine(SourceRoot, name));
            return new ServerImportFile(name, file.Length, file.LastWriteTimeUtc);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Stage_ManifestRecordsRootRelativeWorkspaceCopiesOutsideTheWorkspace(bool move)
    {
        var (job, lease) = await AcceptedAsync(move);
        await using var _ = lease;

        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).IsError.ShouldBeFalse();

        string manifestPath = ImportManifest.PathFor(DataRoot, job.Id);
        Path.GetDirectoryName(manifestPath).ShouldNotBe(Workspace(job.Id));
        var manifest = (await ImportManifest.ReadAsync(manifestPath, default)).ShouldNotBeNull();
        manifest.Version.ShouldBe(3);
        manifest.AllowedRoot.ShouldBe(AllowedRoot);
        manifest.SourceRoot.ShouldBe("originals");
        manifest.Move.ShouldBe(move);
        manifest.Entries.Count.ShouldBe(2);
        foreach (var entry in manifest.Entries)
        {
            // Move mode copies every file; copy mode fences each ROM it will read in place.
            entry.Kind.ShouldBe(move ? ImportManifestEntryKind.Workspace : ImportManifestEntryKind.Source);
            entry.SourceRelativePath.ShouldBe("originals/" + entry.WorkspaceRelativePath);
            string originalPath = Path.Combine(AllowedRoot, entry.SourceRelativePath);
            var original = new FileInfo(originalPath);
            entry.SizeBytes.ShouldBe(original.Length);
            entry.LastWriteTimeUtc.ShouldBe(original.LastWriteTimeUtc);
            entry.Identity.ShouldBe(move ? null : SourceFileIdentity.Of(originalPath));
            entry.Classification.ShouldBe(move ? null : FileType.Rom);
        }
        // THE move-mode safety invariant: the workspace holds only copies, so deleting it never
        // destroys an original and never removes the manifest that fences later source deletion.
        Directory.Delete(Workspace(job.Id), recursive: true);
        AssertOriginals();
        File.Exists(manifestPath).ShouldBeTrue();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Stage_MixedSuccessAndPartialCopyFailure_AdmitsOnlyCompleteFileAndMoveEntry(bool move)
    {
        files.CopyFailures["bad.rom"] = new IOException("source failed after its prefix");
        var (job, lease) = await AcceptedAsync(move);
        await using var _ = lease;
        files.BeforeDelete = _ => AssertLeaseHeld(job.Id);

        var result = await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default);

        var issue = result.Value.Issues.ShouldHaveSingleItem();
        issue.Item.ShouldBe(Path.Combine(SourceRoot, "bad.rom"));
        issue.Message.ShouldContain("source failed after its prefix");
        issue.OccurredAt.ShouldBe(Now);
        if (move)
        {
            files.DeleteAttempts.ShouldHaveSingleItem().Bytes.ShouldBe(new byte[] { 5, 6 });
            AssertOnlyGoodWorkspace(job.Id);
        }
        else
        {
            // Copy mode reads ROMs in place, so a failed read leaves nothing to remove.
            files.DeleteAttempts.ShouldBeEmpty();
            Directory.EnumerateFileSystemEntries(Workspace(job.Id)).ShouldBeEmpty();
        }
        await AssertManifestAsync(job.Id, move);
        AssertOriginalsAndDisposedStreams();
    }

    [Fact]
    public async Task Stage_CopyMode_WorkspaceHoldsOnlyArchivesAndEveryOtherFileIsFencedInPlace()
    {
        string archive = Path.Combine(SourceRoot, "nested", "game.zip");
        Directory.CreateDirectory(Path.GetDirectoryName(archive)!);
        using (var zip = System.IO.Compression.ZipFile.Open(archive, System.IO.Compression.ZipArchiveMode.Create))
        using (var member = zip.CreateEntry("inner.rom").Open())
            member.Write(Good);
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        var clock = new MutableClock(TimeProvider.System.GetUtcNow() + SourceFileIdentity.ImportIndexQuietWindow * 2);

        (await Staging(clock: clock).StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();

        Directory.GetFiles(Workspace(job.Id), "*", SearchOption.AllDirectories)
            .Select(path => Path.GetRelativePath(Workspace(job.Id), path)).ShouldBe([Path.Combine("nested", "game.zip")]);
        File.ReadAllBytes(Path.Combine(Workspace(job.Id), "nested", "game.zip")).ShouldBe(File.ReadAllBytes(archive));
        var manifest = (await ImportManifest.ReadAsync(ImportManifest.PathFor(DataRoot, job.Id), default)).ShouldNotBeNull();
        (manifest.StagedRoot ?? new(null, null)).ShouldBe(SourceFileIdentity.DirectoryOf(SourceRoot));
        manifest.Entries.Select(entry => (entry.WorkspaceRelativePath, entry.Kind)).ShouldBe([
            ("bad.rom", ImportManifestEntryKind.Source),
            ("good.rom", ImportManifestEntryKind.Source),
            ("nested/game.zip", ImportManifestEntryKind.Workspace)], ignoreOrder: true);
        var archiveEntry = manifest.Entries.Single(entry => entry.Kind == ImportManifestEntryKind.Workspace);
        using var original = SourceFileIdentity.OpenRegularFile(archive);
        var identity = SourceFileIdentity.Of(original.SafeFileHandle);
        bool stableIdentity = SourceFileIdentity.SupportsImportIndex(original.SafeFileHandle, identity, clock.GetUtcNow());
        archiveEntry.StableSourceIdentity.ShouldBe(stableIdentity);
        (await PathImportCopyJournal.ReadAsync(Workspace(job.Id), default))["nested/game.zip"]
            .StableSourceIdentity.ShouldBe(stableIdentity);
        archiveEntry.Identity.ShouldBe(stableIdentity ? identity : null);
        archiveEntry.Classification.ShouldBeNull();
        AssertOriginals();
    }

    [Fact]
    public async Task Stage_RecentArchiveAgesDuringCopy_RedeliveryKeepsCopyWithoutIndexProof()
    {
        string archive = Path.Combine(SourceRoot, "game.zip");
        using (var zip = System.IO.Compression.ZipFile.Open(archive, System.IO.Compression.ZipArchiveMode.Create))
        using (var member = zip.CreateEntry("game.rom").Open())
            member.Write(Good);
        if (ReadSupportedChangeTime(archive) is not { } changeTime)
            return;
        var clock = new MutableClock(changeTime.AddSeconds(1));
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        string workspace = Workspace(job.Id);
        files.BeforeTargetOpen = () => clock.UtcNow = changeTime.AddSeconds(3);
        var staging = Staging(clock: clock);

        (await staging.StageAsync(job, workspace, NoProgress, default)).Value.Issues.ShouldBeEmpty();

        var saved = (await PathImportCopyJournal.ReadAsync(workspace, default))["game.zip"];
        saved.StableSourceIdentity.ShouldBeFalse();
        PathImportFiles.ReadCacheIdentity(archive, clock).ShouldNotBeNull();
        files.BeforeTargetOpen = () => throw new InvalidOperationException("The completed copy was written again.");
        (await staging.StageAsync(job, workspace, NoProgress, default)).Value.Issues.ShouldBeEmpty();
        var manifest = (await ImportManifest.ReadAsync(ImportManifest.PathFor(DataRoot, job.Id), default)).ShouldNotBeNull();
        manifest.Entries.Single(entry => entry.WorkspaceRelativePath == "game.zip").StableSourceIdentity.ShouldBeFalse();
    }

    [Fact]
    public async Task Stage_RecentLooseFileAgesBeforeClassification_LeavesTheIndexProofUnset()
    {
        string source = Path.Combine(SourceRoot, "good.rom");
        if (ReadSupportedChangeTime(source) is not { } changeTime)
            return;
        var clock = new MutableClock(changeTime.AddSeconds(1));
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        var staging = Staging(beforeSourceOpen: path =>
        {
            if (path == source)
                clock.UtcNow = changeTime.AddSeconds(3);
        }, clock: clock);

        (await staging.StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();

        PathImportFiles.ReadCacheIdentity(source, clock).ShouldNotBeNull();
        var manifest = (await ImportManifest.ReadAsync(ImportManifest.PathFor(DataRoot, job.Id), default)).ShouldNotBeNull();
        var entry = manifest.Entries.Single(entry => entry.WorkspaceRelativePath == "good.rom");
        entry.Kind.ShouldBe(ImportManifestEntryKind.Source);
        entry.StableSourceIdentity.ShouldBeFalse();
    }

    private static DateTimeOffset? ReadSupportedChangeTime(string path)
    {
        using var source = SourceFileIdentity.OpenRegularFile(path);
        var identity = SourceFileIdentity.Of(source.SafeFileHandle);
        if (identity.ChangeTimeNanoseconds is not { } nanoseconds)
            return null;
        var changeTime = DateTimeOffset.UnixEpoch.AddTicks(nanoseconds / TimeSpan.NanosecondsPerTick);
        return SourceFileIdentity.SupportsImportIndex(source.SafeFileHandle, identity, changeTime.AddSeconds(3)) ? changeTime : null;
    }

    [Fact]
    public async Task Stage_CopyMode_FolderWithoutStableInodes_RecordsItsDeviceWithoutAnInode()
    {
        // Staging decides once, from the folder's filesystem, whether inodes identify the originals.
        if (SourceFileIdentity.DirectoryOf(SourceRoot).Device is null)
            return; // No device or inode is reported here.
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;

        var staged = await Staging(measuredRoot: root => root with { Inode = null })
            .StageAsync(job, Workspace(job.Id), NoProgress, default);

        staged.IsError.ShouldBeFalse();
        var manifest = (await ImportManifest.ReadAsync(ImportManifest.PathFor(DataRoot, job.Id), default)).ShouldNotBeNull();
        manifest.StagedRoot.ShouldBe(new SourceRootIdentity(SourceFileIdentity.DeviceOf(SourceRoot), null));
        manifest.StagedRoot.ShouldNotBeNull().KeepsInodes.ShouldBeFalse();
    }

    [Theory]
    [InlineData("remounted")]
    [InlineData("replaced")]
    public async Task Stage_CopyMode_ImportFolderChangesAfterTheFirstOriginalIsRecorded_ThrowsRetryableAndKeepsOnlyRecordedCopies(
        string change)
    {
        // Recorded originals keep the folder's identity from before the change. A manifest that paired
        // them with the folder measured afterwards would fail every read in place as changed instead
        // of matching them across a remount.
        if (SourceFileIdentity.DirectoryOf(SourceRoot).Device is null)
            return; // No device or inode is reported here, so a remount cannot be told apart.
        string archive = Path.Combine(SourceRoot, "game.zip");
        using (var zip = System.IO.Compression.ZipFile.Open(archive, System.IO.Compression.ZipArchiveMode.Create))
        using (var member = zip.CreateEntry("inner.rom").Open())
            member.Write(Good);
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        bool changed = false;
        var staging = Staging(beforeSourceOpen: _ => changed = true, measuredRoot: root => !changed ? root
            : change == "remounted" ? root with { Device = root.Device + 1 } : root with { Inode = root.Inode + 1 });

        var observed = await CaptureAsync(() => staging.StageAsync(job, Workspace(job.Id), NoProgress, default));

        changed.ShouldBeTrue();
        observed.ShouldBeOfType<IOException>().Message.ShouldContain("import source folder");
        // The archive copy is recorded against its original's device and inode, so the next
        // attempt copies it again only if the change reached it.
        WorkspaceFiles(job.Id).ShouldBe(["game.zip"]);
        File.Exists(ImportManifest.PathFor(DataRoot, job.Id)).ShouldBeFalse();
        AssertOriginals();
    }

    [Fact]
    public async Task Stage_CopyMode_ImportFolderGoneBeforeTheManifestIsWritten_ThrowsRetryableAndEmptiesWorkspace()
    {
        if (SourceFileIdentity.DirectoryOf(SourceRoot).Device is null)
            return; // Staging measures no folder here, so it cannot find the folder gone.
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        string unmounted = SourceRoot + ".unmounted";
        int reported = 0;

        // The first original is recorded before the folder goes, so the measurement before the
        // manifest write is the first to miss it.
        var observed = await CaptureAsync(() => Staging().StageAsync(job, Workspace(job.Id), (_, _) =>
        {
            if (++reported == 2)
                Directory.Move(SourceRoot, unmounted);
            return Task.CompletedTask;
        }, default));

        reported.ShouldBe(2);
        observed.ShouldBeAssignableTo<IOException>().ShouldNotBeNull().Message.ShouldBe("The import source folder is not available.");
        AssertEmptyWorkspace(job.Id);
        Directory.Move(unmounted, SourceRoot);
        AssertOriginals();
    }

    [Fact]
    public async Task Stage_CopyMode_FifoInSource_IsRecordedWithoutBlocking()
    {
        if (OperatingSystem.IsWindows())
            return;
        using (var mkfifo = Process.Start("mkfifo", Path.Combine(SourceRoot, "pipe.rom")).ShouldNotBeNull())
        {
            await mkfifo.WaitForExitAsync();
            mkfifo.ExitCode.ShouldBe(0);
        }
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;

        // A blocking open of a FIFO without a writer would never return.
        var result = await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default).WaitAsync(TimeSpan.FromSeconds(10));

        var issue = result.Value.Issues.ShouldHaveSingleItem();
        issue.Item.ShouldBe(Path.Combine(SourceRoot, "pipe.rom"));
        issue.Message.ShouldContain("not a regular file");
        var manifest = (await ImportManifest.ReadAsync(ImportManifest.PathFor(DataRoot, job.Id), default)).ShouldNotBeNull();
        manifest.Entries.Select(entry => entry.WorkspaceRelativePath).ShouldBe(["bad.rom", "good.rom"], ignoreOrder: true);
    }

    [Fact]
    public async Task Stage_TargetDisposalFails_ExcludesFailedFileFromWorkspaceAndMoveManifest()
    {
        files.TargetDisposalFailures["bad.rom"] = new IOException("target flush failed");
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;

        var result = await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default);

        result.Value.Issues.ShouldHaveSingleItem().Message.ShouldContain("target flush failed");
        files.DeleteAttempts.ShouldHaveSingleItem().Bytes.ShouldBe(Bad);
        AssertOnlyGoodWorkspace(job.Id);
        await AssertManifestAsync(job.Id, move: true);
        AssertOriginalsAndDisposedStreams();
    }

    [Fact]
    public async Task Stage_AllCopiesFail_RetainsCopyIssuesAndLeavesOriginalsIntact()
    {
        files.CopyFailures["bad.rom"] = new IOException("bad failed");
        files.CopyFailures["good.rom"] = new UnauthorizedAccessException("good failed after writing");
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;

        var result = await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default);

        result.IsError.ShouldBeFalse();
        result.Value.HasFiles.ShouldBeFalse();
        result.Value.Issues.Select(issue => issue.Message).ShouldContain(message => message.Contains("bad failed"));
        result.Value.Issues.Select(issue => issue.Message).ShouldContain(message => message.Contains("good failed"));
        files.DeleteAttempts.Count.ShouldBe(2);
        AssertEmptyWorkspace(job.Id);
        AssertOriginalsAndDisposedStreams();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Stage_PartialTargetCannotBeExcluded_ThrowsCopyCauseWithCleanupCauseAndWritesNoManifest(bool silentFailure)
    {
        var primary = new IOException("source failed after its prefix");
        var secondary = new UnauthorizedAccessException("target cannot be deleted");
        files.CopyFailures["bad.rom"] = primary;
        files.DeleteFailure = silentFailure ? null : secondary;
        files.IgnoreDelete = silentFailure;
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;

        var observed = await CaptureAsync(() => Staging().StageAsync(job, Workspace(job.Id), NoProgress, default));

        observed.ShouldBeSameAs(primary);
        var cleanup = primary.Data[PathImportFiles.TargetCleanupFailureKey].ShouldBeAssignableTo<Exception>().ShouldNotBeNull();
        if (silentFailure)
            cleanup.ShouldBeOfType<IOException>().Message.ShouldContain("remains");
        else
            cleanup.ShouldBeSameAs(secondary);
        // Only the partial copy staging could not remove is left, outside the workspace; the next attempt removes it first.
        File.ReadAllBytes(PartialCopies(job.Id).ShouldHaveSingleItem()).ShouldBe(new byte[] { 5, 6 });
        WorkspaceFiles(job.Id).ShouldBeSubsetOf(["good.rom"]);
        File.Exists(ImportManifest.PathFor(DataRoot, job.Id)).ShouldBeFalse();
        AssertOriginalsAndDisposedStreams();
    }

    [Fact]
    public async Task Stage_CancellationAfterWritingPrefix_PreservesExactCancellationAndWritesNoManifest()
    {
        using var cancellation = new CancellationTokenSource();
        var primary = new OperationCanceledException("copy cancelled after its prefix", cancellation.Token);
        files.CopyFailures["bad.rom"] = primary;
        files.BeforeCopyFailure = cancellation.Cancel;
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;

        var observed = await CaptureAsync(() => Staging().StageAsync(job, Workspace(job.Id), NoProgress, cancellation.Token));

        observed.ShouldBeSameAs(primary);
        observed.ShouldBeOfType<OperationCanceledException>().CancellationToken.ShouldBe(cancellation.Token);
        // Like a killed worker, the attempt leaves its partial copy, outside the workspace, for the next attempt to remove.
        File.ReadAllBytes(PartialCopies(job.Id).ShouldHaveSingleItem()).ShouldBe(new byte[] { 5, 6 });
        WorkspaceFiles(job.Id).ShouldBeSubsetOf(["good.rom"]);
        File.Exists(ImportManifest.PathFor(DataRoot, job.Id)).ShouldBeFalse();
        AssertOriginalsAndDisposedStreams();
    }

    [Fact]
    public async Task Stage_Redelivery_RemovesPartialUnrecordedAndUnplannedFilesWithoutFollowingLinks()
    {
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        string workspace = Workspace(job.Id);
        Directory.CreateDirectory(Path.Combine(workspace, "stale"));
        File.WriteAllBytes(Path.Combine(workspace, "stale", "partial.rom"), [0]);
        File.WriteAllBytes(Path.Combine(workspace, "good.rom"), [0, 0]);
        File.WriteAllBytes(Path.Combine(Directory.CreateDirectory(PathImportCopyJournal.PartialCopiesFor(workspace)).FullName, "stale"), [0]);
        Directory.CreateDirectory(Path.Combine(workspace, "game"));
        File.WriteAllBytes(Path.Combine(workspace, "game", "extracted.rom"), [0]);
        File.WriteAllText(workspace + ".extraction.json", "{ stale }");
        File.WriteAllText(ImportManifest.PathFor(DataRoot, job.Id), "{ stale }");
        string outside = Directory.CreateDirectory(Path.Combine(root, "outside")).FullName;
        File.WriteAllBytes(Path.Combine(outside, "kept.rom"), [7]);
        bool linked = TryLink(Path.Combine(workspace, "linked"), outside) &&
            TryLink(Path.Combine(workspace, "linked.rom"), Path.Combine(outside, "kept.rom"));
        File.Delete(Path.Combine(SourceRoot, "bad.rom"));

        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).IsError.ShouldBeFalse();

        AssertOnlyGoodWorkspace(job.Id);
        TargetsWritten().ShouldBe(["good.rom"]);
        PartialCopies(job.Id).ShouldBeEmpty();
        File.Exists(workspace + ".extraction.json").ShouldBeFalse();
        await AssertManifestAsync(job.Id, move: true);
        if (linked)
            File.ReadAllBytes(Path.Combine(outside, "kept.rom")).ShouldBe(new byte[] { 7 });
    }

    [Fact]
    public async Task Stage_WorkerKilledMidCopy_RedeliveryCopiesOnlyTheInFlightFile()
    {
        if (!TracksChanges)
            return; // Without change time every copy is made again.
        using var cancellation = new CancellationTokenSource();
        files.BeforeCopyFailure = cancellation.Cancel;
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        // The worker stops during the second copy, whichever file the folder lists second.
        var reported = new List<string>();
        (await CaptureAsync(() => Staging().StageAsync(job, Workspace(job.Id), (path, _) =>
        {
            reported.Add(path);
            if (reported.Count == 2)
                files.CopyFailures[path] = new OperationCanceledException("worker stopped mid-copy", cancellation.Token);
            return Task.CompletedTask;
        }, cancellation.Token))).ShouldBeOfType<OperationCanceledException>();
        reported.ShouldBe(["bad.rom", "good.rom"], ignoreOrder: true);
        var (settled, inFlight) = (reported[0], reported[1]);
        WorkspaceFiles(job.Id).ShouldBe([settled]);
        PartialCopies(job.Id).ShouldHaveSingleItem();
        var completed = SourceFileIdentity.Of(Path.Combine(Workspace(job.Id), settled));
        files.CopyFailures.Clear();
        files.Streams.Clear();

        var redelivered = await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default);

        redelivered.Value.Issues.ShouldBeEmpty();
        TargetsWritten().ShouldBe([inFlight]);
        SourceFileIdentity.Of(Path.Combine(Workspace(job.Id), settled)).ShouldBe(completed);
        WorkspaceFiles(job.Id).ShouldBe(["bad.rom", "good.rom"], ignoreOrder: true);
        File.ReadAllBytes(Path.Combine(Workspace(job.Id), "bad.rom")).ShouldBe(Bad);
        File.ReadAllBytes(Path.Combine(Workspace(job.Id), "good.rom")).ShouldBe(Good);
        var manifest = (await ImportManifest.ReadAsync(ImportManifest.PathFor(DataRoot, job.Id), default)).ShouldNotBeNull();
        manifest.Entries.Select(entry => (entry.WorkspaceRelativePath, entry.SizeBytes)).ShouldBe(
            [("bad.rom", (long)Bad.Length), ("good.rom", (long)Good.Length)], ignoreOrder: true);
    }

    [Fact]
    public async Task Stage_WorkerStopsAfterRenameBeforeRecord_RedeliveryRecopiesThatArchiveAndKeepsRecordedOnes()
    {
        if (!TracksChanges)
            return; // Without change time every copy is made again.
        string[] archives = ["a.zip", "b.zip", "c.zip"];
        foreach (string name in archives)
            WriteArchive(Path.Combine(SourceRoot, name), [(byte)name[0]]);
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        var stopped = new InvalidOperationException("worker stopped");
        // The worker stops after renaming the second archive, whichever the folder lists second.
        var renamed = new List<string>();
        var stopping = Staging(beforeCopyRecorded: path =>
        {
            renamed.Add(path);
            if (renamed.Count == 2)
                throw stopped;
        });
        (await CaptureAsync(() => stopping.StageAsync(job, Workspace(job.Id), NoProgress, default))).ShouldBeSameAs(stopped);
        var (kept, unrecordedName) = (renamed[0], renamed[1]);
        string pending = archives.Except(renamed).ShouldHaveSingleItem();
        WorkspaceFiles(job.Id).ShouldBe([kept, unrecordedName], ignoreOrder: true);
        var recorded = SourceFileIdentity.Of(Path.Combine(Workspace(job.Id), kept));
        var unrecorded = SourceFileIdentity.Of(Path.Combine(Workspace(job.Id), unrecordedName));
        files.Streams.Clear();

        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();

        TargetsWritten().ShouldBe([unrecordedName, pending], ignoreOrder: true);
        SourceFileIdentity.Of(Path.Combine(Workspace(job.Id), kept)).ShouldBe(recorded);
        SourceFileIdentity.Of(Path.Combine(Workspace(job.Id), unrecordedName)).ShouldNotBe(unrecorded);
        foreach (string name in archives)
            File.ReadAllBytes(Path.Combine(Workspace(job.Id), name)).ShouldBe(File.ReadAllBytes(Path.Combine(SourceRoot, name)));
        var manifest = (await ImportManifest.ReadAsync(ImportManifest.PathFor(DataRoot, job.Id), default)).ShouldNotBeNull();
        manifest.Entries.Where(entry => entry.Kind == ImportManifestEntryKind.Workspace).Select(entry => entry.WorkspaceRelativePath)
            .ShouldBe(archives, ignoreOrder: true);
    }

    [Fact]
    public async Task Stage_RedeliveryRejectsTheSourceOfAKeptCopy_RemovesTheCopyAndRecordsAnIssue()
    {
        if (!TracksChanges)
            return; // Without change time no copy is kept, so redelivery removes it before revalidation.
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        var allowed = new PathValidator(options);
        var validator = Substitute.For<IPathValidator>();
        validator.ValidateImportRoot(Arg.Any<string>()).Returns(call => allowed.ValidateImportRoot(call.Arg<string>()));
        int badChecks = 0;
        // Enumeration admits bad.rom; the revalidation before its copy is reused rejects it.
        validator.ValidateImportFile(Arg.Any<string>()).Returns(call =>
            Path.GetFileName(call.Arg<string>()) == "bad.rom" && ++badChecks > 1
                ? Error.Validation("Import.UnsafePath", "Source changed after inspection.")
                : allowed.ValidateImportFile(call.Arg<string>()));
        files.Streams.Clear();

        var redelivered = await Staging(validator).StageAsync(job, Workspace(job.Id), NoProgress, default);

        badChecks.ShouldBe(2);
        var issue = redelivered.Value.Issues.ShouldHaveSingleItem();
        issue.Item.ShouldBe(Path.Combine(SourceRoot, "bad.rom"));
        issue.Message.ShouldBe("Source changed after inspection.");
        TargetsWritten().ShouldBeEmpty();
        AssertOnlyGoodWorkspace(job.Id);
        await AssertManifestAsync(job.Id, move: true);
        AssertOriginals();
    }

    [Fact]
    public async Task Stage_CopyRecordFailsAfterRename_RemovesTheCopyRecordsAnIssueAndRedeliveryRecopiesIt()
    {
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        var recordFailure = Staging(beforeCopyRecorded: path =>
        {
            if (path == "bad.rom")
                throw new IOException("copy journal write failed");
        });

        var failed = await recordFailure.StageAsync(job, Workspace(job.Id), NoProgress, default);

        var issue = failed.Value.Issues.ShouldHaveSingleItem();
        issue.Item.ShouldBe(Path.Combine(SourceRoot, "bad.rom"));
        issue.Message.ShouldContain("copy journal write failed");
        AssertOnlyGoodWorkspace(job.Id);
        await AssertManifestAsync(job.Id, move: true);
        (await PathImportCopyJournal.ReadAsync(Workspace(job.Id), default)).Keys.ShouldBe(["good.rom"]);
        files.Streams.Clear();

        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();

        TargetsWritten().ShouldBe(TracksChanges ? ["bad.rom"] : ["bad.rom", "good.rom"], ignoreOrder: true);
        File.ReadAllBytes(Path.Combine(Workspace(job.Id), "bad.rom")).ShouldBe(Bad);
        File.ReadAllBytes(Path.Combine(Workspace(job.Id), "good.rom")).ShouldBe(Good);
        await AssertManifestEntriesAsync(job.Id, "bad.rom", "good.rom");
        AssertOriginals();
    }

    [Fact]
    public async Task Stage_RedeliveryAfterSameSizeRewriteWithRestoredMtime_RecopiesTheArchive()
    {
        string archive = Path.Combine(SourceRoot, "game.zip");
        WriteArchive(archive, Good);
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        byte[] rewritten = RewriteKeepingSizeAndMtime(archive);
        files.Streams.Clear();

        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();

        TargetsWritten().ShouldBe(["game.zip"]);
        File.ReadAllBytes(Path.Combine(Workspace(job.Id), "game.zip")).ShouldBe(rewritten);
    }

    [Fact]
    public async Task Stage_SourceRewrittenDuringRedeliveryProgress_CopiesTheNewBytesInsteadOfAdoptingTheKeptCopy()
    {
        if (!TracksChanges)
            return; // Without change time no copy is kept to adopt.
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        files.Streams.Clear();
        string good = Path.Combine(SourceRoot, "good.rom");
        byte[]? rewritten = null;

        // Pruning kept the copy; the rewrite lands after it, while progress reports the file.
        var redelivered = await Staging().StageAsync(job, Workspace(job.Id), (path, _) =>
        {
            if (path == "good.rom")
                rewritten = RewriteKeepingSizeAndMtime(good);
            return Task.CompletedTask;
        }, default);

        redelivered.Value.Issues.ShouldBeEmpty();
        TargetsWritten().ShouldBe(["good.rom"]);
        File.ReadAllBytes(Path.Combine(Workspace(job.Id), "good.rom")).ShouldBe(rewritten.ShouldNotBeNull());
        await AssertManifestEntriesAsync(job.Id, "bad.rom", "good.rom");
        (await PathImportCopyJournal.ReadAsync(Workspace(job.Id), default))["good.rom"].Identity.ShouldBe(SourceFileIdentity.Of(good));
    }

    [Fact]
    public async Task Stage_RedeliveryFindsAnOlderCopyUnderANewerRecord_RecopiesIt()
    {
        if (!TracksChanges)
            return; // Without change time no copy is kept.
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        string copy = Path.Combine(Workspace(job.Id), "good.rom");
        string older = Path.Combine(root, "older-good.rom");
        File.Move(copy, older);
        byte[] replaced = [9, 9, 9, 9];
        File.WriteAllBytes(Path.Combine(SourceRoot, "good.rom"), replaced);
        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        File.ReadAllBytes(copy).ShouldBe(replaced);
        // The copy's name comes back with its older bytes, as after a power loss, while the newer
        // journal and source stay. The record matches the source but no longer the copy.
        File.Move(older, copy, overwrite: true);
        files.Streams.Clear();

        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();

        TargetsWritten().ShouldBe(["good.rom"]);
        File.ReadAllBytes(copy).ShouldBe(replaced);
    }

    [Fact]
    public async Task Stage_RecordWithoutADestinationIdentity_IsCopiedAgain()
    {
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        string journal = PathImportCopyJournal.PathFor(Workspace(job.Id));
        File.WriteAllLines(journal, File.ReadAllLines(journal).Select(line =>
        {
            var record = System.Text.Json.Nodes.JsonNode.Parse(line).ShouldNotBeNull().AsObject();
            record.Remove("Destination");
            return record.ToJsonString();
        }));
        files.Streams.Clear();

        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();

        // A record that cannot vouch for its copy's version is not trusted.
        TargetsWritten().ShouldBe(["bad.rom", "good.rom"], ignoreOrder: true);
        await AssertManifestEntriesAsync(job.Id, "bad.rom", "good.rom");
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("empty mount point")]
    public async Task Stage_CopyModeRedeliveryWhileTheSourceIsOffline_DefersAndKeepsTheRecordedArchive(string offline)
    {
        WriteArchive(Path.Combine(SourceRoot, "game.zip"), Good);
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        string copy = Path.Combine(Workspace(job.Id), "game.zip");
        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        string journal = PathImportCopyJournal.PathFor(Workspace(job.Id));
        byte[] records = File.ReadAllBytes(journal);
        var copied = SourceFileIdentity.Of(copy);
        string aside = SourceRoot + ".offline";
        Directory.Move(SourceRoot, aside);
        if (offline == "empty mount point")
            Directory.CreateDirectory(SourceRoot);
        files.Streams.Clear();

        var observed = await CaptureAsync(() => Staging().StageAsync(job, Workspace(job.Id), NoProgress, default));

        // The job defers on this retryable fault; the recorded archive copy and its record wait for the source.
        observed.ShouldBeOfType<IOException>().Message.ShouldBe(SourceFileFence.Unavailable().Message);
        File.Exists(ImportManifest.PathFor(DataRoot, job.Id)).ShouldBeFalse();
        File.ReadAllBytes(journal).ShouldBe(records);
        SourceFileIdentity.Of(copy).ShouldBe(copied);
        TargetsWritten().ShouldBeEmpty();
        if (offline == "empty mount point")
            Directory.Delete(SourceRoot);
        Directory.Move(aside, SourceRoot);

        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();

        // Without change time the identity cannot vouch for the copy, so it is made again.
        TargetsWritten().ShouldBe(TracksChanges ? Array.Empty<string>() : ["game.zip"]);
        if (TracksChanges)
            SourceFileIdentity.Of(copy).ShouldBe(copied);
        await AssertManifestEntriesAsync(job.Id, "bad.rom", "game.zip", "good.rom");
    }

    [Fact]
    public async Task Stage_RedeliveryWithUnchangedSources_KeepsEveryRecordedCopy()
    {
        WriteArchive(Path.Combine(SourceRoot, "game.zip"), Good);
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        files.Streams.Clear();
        var reported = new List<string>();

        var redelivered = await Staging().StageAsync(job, Workspace(job.Id), (path, _) =>
        { reported.Add(path); return Task.CompletedTask; }, default);

        redelivered.Value.Issues.ShouldBeEmpty();
        // Without change time the identity cannot vouch for a copy, so every file is copied again.
        TargetsWritten().ShouldBe(TracksChanges ? Array.Empty<string>() : ["bad.rom", "game.zip", "good.rom"], ignoreOrder: true);
        reported.ShouldBe(["bad.rom", "game.zip", "good.rom"], ignoreOrder: true);
        await AssertManifestEntriesAsync(job.Id, "bad.rom", "game.zip", "good.rom");
    }

    [Fact]
    public async Task Stage_SavedServerSelection_RedeliveryKeepsCopiesOfTheSelectedVersion()
    {
        var (job, lease) = await AcceptedAsync(move: true);
        await using var owned = lease;
        var selection = Substitute.For<IServerImportStore>();
        selection.ReadSelectionAsync(job.Id, Arg.Any<CancellationToken>()).Returns(
            new ServerImportSelection([Stamp("good.rom"), Stamp("bad.rom")]));
        var staging = Staging(serverImports: selection);
        (await staging.StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        files.Streams.Clear();

        (await staging.StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();

        TargetsWritten().ShouldBe(TracksChanges ? Array.Empty<string>() : ["bad.rom", "good.rom"], ignoreOrder: true);
        await AssertManifestEntriesAsync(job.Id, "bad.rom", "good.rom");

        ServerImportFile Stamp(string name)
        {
            var file = new FileInfo(Path.Combine(SourceRoot, name));
            return new ServerImportFile(name, file.Length, file.LastWriteTimeUtc);
        }
    }

    [Fact]
    public async Task Stage_SavedServerSelectionChangesDuringRedeliveryProgress_RefusesTheFileInsteadOfAdoptingTheKeptCopy()
    {
        if (!TracksChanges)
            return; // Without change time no copy is kept to adopt.
        var (job, lease) = await AcceptedAsync(move: true);
        await using var owned = lease;
        var selection = Substitute.For<IServerImportStore>();
        selection.ReadSelectionAsync(job.Id, Arg.Any<CancellationToken>()).Returns(
            new ServerImportSelection([Stamp("good.rom"), Stamp("bad.rom")]));
        var staging = Staging(serverImports: selection);
        (await staging.StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        string good = Path.Combine(SourceRoot, "good.rom");
        var selected = File.GetLastWriteTimeUtc(good);

        // Pruning kept the copy; the selected version is replaced after it, while progress reports the file.
        var redelivered = await staging.StageAsync(job, Workspace(job.Id), (path, _) =>
        {
            if (path == "good.rom")
            {
                File.WriteAllBytes(good, [4, 3, 2, 1]);
                File.SetLastWriteTimeUtc(good, selected.AddSeconds(1));
            }
            return Task.CompletedTask;
        }, default);

        var issue = redelivered.Value.Issues.ShouldHaveSingleItem();
        issue.Item.ShouldBe(good);
        issue.Message.ShouldContain("changed after the folder was checked");
        WorkspaceFiles(job.Id).ShouldBe(["bad.rom"]);
        await AssertManifestEntriesAsync(job.Id, "bad.rom");
        PartialCopies(job.Id).ShouldBeEmpty();

        ServerImportFile Stamp(string name)
        {
            var file = new FileInfo(Path.Combine(SourceRoot, name));
            return new ServerImportFile(name, file.Length, file.LastWriteTimeUtc);
        }
    }

    [Fact]
    public async Task Stage_Redelivery_CountsTheWorkspaceItKeepsOrRemovesAsFreeSpace()
    {
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        // The copies already occupy their bytes; only the headroom is still free.
        files.AvailableFreeSpace = ImportPreflight.MinimumHeadroomBytes;

        var redelivered = await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default);

        redelivered.IsError.ShouldBeFalse();
        await AssertManifestEntriesAsync(job.Id, "bad.rom", "good.rom");
    }

    [Fact]
    public async Task Stage_PlannedFolderNamedLikeAPartialCopy_StagesBothFilesAcrossARedelivery()
    {
        // Partial copies are written outside the workspace, so no planned name can block a copy.
        string nested = Path.Combine(SourceRoot, "good.rom.romd-partial", "nested.rom");
        Directory.CreateDirectory(Path.GetDirectoryName(nested)!);
        File.WriteAllBytes(nested, [9]);
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();
        byte[] changed = [4, 3, 2, 1];
        File.WriteAllBytes(Path.Combine(SourceRoot, "good.rom"), changed);

        (await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default)).Value.Issues.ShouldBeEmpty();

        File.ReadAllBytes(Path.Combine(Workspace(job.Id), "good.rom")).ShouldBe(changed);
        File.ReadAllBytes(Path.Combine(Workspace(job.Id), "good.rom.romd-partial", "nested.rom")).ShouldBe(new byte[] { 9 });
        await AssertManifestEntriesAsync(job.Id, "bad.rom", "good.rom", "good.rom.romd-partial/nested.rom");
    }

    [Fact]
    public async Task Stage_FileRejectedAfterEnumerationIsNeverOpenedOrCopied()
    {
        var validator = Substitute.For<IPathValidator>();
        validator.ValidateImportRoot(Arg.Any<string>()).Returns(AllowedRoot);
        validator.ValidateImportFile(Arg.Any<string>())
            .Returns(Error.Validation("Import.UnsafePath", "Source changed after inspection."));
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;

        var result = await Staging(validator).StageAsync(job, Workspace(job.Id), NoProgress, default);

        result.FirstError.ShouldBe(ImportErrors.NoFilesFound(SourceRoot));
        files.Streams.ShouldBeEmpty();
        AssertEmptyWorkspace(job.Id);
        AssertOriginals();
    }

    [Fact]
    public async Task Stage_SymlinkInSource_IsRecordedAndNeverFollowed()
    {
        string outside = Path.Combine(root, "outside.rom");
        File.WriteAllText(outside, "outside");
        try
        {
            File.CreateSymbolicLink(Path.Combine(SourceRoot, "link.rom"), outside);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or PlatformNotSupportedException)
        {
            return; // Symlink creation is not permitted on this platform.
        }
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;

        var result = await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default);

        result.Value.Issues.ShouldContain(issue => issue.Message.Contains("symbolic link", StringComparison.Ordinal));
        File.Exists(Path.Combine(Workspace(job.Id), "link.rom")).ShouldBeFalse();
        File.Exists(Path.Combine(Workspace(job.Id), "good.rom")).ShouldBeTrue();
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("disallowed")]
    public async Task Stage_SourceUnavailableToTheWorker_ReturnsTheValidationErrorWithoutCopying(string change)
    {
        var (job, lease) = await AcceptedAsync(move: true);
        await using var _ = lease;
        if (change == "missing")
            Directory.Delete(SourceRoot, recursive: true);
        else
            options.AllowedImportPaths.Returns([Path.Combine(root, "elsewhere")]);

        var result = await Staging().StageAsync(job, Workspace(job.Id), NoProgress, default);

        result.FirstError.Code.ShouldBe(change == "missing" ? "Import.PathNotFound" : "Import.PathNotAllowed");
        AssertEmptyWorkspace(job.Id);
    }

    [Fact]
    public async Task Stage_RequiresAPathImportAndItsOwnWorkspace()
    {
        var upload = UploadJob.Create("upload.zip", Now);
        await Should.ThrowAsync<InvalidOperationException>(() =>
            Staging().StageAsync(upload, Workspace(upload.Id), NoProgress, default));
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        await Should.ThrowAsync<ArgumentException>(() =>
            Staging().StageAsync(job, Workspace(Guid.NewGuid()), NoProgress, default));
    }

    private static readonly ArchiveExtractorResolver Archives = new([new ZipArchiveExtractor()]);

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(false, true, false)]
    [InlineData(true, false, false)]
    [InlineData(true, false, true)]
    public async Task Stage_CopyCapacity_ChargesOnlyArchivesThatNeedCopying(bool mixed, bool changeAfterProbe,
        bool fallback)
    {
        string source = Path.Combine(SourceRoot, "cached.zip");
        string fresh = Path.Combine(SourceRoot, "fresh.zip");
        ImportEntryBudgetCheckTests.WriteZip(source, 1);
        if (mixed)
            ImportEntryBudgetCheckTests.WriteZip(fresh, 1);
        var clock = new MutableClock(TimeProvider.System.GetUtcNow() + SourceFileIdentity.ImportIndexQuietWindow * 2);
        if (PathImportFiles.ReadCacheIdentity(source, clock) is null)
            return; // This filesystem does not provide stable fingerprints.
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        var index = Substitute.For<IImportSourceIndex>();
        index.FindUnchangedAsync(Arg.Any<IReadOnlyCollection<ImportSourceProbe>>(), Arg.Any<CancellationToken>())
            .Returns(new Dictionary<string, ImportSourceMatch>
            {
                [source] = new([new ImportSourceMember("cached.rom", 12)], true, Guid.NewGuid())
            });
        files.AvailableFreeSpace = ImportPreflight.MinimumHeadroomBytes + (mixed ? new FileInfo(fresh).Length : 0);
        var staging = Staging(sourceIndex: index, clock: clock);

        var staged = await staging.StageAsync(job, Workspace(job.Id), (path, _) =>
        {
            if (changeAfterProbe && path == "cached.zip")
            {
                string replacement = Path.Combine(DataRoot, "replacement.zip");
                ImportEntryBudgetCheckTests.WriteZip(replacement, 2);
                File.Move(replacement, source, overwrite: true);
            }
            return Task.CompletedTask;
        }, default, useSourceIndex: true, deferLooseMatches: fallback);

        if (changeAfterProbe || fallback)
        {
            staged.FirstError.Code.ShouldBe("Import.InsufficientSpace");
            AssertEmptyWorkspace(job.Id);
            TargetsWritten().ShouldBeEmpty();
            return;
        }

        var manifest = staged.Value.Manifest.ShouldNotBeNull();
        manifest.UnchangedEntries().ShouldHaveSingleItem().WorkspaceRelativePath.ShouldBe("cached.zip");
        WorkspaceFiles(job.Id).ShouldBe(mixed ? ["fresh.zip"] : Array.Empty<string>());
        TargetsWritten().Count.ShouldBe(mixed ? 1 : 0);
        files.Streams.Clear();
        files.AvailableFreeSpace = ImportPreflight.MinimumHeadroomBytes;
        var resumed = await staging.StageAsync(job, Workspace(job.Id), NoProgress, default, useSourceIndex: true);
        resumed.Value.Manifest.ShouldNotBeNull().UnchangedEntries().ShouldHaveSingleItem();
        TargetsWritten().ShouldBeEmpty();
    }

    [Fact]
    public async Task Stage_FreshArchiveWithoutCopyCapacity_RefusesBeforeWritingAnyPayload()
    {
        ImportEntryBudgetCheckTests.WriteZip(Path.Combine(SourceRoot, "fresh.zip"), 1);
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        var index = Substitute.For<IImportSourceIndex>();
        index.FindUnchangedAsync(Arg.Any<IReadOnlyCollection<ImportSourceProbe>>(), Arg.Any<CancellationToken>())
            .Returns(new Dictionary<string, ImportSourceMatch>());
        files.AvailableFreeSpace = ImportPreflight.MinimumHeadroomBytes;

        var staged = await Staging(sourceIndex: index).StageAsync(job, Workspace(job.Id), NoProgress, default,
            useSourceIndex: true);

        staged.FirstError.Code.ShouldBe("Import.InsufficientSpace");
        AssertEmptyWorkspace(job.Id);
        TargetsWritten().ShouldBeEmpty();
    }

    [Fact]
    public async Task Stage_ResumedArchiveBelowHeadroom_RefusesWithoutWritingAnyPayload()
    {
        WriteArchive(Path.Combine(SourceRoot, "kept.zip"), Good);
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        var index = Substitute.For<IImportSourceIndex>();
        index.FindUnchangedAsync(Arg.Any<IReadOnlyCollection<ImportSourceProbe>>(), Arg.Any<CancellationToken>())
            .Returns(new Dictionary<string, ImportSourceMatch>());
        var staging = Staging(sourceIndex: index);
        (await staging.StageAsync(job, Workspace(job.Id), NoProgress, default, useSourceIndex: true)).IsError.ShouldBeFalse();
        WorkspaceFiles(job.Id).ShouldBe(["kept.zip"]);
        files.Streams.Clear();
        files.AvailableFreeSpace = ImportPreflight.MinimumHeadroomBytes - 1;

        var resumed = await staging.StageAsync(job, Workspace(job.Id), NoProgress, default, useSourceIndex: true);

        resumed.FirstError.Code.ShouldBe("Import.InsufficientSpace");
        AssertEmptyWorkspace(job.Id);
        TargetsWritten().ShouldBeEmpty();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Stage_FreshCopyBeforeRetainedArchive_AccountsOnlyForArchivesKeptOnDisk(bool reuseRetainedArchive)
    {
        if (!TracksChanges)
            return; // Without change time the journal cannot vouch for a retained copy.
        string fresh = Path.Combine(SourceRoot, "fresh.zip");
        WriteArchive(fresh, Good);
        string retained = Path.Combine(Directory.CreateDirectory(Path.Combine(SourceRoot, "nested")).FullName, "kept.zip");
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        string workspace = Workspace(job.Id);
        string target = Path.Combine(Directory.CreateDirectory(Path.Combine(workspace, "nested")).FullName, "kept.zip");
        // Staging only checks metadata for a retained copy. Sparse files exercise the proportional
        // headroom calculation without writing gigabytes of payload.
        foreach (string path in new[] { retained, target })
        {
            using var stream = File.Create(path);
            stream.SetLength(ImportPreflight.MinimumHeadroomBytes * 20);
        }
        const string retainedPath = "nested/kept.zip";
        using (await PathImportCopyJournal.StartAsync(workspace,
            [new(retainedPath, "originals/" + retainedPath, SourceFileIdentity.Of(retained), SourceFileIdentity.Of(target))], default))
        { }
        var clock = new MutableClock(TimeProvider.System.GetUtcNow() + SourceFileIdentity.ImportIndexQuietWindow * 2);
        var matches = new Dictionary<string, ImportSourceMatch>();
        if (reuseRetainedArchive)
        {
            if (PathImportFiles.ReadCacheIdentity(retained, clock) is null)
                return; // This filesystem does not provide stable fingerprints for reuse.
            matches.Add(retained, new([new ImportSourceMember("cached.rom", 12)], true, Guid.NewGuid()));
            files.BeforeTargetOpen = () => File.Exists(target).ShouldBeFalse();
        }
        var index = Substitute.For<IImportSourceIndex>();
        index.FindUnchangedAsync(Arg.Any<IReadOnlyCollection<ImportSourceProbe>>(), Arg.Any<CancellationToken>()).Returns(matches);
        files.AvailableFreeSpace = ImportPreflight.MinimumHeadroomBytes + new FileInfo(fresh).Length;
        var staging = Staging(sourceIndex: index, clock: clock);

        var staged = await staging.StageAsync(job, workspace, NoProgress, default, useSourceIndex: true);

        if (reuseRetainedArchive)
        {
            staged.Value.Manifest.ShouldNotBeNull().UnchangedEntries().ShouldHaveSingleItem().WorkspaceRelativePath.ShouldBe(retainedPath);
            WorkspaceFiles(job.Id).ShouldBe(["fresh.zip"]);
            TargetsWritten().ShouldBe(["fresh.zip"]);
        }
        else
        {
            staged.FirstError.Code.ShouldBe("Import.InsufficientSpace");
            AssertEmptyWorkspace(job.Id);
            TargetsWritten().ShouldBeEmpty();
        }
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task Stage_TrackedOnlyOrRescan_UsesTheLiveIngestPathEvenWhenAnIndexIsAvailable(bool trackedOnly, bool rescan)
    {
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        job.SetTrackedOnly(trackedOnly);
        job.SetImportSource(SourceRoot, move: false, rescan: rescan);
        var index = Substitute.For<IImportSourceIndex>();

        var staged = await Staging(sourceIndex: index).StageAsync(job, Workspace(job.Id), NoProgress, default, useSourceIndex: true);

        staged.Value.Manifest.ShouldNotBeNull().UnchangedEntries().ShouldBeEmpty();
        await index.DidNotReceive().FindUnchangedAsync(Arg.Any<IReadOnlyCollection<ImportSourceProbe>>(), Arg.Any<CancellationToken>());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Stage_IndexEntryDidNotTrack_OnlyAnArchiveOnlyJobCanUseIt(bool archiveOnly)
    {
        string source = Path.Combine(SourceRoot, "good.rom");
        var clock = new MutableClock(TimeProvider.System.GetUtcNow() + SourceFileIdentity.ImportIndexQuietWindow * 2);
        if (PathImportFiles.ReadCacheIdentity(source, clock) is null)
            return;
        var (job, lease) = await AcceptedAsync(move: false);
        await using var _ = lease;
        job.SetArchiveOnly(archiveOnly);
        var index = Substitute.For<IImportSourceIndex>();
        index.FindUnchangedAsync(Arg.Any<IReadOnlyCollection<ImportSourceProbe>>(), Arg.Any<CancellationToken>())
            .Returns(new Dictionary<string, ImportSourceMatch> { [source] = new([ImportSourceMember.LooseFile(12)], false, Guid.NewGuid()) });

        var staged = await Staging(sourceIndex: index, clock: clock)
            .StageAsync(job, Workspace(job.Id), NoProgress, default, useSourceIndex: true);

        staged.Value.Manifest.ShouldNotBeNull().UnchangedEntries().Count().ShouldBe(archiveOnly ? 1 : 0);
    }

    private PathImportStaging Staging(IPathValidator? validator = null, Action<string>? beforeSourceOpen = null,
        Func<SourceRootIdentity, SourceRootIdentity>? measuredRoot = null, Action<string>? beforeCopyRecorded = null,
        IServerImportStore? serverImports = null, IImportSourceIndex? sourceIndex = null, TimeProvider? clock = null) => new(options,
        validator ?? new PathValidator(options), files.FileSystem, clock ?? new FixedClock(), NullLogger<PathImportStaging>.Instance,
        serverImports ?? Substitute.For<IServerImportStore>(), Archives, new FileClassifier(Archives), sourceIndex)
        {
            BeforeSourceOpen = beforeSourceOpen,
            MeasuredRoot = measuredRoot ?? (static root => root),
            BeforeCopyRecorded = beforeCopyRecorded
        };

    /// <summary>Whether this platform reports the change time a copy's record needs.</summary>
    private bool TracksChanges => SourceFileIdentity.Of(Path.Combine(SourceRoot, "good.rom")).ChangeTimeNanoseconds is not null;

    /// <summary>The workspace targets staging wrote, by target name; each copy is written under a partial name first.</summary>
    private List<string> TargetsWritten() => files.Streams.Where(stream => !stream.IsSource).Select(stream => stream.FaultName).ToList();

    /// <summary>The partial copies outside the workspace that an attempt left.</summary>
    private List<string> PartialCopies(Guid id)
    {
        string partials = PathImportCopyJournal.PartialCopiesFor(Workspace(id));
        return Directory.Exists(partials) ? [.. Directory.GetFileSystemEntries(partials)] : [];
    }

    private List<string> WorkspaceFiles(Guid id) => Directory.GetFiles(Workspace(id), "*", SearchOption.AllDirectories)
        .Select(path => Path.GetRelativePath(Workspace(id), path)).ToList();

    /// <summary>
    ///     Rewrites a file in place with different bytes of the same length and restores its mtime,
    ///     so only its change time shows the rewrite.
    /// </summary>
    private static byte[] RewriteKeepingSizeAndMtime(string path)
    {
        var before = SourceFileIdentity.Of(path);
        byte[] rewritten = File.ReadAllBytes(path);
        rewritten[^1] ^= 0xFF;
        File.WriteAllBytes(path, rewritten);
        File.SetLastWriteTimeUtc(path, before.LastWriteTimeUtc);
        // Wait out a coarse filesystem clock tick if it hides the rewrite from change time.
        var clock = Stopwatch.StartNew();
        while (before.ChangeTimeNanoseconds is not null && SourceFileIdentity.Of(path).ChangeTimeNanoseconds == before.ChangeTimeNanoseconds &&
            clock.Elapsed < TimeSpan.FromSeconds(5))
            File.SetLastWriteTimeUtc(path, before.LastWriteTimeUtc);
        var current = SourceFileIdentity.Of(path);
        (current.SizeBytes, current.LastWriteTimeUtc, current.Inode).ShouldBe((before.SizeBytes, before.LastWriteTimeUtc, before.Inode));
        if (before.ChangeTimeNanoseconds is not null)
            current.ChangeTimeNanoseconds.ShouldNotBe(before.ChangeTimeNanoseconds);
        return rewritten;
    }

    private static void WriteArchive(string path, byte[] member)
    {
        using var zip = System.IO.Compression.ZipFile.Open(path, System.IO.Compression.ZipArchiveMode.Create);
        using var entry = zip.CreateEntry("inner.rom").Open();
        entry.Write(member);
    }

    private static bool TryLink(string path, string target)
    {
        try
        {
            if (Directory.Exists(target))
                Directory.CreateSymbolicLink(path, target);
            else
                File.CreateSymbolicLink(path, target);
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or PlatformNotSupportedException)
        {
            return false; // Symlink creation is not permitted on this platform.
        }
    }

    private async Task AssertManifestEntriesAsync(Guid id, params string[] workspacePaths)
    {
        var manifest = (await ImportManifest.ReadAsync(ImportManifest.PathFor(DataRoot, id), default)).ShouldNotBeNull();
        manifest.Entries.Select(entry => entry.WorkspaceRelativePath).ShouldBe(workspacePaths, ignoreOrder: true);
        foreach (var entry in manifest.Entries)
        {
            var original = new FileInfo(Path.Combine(AllowedRoot, entry.SourceRelativePath));
            (entry.SizeBytes, entry.LastWriteTimeUtc).ShouldBe((original.Length, original.LastWriteTimeUtc));
        }
    }

    /// <summary>Mirrors acceptance plus the runner: a reserved, empty workspace under the job's lock.</summary>
    private async Task<(UploadJob Job, IAsyncDisposable Lease)> AcceptedAsync(bool move)
    {
        var job = UploadJob.Create("originals/", Now);
        job.SetImportSource(SourceRoot, move);
        Directory.CreateDirectory(Workspace(job.Id));
        var lease = await new JobWorkspaceExclusion(options).AcquireAsync(job.Id);
        return (job, lease);
    }

    private static Task NoProgress(string path, CancellationToken ct) => Task.CompletedTask;

    private void AssertLeaseHeld(Guid id)
    {
        using var competing = JobWorkspace.TryAcquireExecutionLock(DataRoot, id);
        competing.ShouldBeNull();
    }

    private void AssertEmptyWorkspace(Guid id)
    {
        Directory.Exists(Workspace(id)).ShouldBeTrue();
        Directory.EnumerateFileSystemEntries(Workspace(id)).ShouldBeEmpty();
        File.Exists(ImportManifest.PathFor(DataRoot, id)).ShouldBeFalse();
    }

    private void AssertOnlyGoodWorkspace(Guid id)
    {
        Directory.GetFiles(Workspace(id), "*", SearchOption.AllDirectories)
            .Select(path => Path.GetRelativePath(Workspace(id), path)).ShouldBe(["good.rom"]);
        Directory.GetDirectories(Workspace(id)).ShouldBeEmpty();
        File.ReadAllBytes(Path.Combine(Workspace(id), "good.rom")).ShouldBe(Good);
    }

    private async Task AssertManifestAsync(Guid id, bool move)
    {
        var manifest = (await ImportManifest.ReadAsync(ImportManifest.PathFor(DataRoot, id), default)).ShouldNotBeNull();
        manifest.Move.ShouldBe(move);
        var entry = manifest.Entries.ShouldHaveSingleItem();
        entry.Kind.ShouldBe(move ? ImportManifestEntryKind.Workspace : ImportManifestEntryKind.Source);
        entry.WorkspaceRelativePath.ShouldBe("good.rom");
        entry.SourceRelativePath.ShouldBe("originals/good.rom");
        entry.SizeBytes.ShouldBe(Good.Length);
        entry.LastWriteTimeUtc.ShouldBe(File.GetLastWriteTimeUtc(Path.Combine(SourceRoot, "good.rom")));
    }

    private void AssertOriginals()
    {
        File.ReadAllBytes(Path.Combine(SourceRoot, "good.rom")).ShouldBe(Good);
        File.ReadAllBytes(Path.Combine(SourceRoot, "bad.rom")).ShouldBe(Bad);
    }

    private void AssertOriginalsAndDisposedStreams()
    {
        AssertOriginals();
        files.Streams.ShouldNotBeEmpty();
        foreach (var stream in files.Streams)
        {
            stream.DisposeCount.ShouldBe(1);
            stream.CanRead.ShouldBeFalse();
            stream.CanWrite.ShouldBeFalse();
        }
    }

    private static async Task<Exception?> CaptureAsync(Func<Task> operation)
    {
        try
        { await operation(); return null; }
        catch (Exception error) { return error; }
    }

    public void Dispose() => Directory.Delete(root, recursive: true);
    private sealed class FixedClock : TimeProvider { public override DateTimeOffset GetUtcNow() => Now; }
    private sealed class MutableClock(DateTimeOffset initial) : TimeProvider
    {
        public DateTimeOffset UtcNow { get; set; } = initial;
        public override DateTimeOffset GetUtcNow() => UtcNow;
    }
}
