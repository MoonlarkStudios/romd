using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Domain.ReferenceData;
using Romd.Domain.Source.Rom;
using Romd.Infrastructure.Hashing;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Tests.Storage;
using Romd.Media.TestSupport;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.MediaFacts;
using Romd.Persistence.Repositories;
using Romd.Persistence.Repositories.Reconciliation;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class MediaReconciliationPublicationIntegrationTests
{
    [Fact]
    public async Task Import_PrescreenedCartridge_CommitsNullLayoutInspectionWithoutReconciliationWork()
    {
        await using var db = database.CreateContext();
        var work = new EfUnitOfWork(db);
        await using var media = new PublicationMedia(db, work, new NativeToolOptions());

        (await ImportCartridgeAsync(db, work, media, Cartridge(64 << 10))).IsError.ShouldBeFalse();

        await using var observer = database.CreateContext();
        var inspection = await PrescreenRows(observer).SingleAsync();
        inspection.Profile.ShouldBe("identity-prescreen/v1");
        inspection.InspectorBuild.ShouldBe("identity-prescreen/v1");
        inspection.HasLayout.ShouldBeFalse();
        await ShouldHaveReconciliationRowsAsync(observer, 0);
        media.ChildTrace.ShouldBeEmpty();
    }

    [Theory]
    [InlineData("gamecube-magic", 1)]
    [InlineData("sector-16-descriptor", 1)]
    [InlineData("below-inspection-minimum", 0)]
    public async Task Import_UninspectedIdentity_StagesDemandUnlessDecisionSettlesWithoutCandidates(string input, int jobs)
    {
        byte[] bytes = input switch
        {
            "gamecube-magic" => SyntheticNintendoIso.GameCube(),
            "sector-16-descriptor" => [.. new byte[16 * 2048], 1, .. "CD001"u8, 1, .. new byte[2048]],
            _ => Cartridge((int)LogicalMediaInspectionPolicy.MinimumContentBytes - 1)
        };
        await using var db = database.CreateContext();
        var work = new EfUnitOfWork(db);
        await using var media = new PublicationMedia(db, work, new NativeToolOptions());

        (await ImportCartridgeAsync(db, work, media, bytes)).IsError.ShouldBeFalse();

        await using var observer = database.CreateContext();
        (await PrescreenRows(observer).CountAsync()).ShouldBe(0);
        await ShouldHaveReconciliationRowsAsync(observer, jobs);
        if (jobs != 0)
            (await observer.Set<MediaReconciliationRequestEntity>().SingleAsync()).Cause.ShouldBe(nameof(MediaReconciliationCause.Import));
    }

    [Theory]
    [InlineData(true, null)]
    [InlineData(true, "gc")]
    [InlineData(true, "ps2")]
    [InlineData(false, null)]
    [InlineData(false, "gc")]
    [InlineData(false, "ps2")]
    public async Task StageAsync_LockedSettle_SkipsOnlyWithoutKindCandidatesWhateverThePlatform(bool candidate, string? platform)
    {
        await using var db = database.CreateContext();
        var work = new EfUnitOfWork(db);
        await using var media = new PublicationMedia(db, work, new NativeToolOptions());
        int rom = await SeedLogicalAsync(db, work, media, SyntheticNintendoIso.GameCube(), candidate, platform);

        await using (var transaction = await work.BeginTransactionAsync())
        {
            (await ImportDemand(db, media).StageAsync(ImportOf(rom))).IsError.ShouldBeFalse();
            await work.FlushAsync();
            await transaction.CommitAsync();
        }

        await using var observer = database.CreateContext();
        await ShouldHaveReconciliationRowsAsync(observer, candidate ? 1 : 0);
    }

    [Fact]
    public async Task Import_PrescreenedCartridgeWithActiveSubject_JoinsTheActiveJob()
    {
        await using var db = database.CreateContext();
        var work = new EfUnitOfWork(db);
        await using var media = new PublicationMedia(db, work, new NativeToolOptions());
        byte[] bytes = Cartridge(64 << 10);
        var first = await ImportCartridgeAsync(db, work, media, bytes);
        Guid active;
        await using (var transaction = await work.BeginTransactionAsync())
        {
            var accepted = await new MediaReconciliationRequests(db, TimeProvider.System).StageSubjectAsync(new(Guid.NewGuid(),
                new MediaReconciliationSubject.LogicalRom(first.Value.Id), false, MediaReconciliationCause.Readiness, null, null));
            active = accepted.Value.Job.Id;
            await work.FlushAsync();
            await transaction.CommitAsync();
        }
        var existing = await MediaTestServices.CreateRomRepository(db).GetByIdAsync(first.Value.Id);

        (await ImportCartridgeAsync(db, work, media, bytes, existing)).IsError.ShouldBeFalse();

        await using var observer = database.CreateContext();
        var requests = await observer.Set<MediaReconciliationRequestEntity>().ToListAsync();
        requests.Select(row => row.Cause).Order().ShouldBe([nameof(MediaReconciliationCause.Import), nameof(MediaReconciliationCause.Readiness)]);
        requests.ShouldAllBe(row => row.JobId == active);
        (await observer.Set<MediaReconciliationJobEntity>().SingleAsync()).Id.ShouldBe(active);
    }

    [Fact]
    public async Task Import_CrashBeforeCommit_LeavesNoInspectionOrDemandAndRetryConverges()
    {
        byte[] bytes = Cartridge(64 << 10);
        await using (var db = database.CreateContext())
        {
            var work = new EfUnitOfWork(db);
            await using var media = new PublicationMedia(db, work, new NativeToolOptions());
            await Should.ThrowAsync<IOException>(() => ImportCartridgeAsync(db, new CommitInterruption(work, "rollback"), media, bytes));
        }
        await using (var observer = database.CreateContext())
        {
            (await PrescreenRows(observer).CountAsync()).ShouldBe(0);
            (await observer.RomFiles.CountAsync()).ShouldBe(0);
            await ShouldHaveReconciliationRowsAsync(observer, 0);
        }

        await using (var db = database.CreateContext())
        {
            var work = new EfUnitOfWork(db);
            await using var media = new PublicationMedia(db, work, new NativeToolOptions());
            (await ImportCartridgeAsync(db, work, media, bytes)).IsError.ShouldBeFalse();
        }

        await using var converged = database.CreateContext();
        (await PrescreenRows(converged).SingleAsync()).Profile.ShouldBe("identity-prescreen/v1");
        (await converged.RomFiles.CountAsync()).ShouldBe(1);
        await ShouldHaveReconciliationRowsAsync(converged, 0);
    }

    private static byte[] Cartridge(int length)
    {
        byte[] bytes = new byte[length];
        new Random(length).NextBytes(bytes);
        // Clear both signal positions so random filler cannot plant a Nintendo magic or a volume descriptor.
        bytes.AsSpan(0x18, 8).Clear();
        if (length > 16 * 2048)
            bytes.AsSpan(16 * 2048, Math.Min(7, length - 16 * 2048)).Clear();
        return bytes;
    }

    private static MediaReconciliationDemand ImportOf(int romId) =>
        new(Guid.NewGuid(), new MediaReconciliationSubject.LogicalRom(romId), false, MediaReconciliationCause.Import, null, null);

    private static MediaReconciliationImportDemand ImportDemand(RomdDbContext db, PublicationMedia media) =>
        MediaTestServices.CreateImportDemand(db, media.Composition.Kinds,
            new MediaReconciliationDecision(media.Composition.Kinds, media.Composition.Reconciliation, media.Capabilities, media.Profile), TimeProvider.System);

    private static async Task<ErrorOr<RomFile>> ImportCartridgeAsync(RomdDbContext db, IUnitOfWork work, PublicationMedia media, byte[] bytes, RomFile? existing = null,
        Func<RomFile, bool, CancellationToken, Task>? apply = null)
    {
        await using var staged = await media.Staging.CreateAsync(new MemoryStream(bytes));
        var preparation = MediaInfrastructureTestServices.ManagedPreparation(new HashingService(),
            () => throw new InvalidOperationException("A cartridge import must not resolve media processing."), new MediaInfrastructureTestServices.EmptyReferences());
        await using var prepared = (await preparation.PrepareAsync(staged, "cartridge.bin")).Value.ShouldBeOfType<PreparedRom.WholeFile>();
        var publisher = MediaTestServices.CreatePublisher(db, media.Files, work, media.Composition.Registry, RomEncodingComposition.CreateRegistry(),
            new FileMutationLock(db), null, new JobAuditContext(), TimeProvider.System, ImportDemand(db, media));
        return await publisher.PublishAsync(prepared, existing, true, apply ?? ((_, _, _) => Task.CompletedTask), _ => null, CancellationToken.None);
    }

    /// <summary>Retained identity facts with either a GameCube layout observation or a null-layout prescreen, and no demand.</summary>
    private static async Task<int> SeedLogicalAsync(RomdDbContext db, IUnitOfWork work, PublicationMedia media, byte[] bytes, bool nintendo, string? platform)
    {
        var identity = MediaFactFixtures.Identity(bytes);
        await using var temp = await media.Staging.CreateAsync(new MemoryStream(bytes));
        await using var staged = await media.Files.StageAsync(temp);
        await using var transaction = await work.BeginTransactionAsync();
        var file = await media.Files.PublishAndFlushAsync(db, staged);
        var facts = new MediaFactPublisher(db);
        int rom = await facts.CreateLogicalAsync("disc.bin", identity, Guid.Empty, DateTimeOffset.UnixEpoch);
        var measurement = MediaFactFixtures.WholeMeasurement(Guid.NewGuid(), identity.Sha256, identity.Size, identity, RomContainerFacts.Identity.Instance,
            new RomDecoderIdentity.Managed("import-hasher/v1"), "complete-import/v1", "fixture-importer", DateTimeOffset.UnixEpoch, null, null);
        var source = await facts.PublishAsync(file.File.Id, RomContainerFacts.Identity.Instance, RomReconstructionManifest.WholeFile.Instance, measurement,
            [new(RomOutputSelector.Whole.Instance, rom, true)], []);
        var inspection = nintendo
            ? new RomLogicalInspection(Guid.NewGuid(), identity, "fixture-nintendo/v1", "fixture-inspector", DateTimeOffset.UnixEpoch, bytes.AsSpan(0, 32), new RomNintendoLayoutFacts(0, 0, 0))
            : new RomLogicalInspection(Guid.NewGuid(), identity, "identity-prescreen/v1", "identity-prescreen/v1", DateTimeOffset.UnixEpoch, bytes.AsSpan(0, 32));
        (await new RomMediaObservationStore(db).StageAsync(rom, new(source.Id, source.Outputs.Single().Id, source.FileId, source.Verifications.Single().Id),
            inspection)).IsError.ShouldBeFalse();
        if (platform is not null)
            LinkDatPlatform(db, platform, file.File.Id, rom, identity);
        await work.FlushAsync();
        await transaction.CommitAsync();
        return rom;
    }

    private static void LinkDatPlatform(RomdDbContext db, string platform, int fileId, int romId, RomLogicalIdentity identity)
    {
        db.Platforms.Add(new PlatformEntity
        {
            Id = 1,
            Name = platform,
            ShortName = platform,
            Ownership = ReferenceOwnership.Romd,
            BuiltInVersion = 1,
            BaseName = platform,
            BaseCompactLabel = platform,
            CanonicalKey = platform,
            CreatedAt = DateTimeOffset.UnixEpoch
        });
        db.DatFiles.Add(new()
        {
            Id = 1,
            Source = new() { CatalogSource = new() { Id = 1, Kind = "Dat", Status = "Active" } },
            Name = "DAT",
            Description = "fixture",
            Type = "Redump",
            PlatformId = 1,
            OriginalFilename = "fixture.dat",
            FileId = fileId,
            GameCount = 1
        });
        db.SourceEntries.Add(new() { Id = 1, CatalogSourceId = 1, EntryKey = "disc", Name = "disc", PlatformId = 1 });
        db.DatGames.Add(new() { Id = 1, DatFileId = 1, SourceEntryId = 1, Name = "disc" });
        db.DatRoms.Add(new() { Id = 1, DatGameId = 1, Name = "disc.bin", Size = identity.Size, Sha1 = identity.Sha1, RomFileId = romId });
    }

    private static async Task ShouldHaveReconciliationRowsAsync(RomdDbContext db, int jobs)
    {
        (await db.Set<MediaReconciliationJobEntity>().CountAsync()).ShouldBe(jobs);
        (await db.Jobs.CountAsync()).ShouldBe(jobs);
        (await db.JobDispatches.CountAsync()).ShouldBe(jobs);
        (await db.Set<MediaReconciliationSubjectEntity>().CountAsync()).ShouldBe(jobs);
        (await db.Set<MediaReconciliationRequestEntity>().CountAsync()).ShouldBe(jobs);
    }

    private static IQueryable<PrescreenRow> PrescreenRows(RomdDbContext db) => db.Database.SqlQueryRaw<PrescreenRow>("""
        SELECT "Profile", "InspectorBuild",
            ("NintendoPartitions" IS NOT NULL OR "HasPs2Boot" OR "PspVolumeBlocks" IS NOT NULL) AS "HasLayout"
        FROM romd."LogicalInspections"
        """);

    private sealed record PrescreenRow(string Profile, string InspectorBuild, bool HasLayout);
}
