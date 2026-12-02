using System.IO.Abstractions;
using System.IO.Compression;
using System.Net.Sockets;
using System.Runtime.Versioning;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Import.Commands.ImportFromPath;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Dat;
using Romd.Admin.Application.Source.Dat.Commands.IngestDat;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Commands.IngestRom;
using Romd.Admin.Application.Titles;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Application.Common.Security;
using Romd.Domain.Hashing;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Dat;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Jobs.Lifecycle;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Upload;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Infrastructure.Tests.Import;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

/// <summary>Copy-mode path imports copy only archives and read every other file in place.</summary>
public sealed partial class UploadCapacityRecoveryTests
{
    private static readonly byte[] OriginalRom = [1, 2, 3, 4, 5, 6, 7, 8];
    private static readonly DateTime PreservedMtime = new(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc);

    [Fact]
    public async Task PathImport_CopyMode_SourceChangesDuringCacheProof_IngestsReplacementOnRedelivery()
    {
        string source = Directory.CreateDirectory(Path.Combine(_root, "cache-race")).FullName;
        _options.AllowedImportPaths.Returns([source]);
        string file = Path.Combine(source, "game.rom");
        await File.WriteAllBytesAsync(file, OriginalRom);
        File.SetLastWriteTimeUtc(file, PreservedMtime);
        _clock.SetUtcNow(TimeProvider.System.GetUtcNow() + SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromSeconds(1));
        var original = PathImportFiles.ReadCacheIdentity(file, _clock);
        if (new DriveInfo(source).DriveFormat is "apfs" or "ext4")
            original.ShouldNotBeNull();
        if (original is null)
            return;
        var fingerprint = ImportSourceFingerprint.From(original.SizeBytes, original.LastWriteTimeUtc, original.Device,
            original.Inode, original.ChangeTimeNanoseconds, inodesAreStable: true).ShouldNotBeNull();
        var hash = Sha1.FromBytes(System.Security.Cryptography.SHA1.HashData(OriginalRom));
        byte[] replacement = [8, 7, 6, 5, 4, 3, 2, 1];

        var index = Substitute.For<IImportSourceIndex>();
        index.FindUnchangedAsync(Arg.Any<IReadOnlyCollection<ImportSourceProbe>>(), Arg.Any<CancellationToken>())
            .Returns(call => call.Arg<IReadOnlyCollection<ImportSourceProbe>>().Contains(new(file, fingerprint) { RequiresTracking = true })
                ? new Dictionary<string, ImportSourceMatch> { [file] = new([ImportSourceMember.LooseFile(12)], true, Guid.NewGuid()) }
                : new Dictionary<string, ImportSourceMatch>());
        index.LockLiveRomsStagedAsync(Arg.Any<int[]>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            call.Arg<int[]>().ShouldBe([12]);
            await File.WriteAllBytesAsync(file, replacement, call.Arg<CancellationToken>());
            File.SetLastWriteTimeUtc(file, original.LastWriteTimeUtc);
            _clock.SetUtcNow(TimeProvider.System.GetUtcNow() + SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromSeconds(1));
            return (IReadOnlyList<ImportSourceRom>)[new(12, hash)];
        });
        index.ReadArchiveOutcomeSizesStagedAsync(Arg.Any<IReadOnlyCollection<ImportSourceArchiveOutcome>>(), Arg.Any<CancellationToken>())
            .Returns(new Dictionary<ImportSourceArchiveOutcome, long>());
        var catalog = Substitute.For<IImportSourceCatalogMatchReader>();
        catalog.ReadIdentifiedAsync(Arg.Any<IReadOnlyCollection<Sha1>>(), Arg.Any<CancellationToken>())
            .Returns((IReadOnlySet<Sha1>)new HashSet<Sha1> { hash });
        void RegisterCache(IServiceCollection services) => services.AddSingleton(index).AddSingleton(catalog);

        int attempts = 0;
        _handler.HandleAsync(Arg.Any<IngestRomCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            using var bytes = new MemoryStream();
            await call.Arg<IngestRomCommand>().FileStream.CopyToAsync(bytes, call.Arg<CancellationToken>());
            bytes.ToArray().ShouldBe(replacement);
            ErrorOr<RomIngestResult> result = attempts++ == 0 ? RomPublicationErrors.RetryRequired()
                : Error.Validation("Library.UnidentifiedRom", "No match");
            return result;
        });

        var resolver = new ArchiveExtractorResolver([]);
        Guid id = await AcceptPathImportAsync(source, move: false, resolver);
        await using (var first = Host(configure: RegisterCache))
            await Runner(first, resolver).RunAsync(id, "cache-source-changed", default);

        await index.Received(1).LockLiveRomsStagedAsync(Arg.Any<int[]>(), Arg.Any<CancellationToken>());
        attempts.ShouldBe(1);
        await using (var observed = _database.CreateContext())
        {
            (await observed.JobItems.CountAsync()).ShouldBe(0);
            var job = await observed.Set<UploadJobEntity>().SingleAsync();
            job.Phase.ShouldBe("IngestingRoms");
            _clock.SetUtcNow(job.NextAttemptAtUtc.ShouldNotBeNull());
        }
        await using (var restart = Host(configure: RegisterCache))
            await Runner(restart, resolver).RunAsync(id, "cache-source-redelivered", default);

        attempts.ShouldBe(2);
        await using var verified = _database.CreateContext();
        var outcome = await verified.JobItems.SingleAsync();
        outcome.RomFileId.ShouldBeNull();
        outcome.Reason.ShouldNotBe(JobItemReason.UnchangedSource);
        (await verified.Set<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
    }

    [Fact]
    public async Task PathImport_CopyMode_WorkspaceHoldsOnlyArchivesAndOriginalsAreReadInPlace()
    {
        string source = Directory.CreateDirectory(Path.Combine(_root, "allowed", "copy-originals")).FullName;
        _options.AllowedImportPaths.Returns([Path.GetDirectoryName(source)!]);
        await File.WriteAllBytesAsync(Path.Combine(source, "a.rom"), [1]);
        Directory.CreateDirectory(Path.Combine(source, "game"));
        await File.WriteAllBytesAsync(Path.Combine(source, "game", "c.rom"), [3]);
        // Named like the source folder game/, so it must extract into game.extracted.
        using (var zip = ZipFile.Open(Path.Combine(source, "game.zip"), ZipArchiveMode.Create))
        using (var member = zip.CreateEntry("inner.rom").Open())
            member.Write([4]);
        var resolver = new ArchiveExtractorResolver([new ZipArchiveExtractor()]);
        string[]? workspaceAtIngest = null;
        var read = new Dictionary<string, byte[]>();
        _handler.HandleAsync(Arg.Any<IngestRomCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var command = call.Arg<IngestRomCommand>();
            using var copy = new MemoryStream();
            await command.FileStream.CopyToAsync(copy, call.Arg<CancellationToken>());
            read[command.UploadItem!.RelativePath] = copy.ToArray();
            workspaceAtIngest ??= Directory.GetFiles(WorkspaceOf(command.UploadItem.JobId), "*", SearchOption.AllDirectories)
                .Select(path => ImportManifest.NormalizeRelativePath(Path.GetRelativePath(WorkspaceOf(command.UploadItem.JobId), path)))
                .ToArray();
            return (ErrorOr<RomIngestResult>)Error.Validation("Library.UnidentifiedRom", "No match");
        });

        Guid id = await AcceptPathImportAsync(source, move: false, resolver);
        await using (var host = Host(configure: AddMoveCleanup))
            await Runner(host, resolver).RunAsync(id, "copy-in-place", default);

        workspaceAtIngest.ShouldBe(["game.extracted/inner.rom"]);
        read.Keys.Select(ImportManifest.NormalizeRelativePath)
            .ShouldBe(["a.rom", "game/c.rom", "game.extracted/inner.rom"], ignoreOrder: true);
        read[Path.Combine("game", "c.rom")].ShouldBe(new byte[] { 3 });
        await using (var observed = _database.CreateContext())
        {
            (await observed.Jobs.OfType<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
            (await observed.JobItems.Select(item => item.FileName).ToListAsync()).Select(ImportManifest.NormalizeRelativePath)
                .ShouldBe(["a.rom", "game/c.rom", "game.extracted/inner.rom"], ignoreOrder: true);
        }
        File.Exists(Path.Combine(source, "a.rom")).ShouldBeTrue();
        File.Exists(Path.Combine(source, "game", "c.rom")).ShouldBeTrue();
        File.Exists(Path.Combine(source, "game.zip")).ShouldBeTrue();
    }

    [Theory]
    [InlineData("in-place", "sequential")]
    [InlineData("in-place", "seekable")]
    [InlineData("rename", "sequential")]
    [InlineData("rename", "seekable")]
    public async Task PathImport_CopyMode_SameSizeReplacementDuringIngest_FailsItsItemWithoutPublishing(
        string replacement, string reader)
    {
        string source = Directory.CreateDirectory(Path.Combine(_root, "allowed", "changing-originals")).FullName;
        _options.AllowedImportPaths.Returns([Path.GetDirectoryName(source)!]);
        string changing = Path.Combine(source, "a.rom");
        await File.WriteAllBytesAsync(changing, OriginalRom);
        File.SetLastWriteTimeUtc(changing, PreservedMtime);
        await File.WriteAllBytesAsync(Path.Combine(source, "z.rom"), [2]);
        if (SourceFileIdentity.Of(changing).Inode is null)
            return; // Only size and mtime are reported here, and they are preserved by design.
        bool published = false;
        _handler.HandleAsync(Arg.Any<IngestRomCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var command = call.Arg<IngestRomCommand>();
            var stream = command.FileStream;
            if (command.OriginalFilename == "a.rom")
            {
                // A seekable reader (CUE intake) finishes one pass before it rewinds.
                if (reader == "seekable")
                    await stream.CopyToAsync(Stream.Null);
                else
                    (await stream.ReadAsync(new byte[2])).ShouldBe(2);
                await ReplaceWithSameSizeAsync(changing, replacement);
                if (reader == "seekable")
                    stream.Position = 0;
            }
            await stream.CopyToAsync(Stream.Null);
            published |= command.OriginalFilename == "a.rom";
            return (ErrorOr<RomIngestResult>)Error.Validation("Library.UnidentifiedRom", "No match");
        });

        Guid id = await AcceptPathImportAsync(source, move: false, Substitute.For<Romd.Admin.Application.Ingestion.Extraction.IArchiveExtractorResolver>());
        await using (var host = Host(configure: AddMoveCleanup))
            await Runner(host).RunAsync(id, "changed-original", default);

        published.ShouldBeFalse();
        await using var observed = _database.CreateContext();
        var job = await observed.Jobs.OfType<UploadJobEntity>().SingleAsync();
        job.Phase.ShouldBe("CompletedWithErrors");
        job.RomsProcessed.ShouldBe(2);
        var failed = await observed.JobItems.SingleAsync(item => item.FileName == "a.rom");
        ((JobItemOutcome)failed.Outcome).ShouldBe(JobItemOutcome.Failed);
        failed.Error.ShouldNotBeNull().ShouldContain("changed while it was being read");
        failed.RomFileId.ShouldBeNull();
        ((JobItemOutcome)(await observed.JobItems.SingleAsync(item => item.FileName == "z.rom")).Outcome)
            .ShouldBe(JobItemOutcome.Rejected);
        (await File.ReadAllBytesAsync(changing)).Length.ShouldBe(OriginalRom.Length);
    }

    [Fact]
    public async Task PathImport_CopyMode_OriginalsChangedBeforeRedelivery_FailOnlyTheirItems()
    {
        // Classification is recorded at staging. Redelivery never re-reads originals to classify,
        // so a DAT removed after ingestion still matches its outcome and a changed ROM fails alone.
        string source = Directory.CreateDirectory(Path.Combine(_root, "allowed", "redelivered-originals")).FullName;
        _options.AllowedImportPaths.Returns([Path.GetDirectoryName(source)!]);
        await File.WriteAllTextAsync(Path.Combine(source, "a.dat"), "<?xml version=\"1.0\"?><datafile></datafile>");
        await File.WriteAllBytesAsync(Path.Combine(source, "b.rom"), [1]);
        await File.WriteAllBytesAsync(Path.Combine(source, "c.rom"), [2, 2]);
        await File.WriteAllBytesAsync(Path.Combine(source, "d.rom"), [3, 3]);
        var resolver = Substitute.For<Romd.Admin.Application.Ingestion.Extraction.IArchiveExtractorResolver>();
        var classifier = new FileClassifier(resolver);
        Guid id = await AcceptPathImportAsync(source, move: false, resolver);
        _datHandler.HandleAsync(Arg.Any<IngestDatCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var command = call.Arg<IngestDatCommand>();
            await using (var db = _database.CreateContext())
            {
                db.JobItems.Add(JobItemEntity.FromDomain(JobItem.ForDat(id, command.UploadItem!.RelativePath, 1, success: true,
                    routed: false, platformId: null, datFileId: null, gameCount: 0, error: null, _clock.GetUtcNow()).WithUploadIdentity()));
                await db.SaveChangesAsync();
            }
            return (ErrorOr<DatIngestResult>)new DatIngestResult
            {
                DatFile = DatFile.CreateNew("Fixture", "Fixture", DatType.NoIntro, command.OriginalFilename, 1, _clock.GetUtcNow()),
                Warnings = []
            };
        });
        bool pressure = true;
        _handler.HandleAsync(Arg.Any<IngestRomCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var command = call.Arg<IngestRomCommand>();
            await command.FileStream.CopyToAsync(Stream.Null, call.Arg<CancellationToken>());
            _attempts.Add(command.OriginalFilename);
            return pressure
                ? (ErrorOr<RomIngestResult>)RomPublicationErrors.RetryRequired()
                : Error.Validation("Library.UnidentifiedRom", "No match");
        });
        await using (var host = Host())
            await Runner(host, resolver, classifier: classifier).RunAsync(id, "before-redelivery", default);
        await using (var db = _database.CreateContext())
        {
            var row = await db.Set<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("IngestingRoms");
            (await db.JobItems.Select(item => item.FileName).ToListAsync()).ShouldBe(["a.dat"]);
            _clock.SetUtcNow(row.NextAttemptAtUtc.ShouldNotBeNull());
        }

        File.Delete(Path.Combine(source, "a.dat"));
        await File.WriteAllBytesAsync(Path.Combine(source, "c.rom"), []);
        await File.WriteAllBytesAsync(Path.Combine(source, "d.rom"), [0x50, 0x4B, 0x03, 0x04]);
        pressure = false;
        _attempts.Clear();
        await using (var host = Host())
            await Runner(host, resolver, classifier: classifier).RunAsync(id, "redelivered", default);

        _attempts.ShouldBe(["b.rom"]);
        await using var observed = _database.CreateContext();
        (await observed.Set<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("CompletedWithErrors");
        var items = await observed.JobItems.ToDictionaryAsync(item => item.FileName);
        items.Keys.ShouldBe(["a.dat", "b.rom", "c.rom", "d.rom"], ignoreOrder: true);
        ((JobItemOutcome)items["b.rom"].Outcome).ShouldBe(JobItemOutcome.Rejected);
        foreach (string changed in new[] { "c.rom", "d.rom" })
        {
            ((JobItemOutcome)items[changed].Outcome).ShouldBe(JobItemOutcome.Failed);
            items[changed].Error.ShouldNotBeNull().ShouldContain("changed after it was staged");
            items[changed].RomFileId.ShouldBeNull();
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PathImport_CopyMode_UnmountedImportRoot_DefersThenCompletesAfterRemount(bool leavesEmptyMountPoint)
    {
        string allowed = Directory.CreateDirectory(Path.Combine(_root, "allowed")).FullName;
        string source = Directory.CreateDirectory(Path.Combine(allowed, "nas")).FullName;
        await File.WriteAllBytesAsync(Path.Combine(source, "a.rom"), [1]);
        await File.WriteAllBytesAsync(Path.Combine(source, "z.rom"), [2]);
        var job = UploadJob.Create("nas/", createdAt: _clock.GetUtcNow());
        job.SetMaxParallelRoms(1);
        job.SetImportSource(source, move: false);
        Directory.CreateDirectory(Workspace(job));
        await using (var db = _database.CreateContext())
        await using (var acceptance = await new EfUnitOfWork(db).BeginTransactionAsync())
        {
            await new UploadJobRepository(db, _clock).AddStagedAsync(job);
            await acceptance.CommitAsync();
        }
        CompleteWorkerCopy(job);
        await using (var db = _database.CreateContext())
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
        await ImportManifest.WriteAsync(ImportManifest.PathFor(_root, job.Id), new(ImportManifest.CurrentVersion, allowed, "nas",
            false, new[] { "a.rom", "z.rom" }.Select(name => SourceEntry(allowed, "nas/" + name, name)).ToList()), default);
        string unmounted = source + ".unmounted";
        Directory.Move(source, unmounted);
        if (leavesEmptyMountPoint)
            Directory.CreateDirectory(source);

        await using (var host = Host())
            await Runner(host).RunAsync(job.Id, "unmounted", default);

        DateTimeOffset due;
        await using (var db = _database.CreateContext())
        {
            var row = await db.Set<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("Classifying");
            row.GetErrors().ShouldBeEmpty();
            row.NextAttemptAtUtc.ShouldNotBeNull();
            due = row.NextAttemptAtUtc.Value;
            (await db.JobItems.CountAsync()).ShouldBe(0);
        }
        _attempts.ShouldBeEmpty();

        if (leavesEmptyMountPoint)
            Directory.Delete(source);
        Directory.Move(unmounted, source);
        _clock.SetUtcNow(due);
        await using (var host = Host())
            await Runner(host).RunAsync(job.Id, "remounted", default);

        await using (var db = _database.CreateContext())
        {
            (await db.Set<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
            (await db.JobItems.Select(item => item.FileName).ToListAsync()).ShouldBe(["a.rom", "z.rom"], ignoreOrder: true);
        }
        _attempts.ShouldBe(["a.rom", "z.rom"], ignoreOrder: true);
    }

    [Theory]
    [InlineData("empty")]
    [InlineData("parent-device")]
    public async Task PathImport_CopyMode_ImportRootUnmountedMidIngest_DefersThenCompletesAfterRemount(string mountPoint)
    {
        // parent-device: staged while the share had its own device; unmounted, the mount point
        // shows the parent's device and whatever lies under it.
        bool parentDevice = mountPoint == "parent-device";
        var (job, source) = await StagedInPlaceAsync(parentDevice, ("a.rom", [1], FileType.Rom), ("z.rom", [2], FileType.Rom));
        if (parentDevice && SourceFileIdentity.DeviceOf(source) is null)
            return; // No device is reported here, so a mount point cannot be told apart.
        string unmounted = source + ".unmounted";
        _handler.HandleAsync(Arg.Any<IngestRomCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var command = call.Arg<IngestRomCommand>();
            await command.FileStream.CopyToAsync(Stream.Null, call.Arg<CancellationToken>());
            _attempts.Add(command.OriginalFilename);
            if (command.OriginalFilename == "a.rom" && !Directory.Exists(unmounted))
            {
                Directory.Move(source, unmounted);
                Directory.CreateDirectory(source);
                if (parentDevice)
                    await File.WriteAllTextAsync(Path.Combine(source, "underneath.txt"), "not the share");
            }
            return (ErrorOr<RomIngestResult>)Error.Validation("Library.UnidentifiedRom", "No match");
        });

        await using (var host = Host())
            await Runner(host).RunAsync(job.Id, "unmounted-mid-ingest", default);

        _attempts.ShouldBe(["a.rom"]);
        await using (var db = _database.CreateContext())
        {
            var row = await db.Set<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("IngestingRoms");
            row.GetErrors().ShouldBeEmpty();
            _clock.SetUtcNow(row.NextAttemptAtUtc.ShouldNotBeNull());
            var item = await db.JobItems.SingleAsync();
            item.FileName.ShouldBe("a.rom");
            ((JobItemOutcome)item.Outcome).ShouldBe(JobItemOutcome.Rejected);
        }

        Directory.Delete(source, recursive: true);
        Directory.Move(unmounted, source);
        await using (var host = Host())
            await Runner(host).RunAsync(job.Id, "remounted", default);

        _attempts.ShouldBe(["a.rom", "z.rom"]);
        await using var observed = _database.CreateContext();
        (await observed.Set<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
        (await observed.JobItems.Select(item => (JobItemOutcome)item.Outcome).ToListAsync())
            .ShouldBe([JobItemOutcome.Rejected, JobItemOutcome.Rejected]);
    }

    [Fact]
    public async Task PathImport_CopyMode_ImportFolderGoneBeforeTheFirstOriginalIsRecorded_DefersThenCompletesAfterRemount()
    {
        string source = Directory.CreateDirectory(Path.Combine(_root, "allowed", "nas")).FullName;
        _options.AllowedImportPaths.Returns([Path.GetDirectoryName(source)!]);
        if (SourceFileIdentity.DirectoryOf(source).Device is null)
            return; // Staging measures no folder here, so it cannot find the folder gone.
        await File.WriteAllBytesAsync(Path.Combine(source, "a.rom"), [1]);
        await File.WriteAllBytesAsync(Path.Combine(source, "z.rom"), [2]);
        Guid id = await AcceptPathImportAsync(source, move: false,
            Substitute.For<Romd.Admin.Application.Ingestion.Extraction.IArchiveExtractorResolver>());
        string unmounted = source + ".unmounted";
        bool unmount = true;

        // The first original passed its checks; the folder goes before staging measures it.
        SourceRootIdentity UnmountOnce(SourceRootIdentity root)
        {
            if (!unmount)
                return root;
            unmount = false;
            Directory.Move(source, unmounted);
            return SourceFileIdentity.DirectoryOf(source);
        }

        await using (var host = Host())
            await Runner(host, measuredRoot: UnmountOnce).RunAsync(id, "unmounted-at-staging", default);

        _attempts.ShouldBeEmpty();
        await using (var db = _database.CreateContext())
        {
            var row = await db.Set<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("Copying");
            row.GetErrors().ShouldBeEmpty();
            row.LastDeferralError.ShouldBe("The import source folder is not available.");
            _clock.SetUtcNow(row.NextAttemptAtUtc.ShouldNotBeNull());
            (await db.JobItems.CountAsync()).ShouldBe(0);
        }

        Directory.Move(unmounted, source);
        await using (var host = Host())
            await Runner(host, measuredRoot: UnmountOnce).RunAsync(id, "remounted", default);

        _attempts.ShouldBe(["a.rom", "z.rom"], ignoreOrder: true);
        await using var observed = _database.CreateContext();
        (await observed.Set<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
    }

    [Fact]
    public async Task PathImport_CopyMode_UnreadableOriginalAtStaging_RecordsIssueAndIngestsSiblings()
    {
        string source = Directory.CreateDirectory(Path.Combine(_root, "allowed", "unreadable-originals")).FullName;
        _options.AllowedImportPaths.Returns([Path.GetDirectoryName(source)!]);
        string unreadable = Path.Combine(source, "a.rom");
        await File.WriteAllBytesAsync(unreadable, [1]);
        await File.WriteAllBytesAsync(Path.Combine(source, "z.rom"), [2]);
        if (OperatingSystem.IsWindows() || !TryMakeUnreadable(unreadable))
            return; // Permissions do not restrict this process, so no file can be unreadable.
        try
        {
            Guid id = await AcceptPathImportAsync(source, move: false,
                Substitute.For<Romd.Admin.Application.Ingestion.Extraction.IArchiveExtractorResolver>());
            await using (var host = Host(configure: AddMoveCleanup))
                await Runner(host).RunAsync(id, "unreadable-at-staging", default);
        }
        finally
        {
            File.SetUnixFileMode(unreadable, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }

        _attempts.ShouldBe(["z.rom"]);
        await using var observed = _database.CreateContext();
        var job = await observed.Jobs.OfType<UploadJobEntity>().SingleAsync();
        job.Phase.ShouldBe("CompletedWithErrors");
        job.RomsDiscovered.ShouldBe(1);
        job.GetErrors().ShouldHaveSingleItem().Message.ShouldContain("Failed to read the source file");
        (await observed.JobItems.Select(item => item.FileName).ToListAsync()).ShouldBe(["z.rom"]);
        (await File.ReadAllBytesAsync(unreadable)).ShouldBe(new byte[] { 1 });
    }

    [Fact]
    public async Task PathImport_CopyMode_OriginalUnreadableAfterStaging_FailsOnlyItsItem()
    {
        string allowed = Directory.CreateDirectory(Path.Combine(_root, "allowed")).FullName;
        string source = Directory.CreateDirectory(Path.Combine(allowed, "nas")).FullName;
        string unreadable = Path.Combine(source, "a.rom");
        await File.WriteAllBytesAsync(unreadable, [1]);
        await File.WriteAllBytesAsync(Path.Combine(source, "z.rom"), [2]);
        var job = UploadJob.Create("nas/", createdAt: _clock.GetUtcNow());
        job.SetMaxParallelRoms(1);
        job.SetImportSource(source, move: false);
        Directory.CreateDirectory(Workspace(job));
        await using (var db = _database.CreateContext())
        await using (var acceptance = await new EfUnitOfWork(db).BeginTransactionAsync())
        {
            await new UploadJobRepository(db, _clock).AddStagedAsync(job);
            await acceptance.CommitAsync();
        }
        CompleteWorkerCopy(job);
        await using (var db = _database.CreateContext())
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
        await ImportManifest.WriteAsync(ImportManifest.PathFor(_root, job.Id), new(ImportManifest.CurrentVersion, allowed, "nas",
            false, new[] { "a.rom", "z.rom" }.Select(name => SourceEntry(allowed, "nas/" + name, name)).ToList()), default);
        if (OperatingSystem.IsWindows() || !TryMakeUnreadable(unreadable))
            return; // Permissions do not restrict this process, so no file can be unreadable.
        try
        {
            await using var host = Host();
            await Runner(host).RunAsync(job.Id, "unreadable-after-staging", default);
        }
        finally
        {
            File.SetUnixFileMode(unreadable, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }

        _attempts.ShouldBe(["z.rom"]);
        await using var observed = _database.CreateContext();
        var row = await observed.Set<UploadJobEntity>().SingleAsync();
        row.Phase.ShouldBe("CompletedWithErrors");
        row.RomsProcessed.ShouldBe(2);
        var failed = await observed.JobItems.SingleAsync(item => item.FileName == "a.rom");
        ((JobItemOutcome)failed.Outcome).ShouldBe(JobItemOutcome.Failed);
        failed.Error.ShouldNotBeNull().ShouldContain("not readable");
        failed.RomFileId.ShouldBeNull();
        ((JobItemOutcome)(await observed.JobItems.SingleAsync(item => item.FileName == "z.rom")).Outcome)
            .ShouldBe(JobItemOutcome.Rejected);
        (await File.ReadAllBytesAsync(unreadable)).ShouldBe(new byte[] { 1 });
    }

    [Fact]
    public async Task PathImport_CopyMode_SocketSwappedInAfterStaging_FailsOnlyItsItem()
    {
        if (OperatingSystem.IsWindows())
            return;
        var (job, source) = await StagedInPlaceAsync(false, ("a.rom", [1], FileType.Rom), ("z.rom", [2], FileType.Rom));
        string swapped = Path.Combine(source, "a.rom");
        File.Delete(swapped);
        // Opening a Unix socket fails with ENXIO on Linux and EOPNOTSUPP on macOS.
        using var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        socket.Bind(new UnixDomainSocketEndPoint(swapped));

        await using (var host = Host())
            await Runner(host).RunAsync(job.Id, "socket-after-staging", default);

        _attempts.ShouldBe(["z.rom"]);
        await using var observed = _database.CreateContext();
        var row = await observed.Set<UploadJobEntity>().SingleAsync();
        row.Phase.ShouldBe("CompletedWithErrors");
        row.NextAttemptAtUtc.ShouldBeNull();
        var failed = await observed.JobItems.SingleAsync(item => item.FileName == "a.rom");
        ((JobItemOutcome)failed.Outcome).ShouldBe(JobItemOutcome.Failed);
        failed.Error.ShouldNotBeNull().ShouldContain("not a regular file");
    }

    [Theory]
    [InlineData("subfolder-mid-read")]
    [InlineData("import-folder-parent")]
    public async Task PathImport_CopyMode_FolderLosesSearchPermission_FailsOnlyTheItemsUnderIt(string folder)
    {
        // A folder that loses search permission (EACCES on every lookup through it) denies access
        // to the originals under it. That fails those items; it is neither a change nor an outage.
        if (OperatingSystem.IsWindows())
            return;
        var (job, source) = await StagedInPlaceAsync(false, ("sub/a.rom", [1], FileType.Rom), ("z.rom", [2], FileType.Rom));
        string denied = folder == "subfolder-mid-read" ? Path.Combine(source, "sub") : Path.GetDirectoryName(source)!;
        if (!TryRemoveSearchPermission(denied, Path.Combine(source, "sub", "a.rom")))
            return; // Permissions do not restrict this process, so no folder can deny it.
        if (folder == "subfolder-mid-read")
        {
            // The original is open when its folder is locked, so the re-check at the end is denied.
            _handler.HandleAsync(Arg.Any<IngestRomCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
            {
                var command = call.Arg<IngestRomCommand>();
                _attempts.Add(command.OriginalFilename);
                if (!OperatingSystem.IsWindows() && command.OriginalFilename == "a.rom")
                    File.SetUnixFileMode(denied, UnixFileMode.None);
                await command.FileStream.CopyToAsync(Stream.Null, call.Arg<CancellationToken>());
                return (ErrorOr<RomIngestResult>)Error.Validation("Library.UnidentifiedRom", "No match");
            });
        }
        else
        {
            File.SetUnixFileMode(denied, UnixFileMode.None);
        }
        try
        {
            await using var host = Host();
            await Runner(host).RunAsync(job.Id, "search-permission-lost", default);
        }
        finally
        {
            File.SetUnixFileMode(denied, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        await using var observed = _database.CreateContext();
        var row = await observed.Set<UploadJobEntity>().SingleAsync();
        row.NextAttemptAtUtc.ShouldBeNull();
        var items = await observed.JobItems.ToListAsync();
        var failed = items.Single(item => ImportManifest.NormalizeRelativePath(item.FileName) == "sub/a.rom");
        ((JobItemOutcome)failed.Outcome).ShouldBe(JobItemOutcome.Failed);
        failed.Error.ShouldNotBeNull().ShouldContain("denied");
        var sibling = items.Single(item => item.FileName == "z.rom");
        if (folder == "subfolder-mid-read")
        {
            row.Phase.ShouldBe("CompletedWithErrors");
            ((JobItemOutcome)sibling.Outcome).ShouldBe(JobItemOutcome.Rejected);
        }
        else
        {
            // Every original is under the locked parent, so every item fails.
            ((JobItemOutcome)sibling.Outcome).ShouldBe(JobItemOutcome.Failed);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PathImport_CopyMode_EveryRemainingOriginalMissing_DefersOnlyWhenTheRootMovedDevice(bool remounted)
    {
        var (job, source) = await StagedInPlaceAsync(remounted, ("a.rom", [1], FileType.Rom), ("z.rom", [2], FileType.Rom));
        if (remounted && SourceFileIdentity.DeviceOf(source) is null)
            return; // No device is reported here, so a remount cannot be told apart.
        File.Delete(Path.Combine(source, "a.rom"));
        File.Delete(Path.Combine(source, "z.rom"));
        await File.WriteAllTextAsync(Path.Combine(source, "notes.txt"), "not part of the import");

        await using (var host = Host())
            await Runner(host).RunAsync(job.Id, "originals-missing", default);

        _attempts.ShouldBeEmpty();
        await using var observed = _database.CreateContext();
        var row = await observed.Set<UploadJobEntity>().SingleAsync();
        if (remounted)
        {
            // The parent's device instead of the staged one, with none of the originals, is a share
            // that is not mounted yet.
            row.Phase.ShouldBe("Classifying");
            row.NextAttemptAtUtc.ShouldNotBeNull();
            (await observed.JobItems.CountAsync()).ShouldBe(0);
            return;
        }
        row.NextAttemptAtUtc.ShouldBeNull();
        (await observed.JobItems.Select(item => (JobItemOutcome)item.Outcome).ToListAsync())
            .ShouldBe([JobItemOutcome.Failed, JobItemOutcome.Failed]);
    }

    [Theory]
    [InlineData("deleted")]
    [InlineData("unmounted")]
    [InlineData("empty-mount-point")]
    public async Task PathImport_CopyMode_SoleOriginalGoneBeforeRedelivery_FailsItsItemUnlessTheFolderIsUnmounted(string change)
    {
        // Deleting the only original leaves the staged folder itself, now empty. An unmounted share
        // leaves no folder, or an empty mount point that is another directory.
        string source = Directory.CreateDirectory(Path.Combine(_root, "allowed", "sole-original")).FullName;
        _options.AllowedImportPaths.Returns([Path.GetDirectoryName(source)!]);
        string original = Path.Combine(source, "a.rom");
        await File.WriteAllBytesAsync(original, [1]);
        var resolver = Substitute.For<Romd.Admin.Application.Ingestion.Extraction.IArchiveExtractorResolver>();
        bool pressure = true;
        _handler.HandleAsync(Arg.Any<IngestRomCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var command = call.Arg<IngestRomCommand>();
            await command.FileStream.CopyToAsync(Stream.Null, call.Arg<CancellationToken>());
            _attempts.Add(command.OriginalFilename);
            return pressure
                ? (ErrorOr<RomIngestResult>)RomPublicationErrors.RetryRequired()
                : Error.Validation("Library.UnidentifiedRom", "No match");
        });
        Guid id = await AcceptPathImportAsync(source, move: false, resolver);
        await using (var host = Host())
            await Runner(host, resolver).RunAsync(id, "staged", default);
        await DeferredWithoutItemsAsync();

        string unmounted = source + ".unmounted";
        if (change == "deleted")
            File.Delete(original);
        else
            Directory.Move(source, unmounted);
        if (change == "empty-mount-point")
            Directory.CreateDirectory(source);
        pressure = false;
        _attempts.Clear();
        await using (var host = Host())
            await Runner(host, resolver).RunAsync(id, "original-gone", default);

        _attempts.ShouldBeEmpty();
        if (change == "deleted")
        {
            await using var failed = _database.CreateContext();
            var row = await failed.Set<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("CompletedWithErrors");
            row.NextAttemptAtUtc.ShouldBeNull();
            var item = await failed.JobItems.SingleAsync();
            item.FileName.ShouldBe("a.rom");
            ((JobItemOutcome)item.Outcome).ShouldBe(JobItemOutcome.Failed);
            item.RomFileId.ShouldBeNull();
            return;
        }
        await DeferredWithoutItemsAsync();

        if (change == "empty-mount-point")
            Directory.Delete(source);
        Directory.Move(unmounted, source);
        await using (var host = Host())
            await Runner(host, resolver).RunAsync(id, "remounted", default);

        _attempts.ShouldBe(["a.rom"]);
        await using var observed = _database.CreateContext();
        (await observed.Set<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
        ((JobItemOutcome)(await observed.JobItems.SingleAsync()).Outcome).ShouldBe(JobItemOutcome.Rejected);

        async Task DeferredWithoutItemsAsync()
        {
            await using var db = _database.CreateContext();
            var row = await db.Set<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("IngestingRoms");
            row.GetErrors().ShouldBeEmpty();
            (await db.JobItems.CountAsync()).ShouldBe(0);
            _clock.SetUtcNow(row.NextAttemptAtUtc.ShouldNotBeNull());
        }
    }

    [Theory]
    [InlineData("fifo")]
    [InlineData("regular-file")]
    public async Task PathImport_CopyMode_OriginalSwappedBetweenCheckAndOpen_IsRefusedWithoutBlockingOrClassifying(string replacement)
    {
        if (OperatingSystem.IsWindows())
            return;
        string source = Directory.CreateDirectory(Path.Combine(_root, "allowed", "swapped-originals")).FullName;
        _options.AllowedImportPaths.Returns([Path.GetDirectoryName(source)!]);
        string swapped = Path.Combine(source, "a.rom");
        string aside = Path.Combine(_root, "a.rom.aside");
        await File.WriteAllBytesAsync(swapped, [1]);
        await File.WriteAllBytesAsync(Path.Combine(source, "z.rom"), [2]);
        var classifier = Substitute.For<IFileClassifier>();
        classifier.ClassifyAsync(Arg.Any<Stream>(), Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns(new FileClassification(FileType.Rom, null, 1));
        // After staging checks a.rom and before it opens it, the path becomes a FIFO without a
        // writer, which a pathname open would block on, or another regular file.
        void SwapAfterCheck(string path)
        {
            if (Path.GetFileName(path) != "a.rom")
                return;
            File.Move(swapped, aside);
            if (replacement == "regular-file")
            {
                File.WriteAllBytes(swapped, [3]);
                return;
            }
            using var mkfifo = System.Diagnostics.Process.Start("mkfifo", swapped).ShouldNotBeNull();
            mkfifo.WaitForExit();
            mkfifo.ExitCode.ShouldBe(0);
        }
        Guid id = await AcceptPathImportAsync(source, move: false,
            Substitute.For<Romd.Admin.Application.Ingestion.Extraction.IArchiveExtractorResolver>());

        await using (var host = Host())
            await Runner(host, classifier: classifier, beforeSourceOpen: SwapAfterCheck)
                .RunAsync(id, "swapped-after-check", default).WaitAsync(TimeSpan.FromSeconds(10));

        await classifier.DidNotReceive().ClassifyAsync(Arg.Any<Stream>(), "a.rom", Arg.Any<CancellationToken>());
        _attempts.ShouldBe(["z.rom"]);
        await using var observed = _database.CreateContext();
        var job = await observed.Jobs.OfType<UploadJobEntity>().SingleAsync();
        job.Phase.ShouldBe("CompletedWithErrors");
        job.RomsDiscovered.ShouldBe(1);
        var error = job.GetErrors().ShouldHaveSingleItem();
        error.Item.ShouldEndWith("a.rom");
        error.Message.ShouldContain("Failed to read the source file");
        (await observed.JobItems.Select(item => item.FileName).ToListAsync()).ShouldBe(["z.rom"]);
        (await File.ReadAllBytesAsync(aside)).ShouldBe(new byte[] { 1 });
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PathImport_MixedSelection_ChargesTheEntryBudgetOnlyForStagedFiles(bool move)
    {
        // A three-entry zip needs five workspace entries (itself, its folder and its entries). The
        // folder roms/ and its three ROMs add four more only when move mode copies them.
        string source = Directory.CreateDirectory(Path.Combine(_root, "allowed", "mixed-originals")).FullName;
        _options.AllowedImportPaths.Returns([Path.GetDirectoryName(source)!]);
        Directory.CreateDirectory(Path.Combine(source, "roms"));
        foreach (string name in new[] { "r1.rom", "r2.rom", "r3.rom" })
            await File.WriteAllBytesAsync(Path.Combine(source, "roms", name), [1]);
        ImportEntryBudgetCheckTests.WriteZip(Path.Combine(source, "game.zip"), 3);
        var limits = new ArchiveExtractionLimits { MaxTotalEntries = 6 };
        var resolver = new ArchiveExtractorResolver([new ZipArchiveExtractor()]);

        var accepted = await TryAcceptPathImportAsync(source, move, resolver, limits);

        if (move)
        {
            accepted.FirstError.Code.ShouldBe("Import.ExtractionBudgetInsufficient");
            accepted.FirstError.Description.ShouldContain("needs at least 9 workspace entries");
            await using var rejected = _database.CreateContext();
            (await rejected.Jobs.CountAsync()).ShouldBe(0);
            return;
        }
        accepted.IsError.ShouldBeFalse();
        await using (var host = Host(configure: AddMoveCleanup))
            await Runner(host, resolver, extractionLimits: limits).RunAsync(accepted.Value, "mixed-entry-budget", default);

        _attempts.ShouldBe(["game-0.rom", "game-1.rom", "game-2.rom", "r1.rom", "r2.rom", "r3.rom"], ignoreOrder: true);
        await using var observed = _database.CreateContext();
        (await observed.Jobs.OfType<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
        File.Exists(Path.Combine(source, "game.zip")).ShouldBeTrue();
        File.Exists(Path.Combine(source, "roms", "r1.rom")).ShouldBeTrue();
    }

    [Fact]
    public async Task PathImport_CopyMode_UnsupportedArchiveGoneBeforeIngest_FailsOnlyItsItem()
    {
        var (job, source) = await StagedInPlaceAsync(false, ("a.rom", [1], FileType.Rom), ("game.rar", [2, 2], FileType.Archive));
        File.Delete(Path.Combine(source, "game.rar"));

        await using (var host = Host())
            await Runner(host).RunAsync(job.Id, "unsupported-archive-gone", default);

        _attempts.ShouldBe(["a.rom"]);
        await using var observed = _database.CreateContext();
        (await observed.Set<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("CompletedWithErrors");
        var archive = await observed.JobItems.SingleAsync(item => item.FileName == "game.rar");
        ((JobItemOutcome)archive.Outcome).ShouldBe(JobItemOutcome.Failed);
        archive.Reason.ShouldBe(JobItemReason.UnsupportedArchive);
        archive.SizeBytes.ShouldBe(2);
    }

    /// <summary>
    ///     A copy-mode job past staging: every file is read in place from allowed/nas with the
    ///     identity and classification its manifest records. A remounted root is now on another
    ///     device than the one staging recorded: its parent's, as an unmounted share's mount point is.
    /// </summary>
    private async Task<(UploadJob Job, string Source)> StagedInPlaceAsync(
        bool remounted, params (string Name, byte[] Bytes, FileType Type)[] files)
    {
        string allowed = Directory.CreateDirectory(Path.Combine(_root, "allowed")).FullName;
        string source = Directory.CreateDirectory(Path.Combine(allowed, "nas")).FullName;
        foreach (var (name, bytes, _) in files)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.Combine(source, name))!);
            await File.WriteAllBytesAsync(Path.Combine(source, name), bytes);
        }
        var job = UploadJob.Create("nas/", createdAt: _clock.GetUtcNow());
        job.SetMaxParallelRoms(1);
        job.SetImportSource(source, move: false);
        Directory.CreateDirectory(Workspace(job));
        await using (var db = _database.CreateContext())
        await using (var acceptance = await new EfUnitOfWork(db).BeginTransactionAsync())
        {
            await new UploadJobRepository(db, _clock).AddStagedAsync(job);
            await acceptance.CommitAsync();
        }
        CompleteWorkerCopy(job);
        await using (var db = _database.CreateContext())
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
        var root = SourceFileIdentity.DirectoryOf(source);
        await ImportManifest.WriteAsync(ImportManifest.PathFor(_root, job.Id), new(ImportManifest.CurrentVersion, allowed, "nas",
            false, files.Select(file => SourceEntry(allowed, "nas/" + file.Name, file.Name, file.Type)).ToList())
        {
            StagedRoot = remounted ? root with { Device = root.Device + 1 } : root
        }, default);
        return (job, source);
    }

    /// <summary>Removes every permission; false where that leaves the file readable (root).</summary>
    [UnsupportedOSPlatform("windows")]
    private static bool TryMakeUnreadable(string path)
    {
        File.SetUnixFileMode(path, UnixFileMode.None);
        try
        {
            File.OpenRead(path).Dispose();
        }
        catch (UnauthorizedAccessException)
        {
            return true;
        }
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        return false;
    }

    /// <summary>Removes every permission from a folder; false where that still finds the file under it (root).</summary>
    [UnsupportedOSPlatform("windows")]
    private static bool TryRemoveSearchPermission(string directory, string fileUnderIt)
    {
        File.SetUnixFileMode(directory, UnixFileMode.None);
        bool denied = !File.Exists(fileUnderIt);
        File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return denied;
    }

    private static ImportManifestEntry SourceEntry(
        string allowedRoot, string sourceRelative, string workspaceRelative, FileType classification = FileType.Rom)
    {
        var identity = SourceFileIdentity.Of(Path.Combine(allowedRoot, sourceRelative));
        return new(sourceRelative, workspaceRelative, identity.SizeBytes, identity.LastWriteTimeUtc)
        {
            Kind = ImportManifestEntryKind.Source,
            Identity = identity,
            Classification = classification
        };
    }

    private async Task<Guid> AcceptPathImportAsync(
        string source, bool move, Romd.Admin.Application.Ingestion.Extraction.IArchiveExtractorResolver resolver) =>
        (await TryAcceptPathImportAsync(source, move, resolver)).Value;

    private async Task<ErrorOr<Guid>> TryAcceptPathImportAsync(string source, bool move,
        Romd.Admin.Application.Ingestion.Extraction.IArchiveExtractorResolver resolver, ArchiveExtractionLimits? limits = null)
    {
        var files = new FileSystem();
        var preparation = new PathImportPreparation(_options, new PathValidator(_options), files,
            new ImportEntryBudgetCheck(resolver, limits ?? new(), files, ImportEntryBudgetCheck.ScanDeadline), resolver);
        await using var db = _database.CreateContext();
        return await new ImportFromPathCommandHandler(Substitute.For<ITrackedTitleReader>(),
            Substitute.For<IReferenceCatalogService>(), Substitute.For<ICurrentUser>(), preparation,
            new JobWorkspaceExclusion(_options), new UploadJobRepository(db, _clock), new EfUnitOfWork(db),
            _clock, NullLogger<ImportFromPathCommandHandler>.Instance, new JobRepository(db, _clock))
            .HandleAsync(new(source, MaxParallelRoms: 1, Move: move));
    }

    private void AddMoveCleanup(IServiceCollection services) =>
        services.AddScoped<IJobCompletionCleanup<UploadJob>>(provider =>
            new MoveImportCompletionCleanup(new ImportSourceCleanup(_options, new PathValidator(_options),
                provider.GetRequiredService<IJobItemRepository>(), NullLogger<ImportSourceCleanup>.Instance)));

    private string WorkspaceOf(Guid jobId) => Path.Combine(_root, "temp", "jobs", jobId.ToString("N"));

    /// <summary>Writes same-size bytes and restores the mtime, so only inode or change time can show it.</summary>
    private static async Task ReplaceWithSameSizeAsync(string path, string replacement)
    {
        // Change time can be as coarse as a scheduler tick; let the clock move past the staged one.
        await Task.Delay(TimeSpan.FromMilliseconds(50));
        byte[] bytes = OriginalRom.Reverse().ToArray();
        if (replacement == "in-place")
        {
            await using var stream = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.ReadWrite);
            await stream.WriteAsync(bytes);
        }
        else
        {
            await File.WriteAllBytesAsync(path + ".next", bytes);
            File.Move(path + ".next", path, overwrite: true);
        }
        File.SetLastWriteTimeUtc(path, PreservedMtime);
    }
}
