using System.IO.Abstractions;
using System.IO.Compression;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Extraction;
using Romd.Admin.Application.Ingestion.Import.Commands.ImportFromPath;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Dat;
using Romd.Admin.Application.Source.Dat.Commands.IngestDat;
using Romd.Admin.Application.Titles;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Application.Common.Security;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Dat;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Jobs.Lifecycle;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Infrastructure.Tests.Import;
using Romd.Infrastructure.Upload;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed partial class UploadCapacityRecoveryTests
{
    [Fact]
    public async Task PathImport_RedeliveryAfterCopyFailure_KeepsIssueAndBothMoveSources()
    {
        var job = await SeedAsync();
        string source = Directory.CreateDirectory(Path.Combine(_root, "interrupted-originals")).FullName;
        _options.AllowedImportPaths.Returns([source]);
        string good = Path.Combine(source, "a.rom");
        string bad = Path.Combine(source, "z.rom");
        await File.WriteAllBytesAsync(good, [1]);
        await File.WriteAllBytesAsync(bad, [2]);
        File.Delete(Path.Combine(Workspace(job), "z.rom"));
        var info = new FileInfo(good);
        await ImportManifest.WriteAsync(ImportManifest.PathFor(_root, job.Id),
            new(ImportManifest.CurrentVersion, source, ".", true, [new("a.rom", "a.rom", info.Length, info.LastWriteTimeUtc)]), default);
        var now = _clock.GetUtcNow();
        job.SetImportSource(source, move: true);
        job.Start("interrupted", now);
        job.BeginExtraction([new JobError(bad, "Could not read source.", now)]);
        job.BeginClassification();
        job.SetDiscoveredFiles(0, 1);
        job.BeginDatIngestion();
        job.BeginRomIngestion();
        var stored = JobItem.ForRom(job.Id, "a.rom", 1, RomIngestOutcome.Ingested, 1, [], null, null, now);
        await using (var db = _database.CreateContext())
        {
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
            db.JobItems.Add(JobItemEntity.FromDomain(stored));
            await db.SaveChangesAsync();
        }

        await using (var host = Host(configure: services =>
            services.AddScoped<IJobCompletionCleanup<UploadJob>>(provider =>
                new MoveImportCompletionCleanup(new ImportSourceCleanup(_options, new PathValidator(_options),
                    provider.GetRequiredService<IJobItemRepository>(), NullLogger<ImportSourceCleanup>.Instance)))))
            await Runner(host).RunAsync(job.Id, "redelivered", default);

        _attempts.ShouldBeEmpty();
        await using var observed = _database.CreateContext();
        var row = await observed.Jobs.OfType<UploadJobEntity>().SingleAsync();
        row.Phase.ShouldBe("CompletedWithErrors");
        row.GetErrors().ShouldHaveSingleItem().Reason.ShouldBe(JobErrorReason.ImportSourceCopy);
        row.RomsIngested.ShouldBe(1);
        (await observed.JobItems.SingleAsync()).Id.ShouldBe(stored.Id);
        (await File.ReadAllBytesAsync(good)).ShouldBe([1]);
        (await File.ReadAllBytesAsync(bad)).ShouldBe([2]);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PathImport_WorkerCopyAdmitsOnlyCompleteFilesToEnumerationAndDurableOutcome(bool move)
    {
        // Move mode copies every file; copy mode reads these ROMs in place and classifies them at staging.
        string source = Directory.CreateTempSubdirectory("romd-worker-copy-source-").FullName;
        try
        {
            byte[] good = [1, 2, 3, 4];
            byte[] bad = [5, 6, 7, 8];
            await File.WriteAllBytesAsync(Path.Combine(source, "a-good.rom"), good);
            await File.WriteAllBytesAsync(Path.Combine(source, "z-bad.rom"), bad);
            _options.AllowedImportPaths.Returns([source]);
            var files = new PathCopyFailureFileSystem { SourceDirectory = source };
            files.CopyFailures["z-bad.rom"] = new IOException("source failed after two bytes");
            var preparation = new PathImportPreparation(_options, new PathValidator(_options), files.FileSystem,
                new ImportEntryBudgetCheck(Substitute.For<IArchiveExtractorResolver>(), new ArchiveExtractionLimits(), files.FileSystem, new ImportEntryScanGate(),
                    TimeProvider.System, NullLogger<ImportEntryBudgetCheck>.Instance), Substitute.For<IArchiveExtractorResolver>());
            Guid id;
            await using (var db = _database.CreateContext())
            {
                var handler = new ImportFromPathCommandHandler(Substitute.For<ITrackedTitleReader>(),
                    Substitute.For<IReferenceCatalogService>(), Substitute.For<ICurrentUser>(), preparation,
                    new JobWorkspaceExclusion(_options), new UploadJobRepository(db, _clock), new EfUnitOfWork(db),
                    _clock, NullLogger<ImportFromPathCommandHandler>.Instance, new JobRepository(db, _clock));

                var accepted = await handler.HandleAsync(new(source, Move: move));

                accepted.IsError.ShouldBeFalse();
                id = accepted.Value;
            }
            // Acceptance answers before any bytes move: the workspace is reserved and empty.
            string workspace = Path.Combine(_root, "temp", "jobs", id.ToString("N"));
            Directory.EnumerateFileSystemEntries(workspace).ShouldBeEmpty();
            File.Exists(ImportManifest.PathFor(_root, id)).ShouldBeFalse();
            files.Streams.ShouldBeEmpty();
            await using (var read = _database.CreateContext())
            {
                (await read.JobDispatches.SingleAsync()).JobId.ShouldBe(id);
                var accepted = await read.Jobs.OfType<UploadJobEntity>().SingleAsync();
                accepted.Phase.ShouldBe("Pending");
                accepted.GetErrors().ShouldBeEmpty();
            }

            // The real executor discovers workspace files itself and journals through the real scoped sink.
            await using (var host = Host(configure: services =>
                services.AddScoped<IJobCompletionCleanup<UploadJob>>(provider =>
                    new MoveImportCompletionCleanup(new ImportSourceCleanup(_options, new PathValidator(_options),
                        provider.GetRequiredService<IJobItemRepository>(), NullLogger<ImportSourceCleanup>.Instance)))))
                await Runner(host, sourceFiles: files.FileSystem,
                    classifier: new FileClassifier(Substitute.For<IArchiveExtractorResolver>())).RunAsync(id, "path-partial-copy", default);

            _attempts.ShouldBe(["a-good.rom"]);
            if (move)
                files.DeleteAttempts.ShouldHaveSingleItem().Bytes.ShouldBe(new byte[] { 5, 6 });
            else
                files.DeleteAttempts.ShouldBeEmpty();
            await using (var read = _database.CreateContext())
            {
                var job = await read.Jobs.OfType<UploadJobEntity>().SingleAsync();
                job.Phase.ShouldBe("CompletedWithErrors");
                job.GetErrors().ShouldContain(error => error.Item.EndsWith("z-bad.rom", StringComparison.Ordinal));
                job.DatsDiscovered.ShouldBe(0);
                job.RomsDiscovered.ShouldBe(1);
                job.RomsProcessed.ShouldBe(1);
                (await read.JobItems.Select(item => item.FileName).ToListAsync()).ShouldBe(["a-good.rom"]);
            }
            (await File.ReadAllBytesAsync(Path.Combine(source, "a-good.rom"))).ShouldBe(good);
            (await File.ReadAllBytesAsync(Path.Combine(source, "z-bad.rom"))).ShouldBe(bad);
            foreach (var stream in files.Streams)
                stream.DisposeCount.ShouldBe(1);
        }
        finally
        {
            Directory.Delete(source, recursive: true);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PathImport_SelectionOverEntryBudget_RejectsAtRequestOrBeforeExtraction(bool scanDeadlinePassed)
    {
        // Two zips declaring three entries each need ten workspace entries against a budget of nine.
        // A finished scan rejects the request; past the deadline the worker rejects the copied workspace.
        string source = Directory.CreateTempSubdirectory("romd-entry-budget-source-").FullName;
        try
        {
            ImportEntryBudgetCheckTests.WriteZip(Path.Combine(source, "a.zip"), 3);
            ImportEntryBudgetCheckTests.WriteZip(Path.Combine(source, "b.zip"), 3);
            _options.AllowedImportPaths.Returns([source]);
            var limits = new ArchiveExtractionLimits { MaxTotalEntries = 9 };
            var resolver = new ArchiveExtractorResolver([new ZipArchiveExtractor()]);
            var files = new FileSystem();
            var preparation = new PathImportPreparation(_options, new PathValidator(_options), files,
                new ImportEntryBudgetCheck(resolver, limits, files,
                    scanDeadlinePassed ? TimeSpan.Zero : ImportEntryBudgetCheck.ScanDeadline), resolver);
            ErrorOr<Guid> accepted;
            await using (var db = _database.CreateContext())
                accepted = await new ImportFromPathCommandHandler(Substitute.For<ITrackedTitleReader>(),
                    Substitute.For<IReferenceCatalogService>(), Substitute.For<ICurrentUser>(), preparation,
                    new JobWorkspaceExclusion(_options), new UploadJobRepository(db, _clock), new EfUnitOfWork(db),
                    _clock, NullLogger<ImportFromPathCommandHandler>.Instance, new JobRepository(db, _clock))
                    .HandleAsync(new(source, Move: true));

            if (!scanDeadlinePassed)
            {
                accepted.FirstError.Code.ShouldBe("Import.ExtractionBudgetInsufficient");
                accepted.FirstError.Description.ShouldContain("needs at least 10 workspace entries");
                Directory.EnumerateFileSystemEntries(Path.Combine(_root, "temp", "jobs")).ShouldBeEmpty();
                await using var rejected = _database.CreateContext();
                (await rejected.Jobs.CountAsync()).ShouldBe(0);
                return;
            }

            accepted.IsError.ShouldBeFalse();
            await using (var host = Host())
                await Runner(host, resolver, extractionLimits: limits).RunAsync(accepted.Value, "entry-budget", default);
            await using var read = _database.CreateContext();
            var job = await read.Jobs.OfType<UploadJobEntity>().SingleAsync();
            job.Phase.ShouldBe("Failed");
            job.GetErrors().ShouldHaveSingleItem().Message.ShouldContain("needs at least 10 workspace entries");
            _attempts.ShouldBeEmpty();
            File.Exists(Path.Combine(source, "a.zip")).ShouldBeTrue();
            File.Exists(Path.Combine(source, "b.zip")).ShouldBeTrue();
        }
        finally
        {
            Directory.Delete(source, recursive: true);
        }
    }

    [Theory]
    [InlineData(2)]
    [InlineData(3)]
    public async Task ServerFolderMove_InFlightManifestFromEitherVersion_ResumesExtractionAndCleansUpTheArchive(int version)
    {
        // A version 2 manifest written before the upgrade still records archive members when
        // extraction is redelivered, so completion cleanup can remove the original archive.
        var job = await SeedAsync();
        foreach (string path in Directory.GetFiles(Workspace(job)))
            File.Delete(path);
        string source = Directory.CreateDirectory(Path.Combine(_root, "server-folder")).FullName;
        _options.AllowedImportPaths.Returns([source]);
        string archive = Path.Combine(source, "game.zip");
        using (var zip = ZipFile.Open(archive, ZipArchiveMode.Create))
        using (var entry = zip.CreateEntry("catalog.dat").Open())
            entry.Write([1]);
        File.Copy(archive, Path.Combine(Workspace(job), "game.zip"));
        var info = new FileInfo(archive);
        job.SetImportSource(source, move: true);
        CompleteWorkerCopy(job);
        await using (var db = _database.CreateContext())
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
        string manifestPath = ImportManifest.PathFor(_root, job.Id);
        await ImportManifest.WriteAsync(manifestPath,
            new(version, source, ".", true, [new("game.zip", "game.zip", info.Length, info.LastWriteTimeUtc)]) { ServerFolder = true },
            default);
        _datHandler.HandleAsync(Arg.Any<IngestDatCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var command = call.Arg<IngestDatCommand>();
            await using (var db = _database.CreateContext())
            {
                db.JobItems.Add(JobItemEntity.FromDomain(JobItem.ForDat(job.Id, command.UploadItem!.RelativePath, 1, success: true,
                    routed: false, platformId: null, datFileId: null, gameCount: 0, error: null, _clock.GetUtcNow()).WithUploadIdentity()));
                await db.SaveChangesAsync();
            }
            return (ErrorOr<DatIngestResult>)new DatIngestResult
            {
                DatFile = DatFile.CreateNew("Fixture", "Fixture", DatType.NoIntro, command.OriginalFilename, 1, _clock.GetUtcNow()),
                Warnings = []
            };
        });
        string? recordedMembers = null;
        var cleanup = Substitute.For<IJobCompletionCleanup<UploadJob>>();
        cleanup.RunAfterCompletionPersistedAsync(Arg.Any<UploadJob>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var recorded = (await ImportManifest.ReadAsync(manifestPath, default)).ShouldNotBeNull();
            recorded.Version.ShouldBe(version);
            recordedMembers = string.Join(",", recorded.Entries.ShouldHaveSingleItem().ArchiveMembers ?? []);
            await using var read = _database.CreateContext();
            await new MoveImportCompletionCleanup(new ImportSourceCleanup(_options, new PathValidator(_options),
                    new JobItemRepository(read), NullLogger<ImportSourceCleanup>.Instance))
                .RunAfterCompletionPersistedAsync(call.Arg<UploadJob>(), call.Arg<CancellationToken>());
        });

        await using (var host = Host(configure: services => services.AddSingleton(cleanup)))
            await Runner(host, new ArchiveExtractorResolver([new ZipArchiveExtractor()])).RunAsync(job.Id, "upgraded", default);

        await using var observed = _database.CreateContext();
        (await observed.Jobs.OfType<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
        recordedMembers.ShouldBe("game/catalog.dat");
        File.Exists(archive).ShouldBeFalse();
        File.Exists(manifestPath).ShouldBeFalse();
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task PathImport_CopyMode_SourceStaysOfflineAtRedelivery_DefersUntilRemount(
        bool leavesEmptyMountPoint, bool beforeFirstOriginal)
    {
        string allowed = Directory.CreateDirectory(Path.Combine(_root, "allowed")).FullName;
        string source = Directory.CreateDirectory(Path.Combine(allowed, "share")).FullName;
        if (SourceFileIdentity.DirectoryOf(source).Device is null)
            return; // The staging measurement is only available on supported platforms.

        _options.AllowedImportPaths.Returns([allowed]);
        await File.WriteAllBytesAsync(Path.Combine(source, "a.rom"), [1]);
        await File.WriteAllBytesAsync(Path.Combine(source, "z.rom"), [2]);
        var resolver = new ArchiveExtractorResolver([new ZipArchiveExtractor()]);
        Guid id = await AcceptPathImportAsync(source, move: false, resolver);
        string offline = source + ".offline";
        int interruptOnOpen = beforeFirstOriginal ? 1 : 2;
        int originalOpens = 0;

        await using (var host = Host())
            await Runner(host, resolver, beforeSourceOpen: _ =>
            {
                if (++originalOpens == interruptOnOpen)
                    Directory.Move(source, offline);
            }).RunAsync(id, "interrupted-copy", default);
        originalOpens.ShouldBe(interruptOnOpen);
        await AdvanceToNextDeliveryAsync();

        if (leavesEmptyMountPoint)
            Directory.CreateDirectory(source);
        await using (var host = Host())
            await Runner(host, resolver).RunAsync(id, "still-offline", default);
        await AdvanceToNextDeliveryAsync();

        if (leavesEmptyMountPoint)
            Directory.Delete(source);
        Directory.Move(offline, source);
        await using (var host = Host())
            await Runner(host, resolver).RunAsync(id, "remounted", default);

        _attempts.ShouldBe(["a.rom", "z.rom"], ignoreOrder: true);
        await using var observed = _database.CreateContext();
        (await observed.Jobs.OfType<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
        (await observed.JobItems.Select(item => item.FileName).ToListAsync())
            .ShouldBe(["a.rom", "z.rom"], ignoreOrder: true);

        async Task AdvanceToNextDeliveryAsync()
        {
            await using var db = _database.CreateContext();
            var row = await db.Jobs.OfType<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("Copying");
            row.GetErrors().ShouldBeEmpty();
            _attempts.ShouldBeEmpty();
            _clock.SetUtcNow(row.NextAttemptAtUtc.ShouldNotBeNull());
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PathImport_CopyMode_ArchivesOnlyLosesTheSourceWhileACopyFails_KeepsTheCopiesThatWorked(bool everyCopyFails)
    {
        // An import that reads nothing in place never needs its folder once its copies settle. Only
        // when no copy worked does a folder gone at staging defer the job. z.zip sits in a subfolder
        // because enumeration lists a folder's own files before its subfolders, so a.zip always
        // copies first; files in one folder come back in no fixed order.
        string allowed = Directory.CreateDirectory(Path.Combine(_root, "allowed")).FullName;
        string source = Directory.CreateDirectory(Path.Combine(allowed, "share")).FullName;
        _options.AllowedImportPaths.Returns([allowed]);
        foreach (string path in new[] { "a.zip", Path.Combine("later", "z.zip") })
        {
            string archive = Path.Combine(source, path);
            Directory.CreateDirectory(Path.GetDirectoryName(archive)!);
            string name = Path.GetFileNameWithoutExtension(archive);
            using var zip = ZipFile.Open(archive, ZipArchiveMode.Create);
            using var member = zip.CreateEntry(name + ".rom").Open();
            member.Write([1]);
        }
        var resolver = new ArchiveExtractorResolver([new ZipArchiveExtractor()]);
        Guid id = await AcceptPathImportAsync(source, move: false, resolver);
        string offline = source + ".offline";
        var files = new PathCopyFailureFileSystem
        {
            SourceDirectory = source,
            BeforeCopyFailure = () =>
            {
                if (Directory.Exists(source))
                    Directory.Move(source, offline);
            }
        };
        files.CopyFailures["z.zip"] = new IOException("The share went away mid-copy.");
        if (everyCopyFails)
            files.CopyFailures["a.zip"] = new IOException("The share went away mid-copy.");

        await using (var host = Host())
            await Runner(host, resolver, sourceFiles: files.FileSystem).RunAsync(id, "archives-only-offline", default);

        Directory.Exists(offline).ShouldBeTrue();
        await using var observed = _database.CreateContext();
        var row = await observed.Jobs.OfType<UploadJobEntity>().SingleAsync();
        if (everyCopyFails)
        {
            row.Phase.ShouldBe("Copying");
            row.GetErrors().ShouldBeEmpty();
            row.NextAttemptAtUtc.ShouldNotBeNull();
            _attempts.ShouldBeEmpty();
            return;
        }
        _attempts.ShouldBe(["a.rom"]);
        row.Phase.ShouldBe("CompletedWithErrors");
        row.GetErrors().ShouldHaveSingleItem().Item.ShouldEndWith("z.zip");
        (await observed.JobItems.Select(item => item.FileName).ToListAsync()).Select(ImportManifest.NormalizeRelativePath)
            .ShouldBe(["a/a.rom"]);
    }

    [Theory]
    [InlineData("missing", false)]
    [InlineData("missing", true)]
    [InlineData("empty", false)]
    [InlineData("empty", true)]
    [InlineData("replaced", false)]
    [InlineData("replaced", true)]
    public async Task PathImport_CopyMode_MixedSelectionLosesTheSourceAfterArchiveCopy_DefersUntilRemount(
        string mountPoint, bool beforeRevalidation)
    {
        string allowed = Directory.CreateDirectory(Path.Combine(_root, "allowed")).FullName;
        string source = Directory.CreateDirectory(Path.Combine(allowed, "share")).FullName;
        if (mountPoint == "replaced" && SourceFileIdentity.DirectoryOf(source).Inode is null)
            return; // Distinguishing a nonempty replacement requires the source directory identity.

        _options.AllowedImportPaths.Returns([allowed]);
        // The enumerator visits root entries before descending, so the archive settles before the loose file is opened.
        string loose = Directory.CreateDirectory(Path.Combine(source, "loose")).FullName;
        await File.WriteAllBytesAsync(Path.Combine(loose, "original.rom"), [2]);
        using (var zip = ZipFile.Open(Path.Combine(source, "archive.zip"), ZipArchiveMode.Create))
        using (var member = zip.CreateEntry("member.rom").Open())
            member.Write([1]);

        var resolver = new ArchiveExtractorResolver([new ZipArchiveExtractor()]);
        Guid id = await AcceptPathImportAsync(source, move: false, resolver);
        string offline = source + ".offline";
        bool archiveCopied = false;
        var files = new PathCopyFailureFileSystem
        {
            AfterTargetSettled = _ =>
            {
                archiveCopied = true;
                if (beforeRevalidation)
                    Unmount();
            }
        };

        await using (var host = Host())
            await Runner(host, resolver, sourceFiles: files.FileSystem, beforeSourceOpen: _ => Unmount())
                .RunAsync(id, "mixed-source-offline", default);
        Directory.Exists(offline).ShouldBeTrue();
        await AssertDeferredAsync();

        if (mountPoint != "replaced")
        {
            await using var host = Host();
            await Runner(host, resolver).RunAsync(id, "still-offline", default);
            await AssertDeferredAsync();
        }

        if (mountPoint != "missing")
            Directory.Delete(source, recursive: true);
        Directory.Move(offline, source);
        await using (var host = Host())
            await Runner(host, resolver).RunAsync(id, "remounted", default);

        _attempts.ShouldBe(["member.rom", "original.rom"], ignoreOrder: true);
        await using var observed = _database.CreateContext();
        (await observed.Jobs.OfType<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
        (await observed.JobItems.Select(item => item.FileName).ToListAsync()).Select(ImportManifest.NormalizeRelativePath)
            .ShouldBe(["archive/member.rom", "loose/original.rom"], ignoreOrder: true);

        void Unmount()
        {
            archiveCopied.ShouldBeTrue();
            Directory.Move(source, offline);
            if (mountPoint != "missing")
                Directory.CreateDirectory(source);
            if (mountPoint == "replaced")
                File.WriteAllBytes(Path.Combine(source, "unrelated.rom"), [3]);
        }

        async Task AssertDeferredAsync()
        {
            await using var db = _database.CreateContext();
            var row = await db.Jobs.OfType<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("Copying");
            row.GetErrors().ShouldBeEmpty();
            _attempts.ShouldBeEmpty();
            (await db.JobItems.CountAsync()).ShouldBe(0);
            File.Exists(ImportManifest.PathFor(_root, id)).ShouldBeFalse();
            _clock.SetUtcNow(row.NextAttemptAtUtc.ShouldNotBeNull());
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task PathImport_SourceFolderGoneAfterTheLastCopySettles_KeepsTheWorkspaceCopiesAndIngestsThem(bool move)
    {
        // Move mode copies both ROMs, and copy mode copies both archives. Nothing is read in place,
        // so once the last copy settles the job no longer needs the source folder.
        string allowed = Directory.CreateDirectory(Path.Combine(_root, "allowed")).FullName;
        string source = Directory.CreateDirectory(Path.Combine(allowed, "offline")).FullName;
        _options.AllowedImportPaths.Returns([allowed]);
        string[] originals = move ? ["a.rom", "b.rom"] : ["a.zip", "b.zip"];
        foreach (string name in originals)
        {
            if (move)
            {
                await File.WriteAllBytesAsync(Path.Combine(source, name), [1]);
                continue;
            }
            using var zip = ZipFile.Open(Path.Combine(source, name), ZipArchiveMode.Create);
            using var member = zip.CreateEntry(Path.ChangeExtension(name, ".rom")).Open();
            member.Write([1]);
        }
        var resolver = new ArchiveExtractorResolver([new ZipArchiveExtractor()]);
        Guid id = await AcceptPathImportAsync(source, move, resolver);
        string offline = source + ".offline";
        int settled = 0;
        var files = new PathCopyFailureFileSystem
        {
            AfterTargetSettled = _ =>
            {
                if (++settled == originals.Length)
                    Directory.Move(source, offline);
            }
        };

        await using (var host = Host(configure: AddMoveCleanup))
            await Runner(host, resolver, sourceFiles: files.FileSystem).RunAsync(id, "source-offline", default);

        settled.ShouldBe(originals.Length);
        _attempts.ShouldBe(["a.rom", "b.rom"], ignoreOrder: true);
        await using (var observed = _database.CreateContext())
        {
            (await observed.Jobs.OfType<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
            (await observed.JobItems.Select(item => item.FileName).ToListAsync()).Select(ImportManifest.NormalizeRelativePath)
                .ShouldBe(move ? ["a.rom", "b.rom"] : ["a/a.rom", "b/b.rom"], ignoreOrder: true);
        }
        Directory.Exists(source).ShouldBeFalse();
        Directory.GetFiles(offline).Select(Path.GetFileName).ShouldBe(originals, ignoreOrder: true);
    }
}
