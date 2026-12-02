using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using NSubstitute;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Storage.Files;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Models;
using Romd.Domain.Catalog;
using Romd.Domain.Hashing;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Source;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Endpoints;

[Collection(IntegrationTestCollection.Name)]
public sealed class OriginalDiscDescriptorIntakeTests(IntegrationTestFixture fixture)
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Upload_CueBeforeOrAfterTrack_PreservesBytesAndReconcilesExactSiblingAfterJournal(bool cueFirst)
    {
        string name = "descriptor-" + Guid.NewGuid().ToString("N");
        byte[] track = Encoding.UTF8.GetBytes(name + " original track");
        byte[] cue = Encoding.UTF8.GetBytes("REM preserve CRLF and original spelling\r\nFILE \"track.bin\" BINARY\r\n TRACK 01 MODE2/2352\r\n");
        byte[] dat = Dat(name, track);
        using var zipBytes = new MemoryStream();
        using (var zip = new ZipArchive(zipBytes, ZipArchiveMode.Create, true))
        {
            Write(zip, "catalog.dat", dat);
            foreach (var entry in cueFirst ? new[] { ("game.cue", cue), ("track.bin", track) } : new[] { ("track.bin", track), ("game.cue", cue) })
                Write(zip, entry.Item1, entry.Item2);
        }
        using var client = fixture.CreateAuthenticatedClient();
        using var form = new MultipartFormDataContent();
        form.Add(new ByteArrayContent(zipBytes.ToArray()), "file", name + ".zip");
        var response = await client.PostAsync("/api/upload?systemKey=psx&allowUnidentified=false&maxParallelRoms=2", form);
        response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
        var accepted = (await response.Content.ReadFromJsonAsync<JobReference>())!;
        await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());
        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var job = await db.Set<UploadJobEntity>().SingleAsync(x => x.Id == accepted.JobId);
        job.Phase.ShouldBe("Completed");
        var layout = await db.OriginalDiscLayouts.Include(x => x.Files).SingleAsync(x => x.SourceJobId == accepted.JobId);
        layout.State.ShouldBe("pending");
        layout.Files.ShouldHaveSingleItem().Path.ShouldBe(name + "/track.bin");
        var outcome = await db.JobItems.SingleAsync(x => x.JobId == accepted.JobId && x.FileName == name + "/game.cue");
        outcome.Outcome.ShouldBe((int)JobItemOutcome.Ingested);
        outcome.RomFileId.ShouldBeNull();
        var storage = scope.ServiceProvider.GetRequiredService<IFileStorageService>();
        await using var original = await storage.RetrieveByIdAsync(layout.DescriptorFileId, default);
        original.ShouldNotBeNull();
        using var storedBytes = new MemoryStream();
        await original.CopyToAsync(storedBytes);
        storedBytes.ToArray().ShouldBe(cue);
        var descriptorHash = Sha1.FromBytes(SHA1.HashData(cue));
        (await db.RomFiles.AnyAsync(x => x.Sha1 == descriptorHash)).ShouldBeFalse();
        // A fresh scope simulates replay after an acknowledgement/restart boundary.
        await using var replayScope = fixture.Services.CreateAsyncScope();
        var intake = replayScope.ServiceProvider.GetRequiredService<IOriginalDiscDescriptorIntake>();
        await using var replayStream = new MemoryStream(cue);
        var replay = await intake.IntakeAsync(replayStream, accepted.JobId, name + "/game.cue", default);
        replay.Id.ShouldBe(outcome.Id);
        await intake.ReconcileAsync(accepted.JobId, default);
        (await db.OriginalDiscLayouts.CountAsync(x => x.SourceJobId == accepted.JobId)).ShouldBe(1);
        (await db.OriginalDiscLayoutFiles.CountAsync(x => x.OriginalDiscLayoutId == layout.Id)).ShouldBe(1);
    }

    [Fact]
    public async Task Import_UnchangedCueReusesLayout_ChangedOrCatalogMatchedCueUsesIntake()
    {
        string name = "descriptor-skip-" + Guid.NewGuid().ToString("N");
        string root = Directory.CreateDirectory(Path.Combine(fixture.ImportRootPath, name)).FullName;
        byte[] track = Encoding.UTF8.GetBytes(name + " original track");
        string trackPath = Path.Combine(root, "track.bin");
        string cuePath = Path.Combine(root, "game.cue");
        const string Layout = "FILE \"track.bin\" BINARY\n TRACK 01 MODE2/2352\n";
        await File.WriteAllBytesAsync(trackPath, track);
        await File.WriteAllTextAsync(cuePath, Layout);
        await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        bool supportsIndex = PathImportFiles.ReadCacheIdentity(trackPath, TimeProvider.System) is not null;

        using var client = fixture.CreateAuthenticatedClient();
        async Task<Guid> CompleteAsync(HttpResponseMessage response)
        {
            using (response)
            {
                response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
                var accepted = (await response.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
                await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());
                return accepted.JobId;
            }
        }

        using var catalog = new MultipartFormDataContent();
        catalog.Add(new ByteArrayContent(Dat(name, track)), "file", name + ".dat");
        await CompleteAsync(await client.PostAsync("/api/upload/dat?systemKey=psx", catalog));
        var body = new { path = root, allowUnidentified = false };
        var initial = await CompleteAsync(await client.PostAsJsonAsync("/api/upload/from-path", body));
        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var initialTrack = await db.JobItems.AsNoTracking().SingleAsync(x => x.JobId == initial && x.FileName == "track.bin");
        var initialLayout = await db.OriginalDiscLayouts.AsNoTracking().Include(x => x.Files).SingleAsync(x => x.SourceJobId == initial);
        initialLayout.Files.ShouldHaveSingleItem().RomId.ShouldBe(initialTrack.RomFileId!.Value);
        var descriptorHash = Sha256.FromSpan(SHA256.HashData(Encoding.UTF8.GetBytes(Layout)));
        Task<int> DescriptorJobsAsync() => db.Set<MediaReconciliationDefinitionEntity>()
            .CountAsync(definition => definition.SubjectKind == "OriginalLayout" && db.OriginalDiscLayouts.Any(layout =>
                layout.Id == definition.SubjectId && db.Files.Any(file => file.Id == layout.DescriptorFileId && file.Sha256 == descriptorHash)));
        int initialDescriptorJobs = await DescriptorJobsAsync();
        initialDescriptorJobs.ShouldBeGreaterThan(0);
        var initialDescriptorJobsInFlight = db.Set<MediaReconciliationJobEntity>().Where(job =>
            job.Definition.SubjectKind == "OriginalLayout" && job.Definition.SubjectId == initialLayout.Id && job.CompletedAt == null);
        for (int i = 0; i < 200 && await initialDescriptorJobsInFlight.AnyAsync(); i++)
            await Task.Delay(100);
        (await initialDescriptorJobsInFlight.AnyAsync()).ShouldBeFalse();
        var title = (await scope.ServiceProvider.GetRequiredService<IRomCatalogMatchReader>()
            .ReadAsync(Sha1.FromBytes(SHA1.HashData(track)))).TitleIds.ShouldHaveSingleItem();
        (await db.TrackedTitles.AnyAsync(x => x.TitleId == title)).ShouldBeTrue();
        using var untracked = await client.PutAsJsonAsync($"/api/titles/{IdCoder.Encode(title)}/tracking", new { tracked = false });
        untracked.IsSuccessStatusCode.ShouldBeTrue(await untracked.Content.ReadAsStringAsync());
        (await db.TrackedTitles.AnyAsync(x => x.TitleId == title)).ShouldBeFalse();

        var unchanged = await CompleteAsync(await client.PostAsJsonAsync("/api/upload/from-path", body));
        var cueOutcome = await db.JobItems.SingleAsync(x => x.JobId == unchanged && x.FileName == "game.cue");
        cueOutcome.Reason.ShouldBe(JobItemReason.DiscDescriptorKept);
        cueOutcome.RomFileId.ShouldBeNull();
        cueOutcome.Outcome.ShouldBe((int)(supportsIndex ? JobItemOutcome.Deduplicated : JobItemOutcome.Ingested));
        (await db.OriginalDiscLayouts.AnyAsync(x => x.SourceJobId == unchanged)).ShouldBe(!supportsIndex);
        (await DescriptorJobsAsync()).ShouldBe(initialDescriptorJobs + (supportsIndex ? 0 : 1));
        (await db.TrackedTitles.AnyAsync(x => x.TitleId == title)).ShouldBe(!supportsIndex);

        var rescanned = await CompleteAsync(await client.PostAsJsonAsync("/api/upload/from-path",
            new { path = root, allowUnidentified = false, archiveOnly = true, rescan = true }));
        var rescannedItems = await db.JobItems.AsNoTracking().Where(x => x.JobId == rescanned).ToArrayAsync();
        rescannedItems.Length.ShouldBe(2);
        rescannedItems.ShouldAllBe(item => item.Reason != JobItemReason.UnchangedSource);
        rescannedItems.Single(item => item.FileName == "game.cue").Outcome.ShouldBe((int)JobItemOutcome.Ingested);
        (await db.OriginalDiscLayouts.AnyAsync(x => x.SourceJobId == rescanned)).ShouldBeTrue();

        const string UpdatedLayout = "REM revised descriptor\n" + Layout;
        await File.WriteAllTextAsync(cuePath, UpdatedLayout);
        var repeated = await CompleteAsync(await client.PostAsJsonAsync("/api/upload/from-path", body));
        var trackOutcome = await db.JobItems.AsNoTracking().SingleAsync(x => x.JobId == repeated && x.FileName == "track.bin");
        (trackOutcome.Reason == JobItemReason.UnchangedSource).ShouldBe(supportsIndex);
        trackOutcome.RomFileId.ShouldBe(initialTrack.RomFileId);
        var layout = await db.OriginalDiscLayouts.AsNoTracking().Include(x => x.Files).SingleAsync(x => x.SourceJobId == repeated);
        var binding = layout.Files.ShouldHaveSingleItem();
        binding.Path.ShouldBe("track.bin");
        binding.RomId.ShouldBe(trackOutcome.RomFileId!.Value);
        (await db.TrackedTitles.AnyAsync(x => x.TitleId == title)).ShouldBe(!supportsIndex);

        await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        using var descriptorCatalog = new MultipartFormDataContent();
        descriptorCatalog.Add(new ByteArrayContent(Dat(name + "-cue", Encoding.UTF8.GetBytes(UpdatedLayout), "game.cue")),
            "file", name + "-cue.dat");
        await CompleteAsync(await client.PostAsync("/api/upload/dat?systemKey=psx", descriptorCatalog));
        var catalogMatched = await CompleteAsync(await client.PostAsJsonAsync("/api/upload/from-path", body));
        var matchedCue = await db.JobItems.SingleAsync(x => x.JobId == catalogMatched && x.FileName == "game.cue");
        matchedCue.Outcome.ShouldBe((int)JobItemOutcome.Ingested);
        matchedCue.RomFileId.ShouldNotBeNull();
        matchedCue.Reason.ShouldBeNull();
        (await db.JobItems.SingleAsync(x => x.JobId == catalogMatched && x.FileName == "track.bin")).Reason
            .ShouldBe(supportsIndex ? JobItemReason.UnchangedSource : null);
    }

    [Fact]
    public async Task Import_SameStemArchivesKeepOrdinalExtractionAndBindTheCueToTheRightRom()
    {
        string root = Directory.CreateDirectory(Path.Combine(fixture.ImportRootPath, $"descriptor-collision-{Guid.NewGuid():N}")).FullName;
        string zipPath = Path.Combine(root, "disc.zip");
        byte[] zipTrack = Encoding.UTF8.GetBytes(root + " different track");
        string loosePath = Path.Combine(root, "independent.rom");
        await File.WriteAllBytesAsync(loosePath, Encoding.UTF8.GetBytes(root + " independent ROM"));
        using (var zip = ZipFile.Open(zipPath, ZipArchiveMode.Create))
            Write(zip, "a.rom", zipTrack);
        await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        var zipFingerprint = PathImportFiles.ReadCacheIdentity(zipPath, TimeProvider.System);
        bool looseStable = PathImportFiles.ReadCacheIdentity(loosePath, TimeProvider.System) is not null;
        if (new DriveInfo(root).DriveFormat is "apfs" or "ext4")
        {
            zipFingerprint.ShouldNotBeNull();
            looseStable.ShouldBeTrue();
        }

        using var client = fixture.CreateAuthenticatedClient();
        async Task<Guid> RunAsync()
        {
            using var response = await client.PostAsJsonAsync("/api/upload/from-path", new { path = root, allowUnidentified = true });
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
            var accepted = (await response.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
            await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());
            return accepted.JobId;
        }

        var initial = await RunAsync();
        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var initialTrack = await db.JobItems.SingleAsync(item => item.JobId == initial && item.FileName == Path.Combine("disc", "a.rom"));
        var storedZipRom = initialTrack.RomFileId.ShouldNotBeNull();
        var looseRom = (await db.JobItems.SingleAsync(item => item.JobId == initial && item.FileName == "independent.rom"))
            .RomFileId.ShouldNotBeNull();
        if (zipFingerprint is { } identity)
        {
            var fingerprint = ImportSourceFingerprint.From(identity.SizeBytes, identity.LastWriteTimeUtc, identity.Device,
                identity.Inode, identity.ChangeTimeNanoseconds, inodesAreStable: true).ShouldNotBeNull();
            var matches = await scope.ServiceProvider.GetRequiredService<IImportSourceIndex>()
                .FindUnchangedAsync([new(zipPath, fingerprint)], default);
            matches[zipPath].Members.ShouldBe([new ImportSourceMember("a.rom", storedZipRom)]);
        }

        // The new 7z normally sorts first and owns disc/, even though the ZIP was imported earlier.
        File.Copy(Path.Combine(AppContext.BaseDirectory, "Fixtures", "SevenZip", "copy-seed.7z"), Path.Combine(root, "disc.7z"));
        await File.WriteAllTextAsync(Path.Combine(root, "game.cue"), "FILE \"disc/a.rom\" BINARY\n TRACK 01 MODE2/2352\n");
        var mixed = await RunAsync();
        (await db.Set<UploadJobEntity>().SingleAsync(job => job.Id == mixed)).Phase.ShouldBe("Completed");
        var outcomes = await db.JobItems.Where(item => item.JobId == mixed).ToDictionaryAsync(item => item.FileName);
        var sevenZipTrack = outcomes[Path.Combine("disc", "a.rom")];
        var sevenZipRomId = sevenZipTrack.RomFileId.ShouldNotBeNull();
        (await db.RomFiles.SingleAsync(rom => rom.Id == sevenZipRomId)).Sha1
            .ShouldBe(Sha1.FromSpan(SHA1.HashData("alpha"u8)));
        var zipOutcome = outcomes[Path.Combine("disc.extracted", "a.rom")];
        zipOutcome.RomFileId.ShouldBe(storedZipRom);
        zipOutcome.Reason.ShouldNotBe(JobItemReason.UnchangedSource);
        outcomes["independent.rom"].RomFileId.ShouldBe(looseRom);
        (outcomes["independent.rom"].Reason == JobItemReason.UnchangedSource).ShouldBe(looseStable);
        var layout = await db.OriginalDiscLayouts.Include(row => row.Files).SingleAsync(row => row.SourceJobId == mixed);
        var binding = layout.Files.ShouldHaveSingleItem();
        binding.Path.ShouldBe("disc/a.rom");
        binding.RomId.ShouldBe(sevenZipRomId);
    }

    [Fact]
    public async Task DescriptorOnlyRepair_MoveMode_DeletesSourceOnlyAfterDurableDescriptorAndJournal()
    {
        string root = Directory.CreateDirectory(Path.Combine(fixture.ImportRootPath, "descriptor-repair-" + Guid.NewGuid().ToString("N"))).FullName;
        string source = Path.Combine(root, "repair.cue");
        byte[] cue = Encoding.UTF8.GetBytes("FILE \"missing.bin\" BINARY\n TRACK 01 MODE2/2352\n");
        await File.WriteAllBytesAsync(source, cue);
        using var client = fixture.CreateAuthenticatedClient();
        var response = await client.PostAsJsonAsync("/api/upload/from-path", new { path = root, move = true, allowUnidentified = false });
        response.StatusCode.ShouldBe(HttpStatusCode.Accepted);
        var accepted = (await response.Content.ReadFromJsonAsync<JobReference>())!;
        await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());
        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var layout = await db.OriginalDiscLayouts.SingleAsync(x => x.SourceJobId == accepted.JobId);
        layout.State.ShouldBe("pending");
        (await db.JobItems.SingleAsync(x => x.JobId == accepted.JobId)).Outcome.ShouldBe((int)JobItemOutcome.Ingested);
        await using var original = await scope.ServiceProvider.GetRequiredService<IFileStorageService>().RetrieveByIdAsync(layout.DescriptorFileId, default);
        original.ShouldNotBeNull();
        using var bytes = new MemoryStream();
        await original.CopyToAsync(bytes);
        bytes.ToArray().ShouldBe(cue);
        for (int i = 0; i < 100 && File.Exists(source); i++)
            await Task.Delay(50);
        File.Exists(source).ShouldBeFalse();
    }

    [Theory]
    [InlineData("unmatched", false)]
    [InlineData("unmatched", true)]
    [InlineData("catalog-matched-untracked", false)]
    [InlineData("catalog-matched-untracked", true)]
    [InlineData("empty", false)]
    [InlineData("empty", true)]
    public async Task Import_TrackedOnlyCueWithoutTrackedOwner_RejectsWithoutAttachmentAndPreservesSource(string kind, bool move)
    {
        string name = "tracked-only-cue-" + Guid.NewGuid().ToString("N");
        string root = Directory.CreateDirectory(Path.Combine(fixture.ImportRootPath, name)).FullName;
        string source = Path.Combine(root, "original.cue");
        byte[] cue = kind == "empty" ? [] : Encoding.UTF8.GetBytes($"REM {name}\nFILE track.bin BINARY\n TRACK 01 MODE2/2352\n");
        await File.WriteAllBytesAsync(source, cue);
        using var client = fixture.CreateAuthenticatedClient();
        if (kind == "catalog-matched-untracked")
        {
            using var catalog = new MultipartFormDataContent();
            catalog.Add(new ByteArrayContent(Dat(name, cue)), "file", name + ".dat");
            using var imported = await client.PostAsync("/api/upload/dat?systemKey=psx", catalog);
            imported.StatusCode.ShouldBe(HttpStatusCode.Accepted, await imported.Content.ReadAsStringAsync());
            var catalogJob = (await imported.Content.ReadFromJsonAsync<JobReference>())!;
            await TestHelpers.WaitForJobCompletionAsync(client, catalogJob.JobId.ToString());
        }

        var sha1 = Sha1.FromBytes(SHA1.HashData(cue));
        var sha256 = Sha256.FromBytes(SHA256.HashData(cue));
        int originalFileCount;
        int originalRomCount;
        await using (var scope = fixture.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            // The request has a tracked title, but the descriptor belongs to none of them.
            var unrelated = new TitleEntity
            {
                PlatformId = await db.Platforms.Where(x => x.CanonicalKey == "psx").Select(x => x.Id).SingleAsync(),
                Name = name + " unrelated",
                NormalizedName = name + " unrelated",
                EnrichmentStatus = "None",
                CreatedAt = DateTimeOffset.UtcNow
            };
            db.Titles.Add(unrelated);
            await db.SaveChangesAsync();
            db.TrackedTitles.Add(new() { TitleId = unrelated.Id, CreatedAt = DateTimeOffset.UtcNow, UpdatedAt = DateTimeOffset.UtcNow });
            await db.SaveChangesAsync();
            var match = await scope.ServiceProvider.GetRequiredService<IRomCatalogMatchReader>().ReadAsync(sha1);
            match.HasCatalogMatch.ShouldBe(kind == "catalog-matched-untracked");
            (await db.TrackedTitles.AnyAsync(x => match.TitleIds.Contains(x.TitleId))).ShouldBeFalse();
            originalFileCount = await db.Files.CountAsync(x => x.Sha256 == sha256);
            originalRomCount = await db.RomFiles.CountAsync(x => x.Sha1 == sha1);
        }

        using var response = await client.PostAsJsonAsync("/api/upload/from-path",
            new { path = root, move, trackedOnly = true, allowUnidentified = false });
        response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
        var accepted = (await response.Content.ReadFromJsonAsync<JobReference>())!;
        await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());
        await using var readScope = fixture.Services.CreateAsyncScope();
        var read = readScope.ServiceProvider.GetRequiredService<RomdDbContext>();
        (await read.Set<UploadJobEntity>().SingleAsync(x => x.Id == accepted.JobId)).Phase.ShouldBe("Completed");
        var outcome = await read.JobItems.SingleAsync(x => x.JobId == accepted.JobId);
        outcome.Outcome.ShouldBe((int)JobItemOutcome.Rejected);
        outcome.Error.ShouldBe(CatalogErrors.UntrackedRom().Description);
        outcome.RomFileId.ShouldBeNull();
        (await read.OriginalDiscLayouts.AnyAsync(x => x.SourceJobId == accepted.JobId)).ShouldBeFalse();
        (await read.Files.CountAsync(x => x.Sha256 == sha256)).ShouldBe(originalFileCount);
        (await read.RomFiles.CountAsync(x => x.Sha1 == sha1)).ShouldBe(originalRomCount);
        File.Exists(source).ShouldBeTrue();
        (await File.ReadAllBytesAsync(source)).ShouldBe(cue);
    }

    [Theory]
    [InlineData("empty", "UnsupportedDescriptor")]
    [InlineData("non-utf8", "UnsupportedEncoding")]
    [InlineData("unsafe", "UnsafeDependencyPath")]
    public async Task Import_MalformedOriginalCue_RetainsExactBytesWithVisibleRepairIssue(string kind, string issue)
    {
        string root = Directory.CreateDirectory(Path.Combine(fixture.ImportRootPath, "invalid-descriptor-" + Guid.NewGuid().ToString("N"))).FullName;
        byte[] cue = kind switch { "empty" => [], "non-utf8" => [0xff, 0xfe], _ => Encoding.UTF8.GetBytes("FILE \"../track.bin\" BINARY\n") };
        await File.WriteAllBytesAsync(Path.Combine(root, "invalid.cue"), cue);
        using var client = fixture.CreateAuthenticatedClient();
        var response = await client.PostAsJsonAsync("/api/upload/from-path", new { path = root, move = false, allowUnidentified = false });
        response.StatusCode.ShouldBe(HttpStatusCode.Accepted);
        var accepted = (await response.Content.ReadFromJsonAsync<JobReference>())!;
        await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());
        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var layout = await db.OriginalDiscLayouts.SingleAsync(x => x.SourceJobId == accepted.JobId);
        layout.State.ShouldBe("pending");
        layout.Issue.ShouldBe(issue);
        (await db.JobItems.SingleAsync(x => x.JobId == accepted.JobId)).Outcome.ShouldBe((int)JobItemOutcome.Ingested);
        await using var original = await scope.ServiceProvider.GetRequiredService<IFileStorageService>().RetrieveByIdAsync(layout.DescriptorFileId, default);
        original.ShouldNotBeNull();
        using var bytes = new MemoryStream();
        await original.CopyToAsync(bytes);
        bytes.ToArray().ShouldBe(cue);
    }
    [Fact]
    public async Task Intake_RepositoryFailureAfterPublication_RollsBackFileLedgerAndOutcomeTogether()
    {
        // Real ledger/unit-of-work; injected association failure exercises the publication rollback seam.
        await using var scope = fixture.Services.CreateAsyncScope();
        var services = scope.ServiceProvider;
        var db = services.GetRequiredService<RomdDbContext>();
        var descriptors = Substitute.For<IOriginalDiscDescriptorRepository>();
        descriptors.RecordStagedAsync(Arg.Any<Guid>(), Arg.Any<string>(), Arg.Any<string>(), Arg.Any<int>(), Arg.Any<OriginalCueDescriptor>(), Arg.Any<CancellationToken>())
            .Returns(Task.FromException(new InvalidOperationException("association write failed")));
        var intake = new OriginalDiscDescriptorIntake(descriptors, services.GetRequiredService<IFileStorageService>(), services.GetRequiredService<IJobItemRepository>(), services.GetRequiredService<IUnitOfWork>(), services.GetRequiredService<Romd.Admin.Application.Source.Rom.Reconciliation.IMediaReconciliationRequests>(), clock: TimeProvider.System);
        byte[] cue = Encoding.UTF8.GetBytes("REM " + Guid.NewGuid() + "\nFILE track.bin BINARY\n");
        var hash = Sha256.FromBytes(SHA256.HashData(cue));
        Guid jobId = Guid.NewGuid();
        await using var stream = new MemoryStream(cue);
        await Should.ThrowAsync<InvalidOperationException>(() => intake.IntakeAsync(stream, jobId, "repair.cue", default));
        (await db.Files.AnyAsync(x => x.Sha256 == hash)).ShouldBeFalse();
        (await db.JobItems.AnyAsync(x => x.JobId == jobId)).ShouldBeFalse();
        (await db.OriginalDiscLayouts.AnyAsync(x => x.SourceJobId == jobId)).ShouldBeFalse();
    }
    private static byte[] Dat(string name, byte[] track, string romName = "track.bin") => Encoding.UTF8.GetBytes($"<datafile><header><name>{name}</name><description>{name}</description><version>1</version></header><game name=\"{name} (USA)\"><rom name=\"{romName}\" size=\"{track.Length}\" crc=\"{System.IO.Hashing.Crc32.HashToUInt32(track):x8}\" md5=\"{Convert.ToHexStringLower(MD5.HashData(track))}\" sha1=\"{Convert.ToHexStringLower(SHA1.HashData(track))}\"/></game></datafile>");
    private static void Write(ZipArchive zip, string path, byte[] bytes) { using var entry = zip.CreateEntry(path).Open(); entry.Write(bytes); }
}
