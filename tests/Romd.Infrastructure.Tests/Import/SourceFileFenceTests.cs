using System.Diagnostics;
using System.Net.Sockets;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Infrastructure.Import;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Import;

/// <summary>
///     Copy-mode imports read originals in place. Every read is fenced against the identity staged
///     for the file, and a change makes the read fail before anything can be published.
/// </summary>
public sealed class SourceFileFenceTests : IDisposable
{
    private static readonly byte[] Original = [1, 2, 3, 4, 5, 6, 7, 8];
    private static readonly byte[] SameSize = [8, 7, 6, 5, 4, 3, 2, 1];
    private static readonly DateTime PreservedMtime = new(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc);
    private readonly string _root = Directory.CreateTempSubdirectory("romd-source-fence-").FullName;
    private string OriginalPath => Path.Combine(_root, "game.rom");

    public SourceFileFenceTests()
    {
        File.WriteAllBytes(OriginalPath, Original);
        File.SetLastWriteTimeUtc(OriginalPath, PreservedMtime);
    }

    [Fact]
    public void OpenRegularFile_RepeatedPositionalReadsHonorOffset()
    {
        using var stream = SourceFileIdentity.OpenRegularFile(OriginalPath);
        var buffer = new byte[Original.Length];

        RandomAccess.Read(stream.SafeFileHandle, buffer.AsSpan(0, 2), 0).ShouldBe(2);
        RandomAccess.Read(stream.SafeFileHandle, buffer, 0).ShouldBe(Original.Length);
        buffer.ShouldBe(Original);
    }

    [Fact]
    public void Identity_MatchesFileInfoAndCarriesInodeAndChangeTimeWhereReported()
    {
        var identity = SourceFileIdentity.Of(OriginalPath);

        identity.SizeBytes.ShouldBe(Original.Length);
        identity.LastWriteTimeUtc.ShouldBe(new FileInfo(OriginalPath).LastWriteTimeUtc);
        using (var stream = File.OpenRead(OriginalPath))
            SourceFileIdentity.Of(stream.SafeFileHandle).ShouldBe(identity);
        if (OperatingSystem.IsLinux() || OperatingSystem.IsMacOS())
        {
            identity.Device.ShouldNotBeNull();
            identity.Inode.ShouldNotBeNull().ShouldNotBe(0UL);
            identity.ChangeTimeNanoseconds.ShouldNotBeNull();
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Read_UnchangedSource_PassesSequentialAndRewoundReads(bool rewind)
    {
        var fence = Fence();
        await using var stream = fence.Open(OriginalPath);

        stream.Length.ShouldBe(Original.Length);
        (await ReadToEndAsync(stream)).ShouldBe(Original);
        fence.ReadExactStagedIdentity.ShouldBeTrue();
        if (rewind)
        {
            stream.Position = 0;
            (await ReadToEndAsync(stream)).ShouldBe(Original);
        }
    }

    [Theory]
    [InlineData("in-place", "sequential")]
    [InlineData("in-place", "seekable")]
    [InlineData("rename", "sequential")]
    [InlineData("rename", "seekable")]
    public async Task Read_SameSizeReplacementWithPreservedMtime_FailsBeforeTheReaderFinishes(string replacement, string reader)
    {
        var staged = Fence();
        if (staged.Staged.Inode is null)
            return; // Only size and mtime are reported here, and they are preserved by design.
        await using var stream = staged.Open(OriginalPath);
        // The first read reaches the end of this small file (the change is not visible yet),
        // which a seekable reader passes before it rewinds.
        if (reader == "seekable")
            (await ReadToEndAsync(stream)).ShouldBe(Original);
        else
            (await stream.ReadAsync(new byte[2])).ShouldBe(2);

        await ReplaceAsync(replacement);
        if (reader == "seekable")
            stream.Seek(0, SeekOrigin.Begin);

        var error = await Should.ThrowAsync<InvalidDataException>(() => ReadToEndAsync(stream));
        error.Message.ShouldContain("changed while it was being read");
        IngestionFailure.Classify(error).ShouldBe(IngestionFailureKind.Permanent);
        new FileInfo(OriginalPath).Length.ShouldBe(Original.Length);
        File.GetLastWriteTimeUtc(OriginalPath).ShouldBe(PreservedMtime);
    }

    [Theory]
    [InlineData("in-place")]
    [InlineData("rename")]
    public async Task Open_ReplacedAfterStaging_FailsBeforeReading(string replacement)
    {
        var staged = Fence();
        if (staged.Staged.Inode is null)
            return;
        await ReplaceAsync(replacement);

        Should.Throw<InvalidDataException>(() => staged.Open(OriginalPath)).Message.ShouldContain("changed after it was staged");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Open_FileWithANewInode_FailsOnlyWhereTheRootKeepsInodes(bool keepsInodes)
    {
        // CIFS with noserverino, or FUSE without use_ino, gives an unchanged file a new inode once
        // it leaves the client's inode cache. Staging recorded such a root without an inode.
        var root = SourceFileIdentity.DirectoryOf(_root);
        if (root.Inode is null)
            return; // No inode is reported here, so none can change.
        var fence = Fence() with
        {
            StagedRoot = keepsInodes ? root : root with { Inode = null },
            Measured = identity => identity with { Inode = identity.Inode + 1 }
        };

        if (keepsInodes)
        {
            Should.Throw<InvalidDataException>(() => fence.Open(OriginalPath)).Message.ShouldContain("changed after it was staged");
            return;
        }
        await using (var stream = fence.Open(OriginalPath))
            (await ReadToEndAsync(stream)).ShouldBe(Original);
        fence.ReadExactStagedIdentity.ShouldBeFalse();

        // A same-size rewrite that keeps mtime still changes the change time.
        await ReplaceAsync("in-place");
        Should.Throw<InvalidDataException>(() => fence.Open(OriginalPath)).Message.ShouldContain("changed after it was staged");
    }

    [Fact]
    public async Task Read_RewriteWhileReadUnderARootWithoutStableInodes_FailsBeforeTheReaderFinishes()
    {
        var root = SourceFileIdentity.DirectoryOf(_root);
        if (root.Inode is null)
            return;
        var fence = Fence() with { StagedRoot = root with { Inode = null } };
        await using var stream = fence.Open(OriginalPath);
        (await stream.ReadAsync(new byte[2])).ShouldBe(2);

        await ReplaceAsync("in-place");

        (await Should.ThrowAsync<InvalidDataException>(() => ReadToEndAsync(stream))).Message.ShouldContain("changed while it was being read");
    }

    [Fact]
    public void DirectoryOf_LocalFolder_KeepsItsInode()
    {
        if (!OperatingSystem.IsLinux() && !OperatingSystem.IsMacOS())
            return;
        var root = SourceFileIdentity.DirectoryOf(_root);
        root.Device.ShouldNotBeNull();
        root.Inode.ShouldNotBeNull();
    }

    [Theory]
    [InlineData(0xFF534D42u, false)] // CIFS
    [InlineData(0xFE534D42u, false)] // SMB2/SMB3
    [InlineData(0x517Bu, false)] // smbfs
    [InlineData(0x65735546u, false)] // FUSE: rclone, sshfs, ...
    [InlineData(0x4D44u, false)] // vfat, msdos
    [InlineData(0x2011BAB0u, false)] // exFAT
    [InlineData(0xEF53u, true)] // ext4
    [InlineData(0x6969u, true)] // NFS
    [InlineData(0x01021994u, true)] // tmpfs
    [InlineData(0x794C7630u, true)] // overlayfs
    public void LinuxFilesystemKeepsInodes_OnlyWhereInodeNumbersSurviveTheClientCache(uint type, bool keeps) =>
        SourceFileIdentity.LinuxFilesystemKeepsInodes(type).ShouldBe(keeps);

    [Theory]
    [InlineData(0xEF53u, 1_000_000_007L, true)] // ext4 with subsecond inode timestamps
    [InlineData(0xEF53u, 1_000_000_000L, false)] // ext-family seconds-only timestamps
    [InlineData(0x794C7630u, 1_000_000_000L, false)] // overlay with uncertain lower clock
    [InlineData(0x794C7630u, 1_000_000_007L, false)] // the lower filesystem is still uncertain
    [InlineData(0x01021994u, 1_000_000_007L, true)] // tmpfs
    [InlineData(0x01021994u, null, false)]
    [InlineData(0x6969u, 1_000_000_007L, false)] // NFS
    [InlineData(0x65735546u, 1_000_000_007L, false)] // FUSE
    [InlineData(0u, 1_000_000_007L, false)] // unknown filesystem
    public void LinuxFilesystemSupportsImportIndex_RequiresKnownStableFilesystemAndSubsecondChangeTime(uint type, long? changeTime,
        bool supported) => SourceFileIdentity.LinuxFilesystemSupportsImportIndex(type, changeTime).ShouldBe(supported);

    [Theory]
    [InlineData("apfs", 1_000_000_007L, true)]
    [InlineData("apfs", 1_000_000_000L, false)]
    [InlineData("hfs", 1_000_000_000L, false)]
    [InlineData("hfs", 1_000_000_007L, false)]
    [InlineData("ufs", 1_000_000_007L, false)]
    [InlineData("nfs", 1_000_000_007L, false)]
    public void DarwinFilesystemSupportsImportIndex_RequiresKnownStableFilesystemAndSubsecondChangeTime(string type, long changeTime,
        bool supported) => SourceFileIdentity.DarwinFilesystemSupportsImportIndex(type, changeTime).ShouldBe(supported);

    [Theory]
    [InlineData(-100, false)]
    [InlineData(0, false)]
    [InlineData(1_999, false)]
    [InlineData(2_000, true)]
    [InlineData(5_000, true)]
    public void ChangeTimeIsSettled_UsesTheAgeAtTheFirstObservation(int ageMilliseconds, bool settled)
    {
        // This value has a subsecond component even on a clock that stamps several writes alike.
        const long change = 1_000_000_100;
        var observedAt = DateTimeOffset.UnixEpoch.AddTicks(change / TimeSpan.NanosecondsPerTick).AddMilliseconds(ageMilliseconds);

        SourceFileIdentity.ChangeTimeIsSettled(change, observedAt).ShouldBe(settled);
        SourceFileIdentity.ChangeTimeIsSettled(null, observedAt).ShouldBeFalse();
    }

    [Theory]
    [InlineData("smbfs", false)]
    [InlineData("webdav", false)]
    [InlineData("macfuse", false)]
    [InlineData("osxfuse", false)]
    [InlineData("apfs", true)]
    [InlineData("hfs", true)]
    [InlineData("nfs", true)]
    public void DarwinFilesystemKeepsInodes_OnlyWhereInodeNumbersSurviveTheClientCache(string type, bool keeps) =>
        SourceFileIdentity.DarwinFilesystemKeepsInodes(type).ShouldBe(keeps);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Open_RootRemountedOnAnotherDevice_ComparesEverythingButTheDevice(bool replaced)
    {
        var fence = Fence();
        if (fence.Staged.Device is null)
            return; // No device is reported here, so a remount cannot change it.
        // A remount moves the root and every file under it to a new device number.
        var remounted = fence with
        {
            StagedRoot = SourceFileIdentity.DirectoryOf(_root),
            Measured = identity => identity with { Device = identity.Device + 1 }
        };
        if (replaced)
        {
            await ReplaceAsync("rename");
            Should.Throw<InvalidDataException>(() => remounted.Open(OriginalPath)).Message.ShouldContain("changed after it was staged");
            return;
        }

        await using var stream = remounted.Open(OriginalPath);
        (await ReadToEndAsync(stream)).ShouldBe(Original);
    }

    [Fact]
    public void Open_FileOnAnotherDeviceUnderTheSameRoot_FailsItsItem()
    {
        var staged = Fence();
        if (staged.Staged.Device is null)
            return;
        var moved = new SourceFileFence(_root, staged.Staged with { Device = staged.Staged.Device + 1 })
        {
            StagedRoot = SourceFileIdentity.DirectoryOf(_root)
        };

        Should.Throw<InvalidDataException>(() => moved.Open(OriginalPath)).Message.ShouldContain("changed after it was staged");
    }

    [Fact]
    public async Task Read_SourceGrowsWhileRead_FailsOnTheExtraBytes()
    {
        await using var stream = Fence().Open(OriginalPath);
        await using (var append = new FileStream(OriginalPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
            append.Write([9, 9, 9]);

        await Should.ThrowAsync<InvalidDataException>(() => ReadToEndAsync(stream));
    }

    [Fact]
    public void Open_MissingFileFailsItsItem_MissingRootDefersTheJob()
    {
        var fence = Fence();
        File.WriteAllBytes(Path.Combine(_root, "other.rom"), Original); // An empty root looks unmounted.
        File.Delete(OriginalPath);

        var missingFile = Should.Throw<FileNotFoundException>(() => fence.Open(OriginalPath));
        IngestionFailure.Classify(missingFile).ShouldBe(IngestionFailureKind.Permanent);

        var unmounted = fence with { ImportRoot = Path.Combine(_root, "unmounted") };
        var missingRoot = Should.Throw<IOException>(() => unmounted.Open(Path.Combine(unmounted.ImportRoot, "game.rom")));
        IngestionFailure.Classify(missingRoot).ShouldBe(IngestionFailureKind.Capacity);
    }

    [Theory]
    [InlineData("gone")]
    [InlineData("empty")]
    [InlineData("parent-device")]
    public async Task OpenOrRead_FileMissingUnderAnUnmountedRoot_DefersTheJob(string mountPoint)
    {
        string share = Directory.CreateDirectory(Path.Combine(_root, "share")).FullName;
        string path = Path.Combine(share, "game.rom");
        await File.WriteAllBytesAsync(path, Original);
        var fence = new SourceFileFence(share, SourceFileIdentity.Of(path)) { StagedRoot = SourceFileIdentity.DirectoryOf(share) };
        if (mountPoint == "parent-device")
        {
            if (fence.StagedRoot.Device is null)
                return; // No device is reported here, so a mount point cannot be told apart.
            // Staged while the share was mounted on its own device; its mount point now shows the
            // parent's device and whatever lies under it.
            fence = fence with { StagedRoot = fence.StagedRoot with { Device = fence.StagedRoot.Device + 1 } };
            await File.WriteAllTextAsync(Path.Combine(share, "underneath.txt"), "not the share");
        }
        await using var reading = fence.Open(path);
        (await reading.ReadAsync(new byte[2])).ShouldBe(2);

        if (mountPoint == "parent-device")
        {
            File.Delete(path);
        }
        else
        {
            // The share leaves no folder, or an empty mount point that is another directory.
            Directory.Move(share, share + ".unmounted");
            if (mountPoint == "empty")
                Directory.CreateDirectory(share);
        }

        foreach (var error in new[]
        {
            Should.Throw<IOException>(() => fence.Open(path)),
            await Should.ThrowAsync<IOException>(() => ReadToEndAsync(reading))
        })
        {
            error.Message.ShouldContain("not available");
            IngestionFailure.Classify(error).ShouldBe(IngestionFailureKind.Capacity);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Open_SoleFileDeletedFromTheStagedRoot_FailsItsItem(bool remounted)
    {
        // Deleting the only original leaves the staged root empty, which is not an unmounted share.
        var root = SourceFileIdentity.DirectoryOf(_root);
        if (root.Inode is null)
            return; // No inode is reported here, so an empty root cannot be told apart from a mount point.
        var fence = Fence() with
        {
            StagedRoot = root,
            Measured = identity => remounted ? identity with { Device = identity.Device + 1 } : identity
        };
        File.Delete(OriginalPath);
        Directory.EnumerateFileSystemEntries(_root).ShouldBeEmpty();

        var missing = Should.Throw<FileNotFoundException>(() => fence.Open(OriginalPath));
        IngestionFailure.Classify(missing).ShouldBe(IngestionFailureKind.Permanent);
    }

    [Fact]
    public void Open_FileMissingUnderARootRemountedOnItsOwnDevice_FailsItsItem()
    {
        var fence = Fence() with
        {
            StagedRoot = SourceFileIdentity.DirectoryOf(_root),
            Measured = identity => identity with { Device = identity.Device + 1 }
        };
        if (fence.StagedRoot.Device is null)
            return;
        File.WriteAllBytes(Path.Combine(_root, "other.rom"), Original);
        File.Delete(OriginalPath);

        var missing = Should.Throw<FileNotFoundException>(() => fence.Open(OriginalPath));
        IngestionFailure.Classify(missing).ShouldBe(IngestionFailureKind.Permanent);
    }

    [Theory]
    [InlineData("fifo")]
    [InlineData("symlink")]
    [InlineData("socket")]
    public async Task Open_NonRegularFileSwappedInAfterStaging_FailsItsItemWithoutBlockingOrFollowing(string swap)
    {
        if (OperatingSystem.IsWindows())
            return;
        var fence = Fence();
        string target = Path.Combine(_root, "elsewhere.rom");
        File.Move(OriginalPath, target);
        using var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        if (swap == "fifo")
        {
            using var mkfifo = Process.Start("mkfifo", OriginalPath).ShouldNotBeNull();
            await mkfifo.WaitForExitAsync();
            mkfifo.ExitCode.ShouldBe(0);
        }
        else if (swap == "socket")
        {
            socket.Bind(new UnixDomainSocketEndPoint(OriginalPath));
        }
        else
        {
            File.CreateSymbolicLink(OriginalPath, target);
        }

        // A blocking open of a FIFO without a writer would never return.
        var error = await Should.ThrowAsync<InvalidDataException>(
            Task.Run(() => fence.Open(OriginalPath).Dispose()).WaitAsync(TimeSpan.FromSeconds(10)));

        error.Message.ShouldContain("not a regular file");
        IngestionFailure.Classify(error).ShouldBe(IngestionFailureKind.Permanent);
    }

    [Theory]
    [InlineData("ENXIO")]
    [InlineData("ENODEV")]
    [InlineData("EOPNOTSUPP")]
    public void OpenFailure_SocketOrDeviceWithoutADriver_IsNotARegularFile(string name)
    {
        // Linux and Darwin share ENXIO and ENODEV; EOPNOTSUPP differs.
        int error = name switch
        {
            "ENXIO" => 6,
            "ENODEV" => 19,
            _ => OperatingSystem.IsMacOS() ? 102 : 95
        };

        var failure = SourceFileIdentity.OpenFailure(error, OriginalPath);

        failure.ShouldBeOfType<InvalidDataException>().Message.ShouldContain("not a regular file");
        IngestionFailure.Classify(failure).ShouldBe(IngestionFailureKind.Permanent);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(13)]
    public void StatFailure_PermissionDenied_FailsTheItem(int error)
    {
        // EPERM and EACCES, as when a folder above the file loses search permission.
        var failure = SourceFileIdentity.StatFailure(error, OriginalPath);

        failure.ShouldBeOfType<UnauthorizedAccessException>();
        IngestionFailure.Classify(failure).ShouldBe(IngestionFailureKind.Permanent);
    }

    [Fact]
    public void Open_UnreadableFile_FailsItsItem()
    {
        if (OperatingSystem.IsWindows())
            return;
        var fence = Fence();
        File.SetUnixFileMode(OriginalPath, UnixFileMode.None);
        try
        {
            if (CanOpen(OriginalPath))
                return; // Permissions do not restrict this process, so no file can be unreadable.

            var unreadable = Should.Throw<UnauthorizedAccessException>(() => fence.Open(OriginalPath));
            IngestionFailure.Classify(unreadable).ShouldBe(IngestionFailureKind.Permanent);
        }
        finally
        {
            File.SetUnixFileMode(OriginalPath, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
    }

    private static bool CanOpen(string path)
    {
        try
        {
            File.OpenRead(path).Dispose();
            return true;
        }
        catch (UnauthorizedAccessException)
        {
            return false;
        }
    }

    private SourceFileFence Fence() => new(_root, SourceFileIdentity.Of(OriginalPath));

    /// <summary>Writes same-size bytes and restores the mtime, so only inode or change time can show it.</summary>
    private async Task ReplaceAsync(string replacement)
    {
        // Change time can be as coarse as a scheduler tick; let the clock move past the staged one.
        await Task.Delay(TimeSpan.FromMilliseconds(50));
        if (replacement == "in-place")
        {
            await using (var stream = new FileStream(OriginalPath, FileMode.Open, FileAccess.Write, FileShare.ReadWrite))
                await stream.WriteAsync(SameSize);
        }
        else
        {
            string next = OriginalPath + ".next";
            await File.WriteAllBytesAsync(next, SameSize);
            File.SetLastWriteTimeUtc(next, PreservedMtime);
            File.Move(next, OriginalPath, overwrite: true);
        }
        File.SetLastWriteTimeUtc(OriginalPath, PreservedMtime);
    }

    private static async Task<byte[]> ReadToEndAsync(Stream stream)
    {
        using var copy = new MemoryStream();
        await stream.CopyToAsync(copy);
        return copy.ToArray();
    }

    public void Dispose() => Directory.Delete(_root, recursive: true);
}
