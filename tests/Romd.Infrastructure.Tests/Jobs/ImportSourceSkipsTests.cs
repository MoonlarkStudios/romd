using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using NSubstitute;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Hashing;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed class ImportSourceSkipsTests : IDisposable
{
    private readonly string _directory = Directory.CreateTempSubdirectory("romd-skipped-recovery-").FullName;

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    [Fact]
    public async Task RecordDeferredLooseOutcomes_LaterSmallerImport_PreservesLargeTrackingHistory()
    {
        const int romId = 12;
        const int firstTitle = 1;
        const int returningTitle = 2;
        const int latestTitle = 5002;
        const int newTitle = 5003;
        string source = Path.Combine(_directory, "loose.rom");
        await File.WriteAllBytesAsync(source, [1]);
        var clock = new ManualTimeProvider(TimeProvider.System.GetUtcNow() +
            SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        var identity = PathImportFiles.ReadCacheIdentity(source, clock);
        if (new DriveInfo(_directory).DriveFormat is "apfs" or "ext4")
            identity.ShouldNotBeNull();
        if (identity is null)
            return;

        await using var database = PostgreSqlTestDatabase.Create();
        await using var db = database.CreateContext();
        // Only the logical ROM is needed for liveness and its catalog hash.
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SET session_replication_role = replica;
            INSERT INTO romd."Roms" ("Id", "OriginalFilename", "ContentSha256", "ContentSize", "Sha1", "Md5", "Crc32", "CreatedAt", "CreatedByUserId")
            VALUES ({romId}, 'loose.rom', sha256('fixture'::bytea), 1, substring(sha256('fixture'::bytea) for 20),
                decode(md5('fixture'), 'hex'), int4send({romId}), 0, '00000000-0000-0000-0000-000000000000'::uuid);
            SET session_replication_role = DEFAULT;
            """);
        var sha1 = await db.RomFiles.Where(rom => rom.Id == romId).Select(rom => rom.Sha1).SingleAsync();
        var original = UploadJob.Create("Original", clock.GetUtcNow());
        var large = UploadJob.Create("Large title set", clock.GetUtcNow());
        var latest = UploadJob.Create("Latest", clock.GetUtcNow());
        var largeTitleSet = Enumerable.Range(returningTitle, 5000).ToArray();
        int[] latestTitles = [firstTitle, latestTitle];
        AddReceipt(large, largeTitleSet);
        AddReceipt(latest, latestTitles);
        await db.SaveChangesAsync();

        var fingerprint = ImportSourceFingerprint.From(identity.SizeBytes, identity.LastWriteTimeUtc, identity.Device, identity.Inode,
            identity.ChangeTimeNanoseconds, inodesAreStable: true).ShouldNotBeNull();
        var index = new ImportSourceIndex(db);
        var record = new ImportSourceRecord(source, "loose.rom", fingerprint, [ImportSourceMember.LooseFile(romId)], true);
        await index.RecordAsync(original.Id, [record with { TrackingTitleIds = [firstTitle] }], default);
        await index.RecordAsync(large.Id, [record with { TrackingTitleIds = largeTitleSet }], default);
        await index.RecordAsync(latest.Id, [record with { TrackingTitleIds = latestTitles }], default);
        var probe = new ImportSourceProbe(source, fingerprint);
        var match = (await index.FindUnchangedAsync([probe], default))[source];
        match.JobId.ShouldBe(latest.Id);
        IReadOnlyList<int> activeTitles = [firstTitle, returningTitle, latestTitle, newTitle];
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            var stored = await index.ReadLooseTrackingCoverageStagedAsync([new(probe, romId, activeTitles)], default);
            stored[source].Order().ShouldBe([firstTitle, returningTitle, latestTitle]);
        }

        var current = UploadJob.Create("Current", clock.GetUtcNow());
        current.SetImportSource(_directory, move: false);
        current.Start("rollover", clock.GetUtcNow());
        current.BeginExtraction([]);
        current.BeginClassification();
        current.SetDiscoveredFiles(dats: 1, roms: 1);
        current.BeginDatIngestion();
        current.RecordDatResult(success: true, clock.GetUtcNow());
        current.BeginRomIngestion();
        var catalog = Substitute.For<IImportSourceCatalogMatchReader>();
        catalog.ReadCurrentMatchesAsync(Arg.Any<IReadOnlyCollection<Sha1>>(), Arg.Any<CancellationToken>())
            .Returns(new Dictionary<Sha1, IReadOnlyList<int>> { [sha1] = activeTitles });
        await using var services = new ServiceCollection()
            .AddScoped(_ => database.CreateContext())
            .AddScoped<IUnitOfWork, EfUnitOfWork>()
            .AddScoped<IImportSourceIndex, ImportSourceIndex>()
            .AddSingleton(catalog)
            .BuildServiceProvider();
        var skips = new ImportSourceSkips(services.GetRequiredService<IServiceScopeFactory>(), clock);

        var outcomes = await skips.RecordDeferredLooseOutcomesAsync(current, [new(source, "loose.rom", romId, identity, match.JobId)],
            allowUnidentified: false, default);

        // Ordinary intake can track the new title while honoring the prior coverage of the returning title.
        outcomes.Reused.ShouldBeEmpty();
        var prior = outcomes.PriorTracking.ShouldNotBeNull()["loose.rom"];
        prior.RomId.ShouldBe(romId);
        prior.TitleIds.Order().ShouldBe([firstTitle, returningTitle, latestTitle]);

        void AddReceipt(UploadJob job, IReadOnlyList<int> titleIds)
        {
            db.Add(UploadJobEntity.FromDomain(job));
            db.JobItems.Add(JobItemEntity.FromDomain(JobItem.ForRom(job.Id, "loose.rom", identity.SizeBytes,
                RomIngestOutcome.Deduplicated, romId, titleIds, null, null, clock.GetUtcNow()).WithUploadIdentity()));
        }
    }

    [Theory]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task TryRecoverAsync_CopyingWithAStagedCachePlan_ReusesItOnlyAfterOutcomesCommit(bool committed, bool hasArchiveProof)
    {
        string source = Path.Combine(_directory, "originals");
        string workspace = Path.Combine(_directory, "workspace");
        var job = UploadJob.Create("source/", DateTimeOffset.UnixEpoch);
        job.SetImportSource(source, move: false);
        var previous = hasArchiveProof ? Guid.NewGuid() : (Guid?)null;
        var issue = new JobError("missing.rom", "A source could not be read.", DateTimeOffset.UnixEpoch);
        var manifest = new ImportManifest(ImportManifest.CurrentVersion, _directory, "originals", false,
        [
            new("originals/game.zip", "game.zip", 200, DateTime.UnixEpoch)
            {
                Kind = ImportManifestEntryKind.Unchanged,
                ArchiveRoot = "game.extracted",
                UnchangedMembers = [new("game.rom", 12)],
                UnchangedArchiveJobId = previous
            }
        ])
        {
            StagingIssues = [issue]
        };
        await ImportManifest.WriteCheckpointAsync(ImportManifest.PathForWorkspace(workspace), manifest, default);
        var journal = Substitute.For<IJobItemRepository>();
        IReadOnlyList<JobItem> outcomes = committed
            ? [JobItem.ForRom(job.Id, Path.Combine("game.extracted", "game.rom"), 50, RomIngestOutcome.Deduplicated,
                12, null, null, null, DateTimeOffset.UnixEpoch, reason: JobItemReason.UnchangedSource).WithUploadIdentity()]
            : [];
        journal.GetOutcomesAsync(job.Id, default).Returns(outcomes);
        using var services = new ServiceCollection().AddSingleton(journal).BuildServiceProvider();
        var skips = new ImportSourceSkips(services.GetRequiredService<IServiceScopeFactory>(), TimeProvider.System);

        var recovered = await skips.TryRecoverAsync(job, workspace, default);

        if (committed)
        {
            recovered.ShouldNotBeNull().Issues.ShouldBe([issue]);
            var member = ImportSourceSkips.Members(recovered.Manifest).ShouldHaveSingleItem();
            member.RomId.ShouldBe(12);
            (member.ArchiveOutcome?.JobId).ShouldBe(previous);
        }
        else
            recovered.ShouldBeNull();
    }
}
