using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Romd.Domain.Catalog;
using Romd.Domain.Identity;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Infrastructure.Tests.Helpers;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Source;

public sealed partial class CatalogProjectionServiceTests
{
    private const int OtherPlatformId = 2;

    [Fact]
    public async Task RebuildPlatformAsync_UnchangedSnapshot_WritesNoTitleOrReleaseGraphRows()
    {
        var firstRebuildAt = new DateTimeOffset(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);
        int fileId;
        int releaseSourceId;
        int fileSourceId;
        int regionId;
        int languageId;
        using (var seed = CreateDb())
        {
            SeedTitle(seed, titleId: 10);
            SeedTitle(seed, titleId: 20);
            SeedMappedGame(seed, datFileId: 1, gameId: 1, romId: 1, titleId: 10, NewSha1(0x61));
            var region = new RegionEntity { Name = "Fixture region", CanonicalKey = UnregisteredTaxonomyFixtures.KeyFor("Fixture region") };
            var language = new GameLanguageEntity
            {
                Name = "Fixture language",
                Code = "test",
                CanonicalKey = UnregisteredTaxonomyFixtures.KeyFor("Fixture language")
            };
            seed.Regions.Add(region);
            seed.GameLanguages.Add(language);
            await seed.SaveChangesAsync();
            regionId = region.Id;
            languageId = language.Id;
            seed.DatGameRegions.Add(new DatGameRegionEntity { DatGameId = 1, RegionId = regionId });
            seed.DatGameLanguages.Add(new DatGameLanguageEntity { DatGameId = 1, GameLanguageId = languageId });
            await seed.SaveChangesAsync();
            (await CreateService(seed, new ManualTimeProvider(firstRebuildAt)).RebuildPlatformAsync(PlatformId)).ShouldBeTrue();
            fileId = await seed.CatalogReleaseFiles.Select(file => file.Id).SingleAsync();
            releaseSourceId = await seed.CatalogReleaseSources.Select(source => source.Id).SingleAsync();
            fileSourceId = await seed.CatalogReleaseFileSources.Select(source => source.Id).SingleAsync();
        }

        var commands = new RecordingCommandInterceptor();
        using (var db = CreateDb(commands))
        {
            (await CreateService(db, new ManualTimeProvider(firstRebuildAt.AddHours(1))).RebuildPlatformAsync(PlatformId))
                .ShouldBeTrue();
        }

        string[] graphTables = ["CatalogReleases", "CatalogReleaseFiles", "CatalogReleaseSources",
            "CatalogReleaseFileSources", "CatalogReleaseRegions", "CatalogReleaseLanguages"];
        foreach (string table in graphTables)
        {
            string qualifiedTable = $"romd.\"{table}\"";
            commands.Texts.ShouldNotContain(text => text.Contains($"UPDATE {qualifiedTable}", StringComparison.Ordinal)
                || text.Contains($"DELETE FROM {qualifiedTable}", StringComparison.Ordinal)
                || text.Contains($"INSERT INTO {qualifiedTable}", StringComparison.Ordinal));
        }
        commands.RowsAffected
            .Where(command => command.Text.Contains("UPDATE romd.\"Titles\"", StringComparison.Ordinal))
            .Sum(command => command.Rows)
            .ShouldBe(0);
        using var assertDb = CreateDb();
        (await assertDb.CatalogReleases.AsNoTracking().SingleAsync()).UpdatedAt.ShouldBe(firstRebuildAt);
        (await assertDb.CatalogReleaseFiles.Select(file => file.Id).SingleAsync()).ShouldBe(fileId);
        (await assertDb.CatalogReleaseSources.Select(source => source.Id).SingleAsync()).ShouldBe(releaseSourceId);
        (await assertDb.CatalogReleaseFileSources.Select(source => source.Id).SingleAsync()).ShouldBe(fileSourceId);
        (await assertDb.CatalogReleaseRegions.Select(region => region.RegionId).SingleAsync()).ShouldBe(regionId);
        (await assertDb.CatalogReleaseLanguages.Select(language => language.GameLanguageId).SingleAsync()).ShouldBe(languageId);
        var states = await assertDb.Titles.AsNoTracking().OrderBy(t => t.Id).Select(t => t.CatalogState).ToListAsync();
        states.ShouldBe([TitleCatalogState.Active, TitleCatalogState.UserOnly]);
    }

    [Fact]
    public async Task RebuildPlatformAsync_RequirementMovesBetweenRetainedReleases_RepointsExistingProvenance()
    {
        using var db = CreateDb();
        SeedTitle(db, titleId: 10);
        var oldHash = NewSha1(0x63);
        var newHash = NewSha1(0x64);
        SeedMappedGame(db, datFileId: 1, gameId: 1, romId: 1, titleId: 10, oldHash);
        SeedMappedGame(db, datFileId: 1, gameId: 2, romId: 2, titleId: 10, oldHash);
        SeedMappedGame(db, datFileId: 1, gameId: 3, romId: 3, titleId: 10, newHash);
        await db.SaveChangesAsync();
        var service = CreateService(db);
        (await service.RebuildPlatformAsync(PlatformId)).ShouldBeTrue();
        var previousReleaseSource = await db.CatalogReleaseSources.SingleAsync(source => source.SourceEntryId == 1);
        var previousFileSource = await db.CatalogReleaseFileSources.SingleAsync(source => source.SourceEntryId == 1);
        var expectedFile = await db.CatalogReleaseFiles.SingleAsync(file => file.Sha1 == newHash);

        await db.DatRoms.Where(rom => rom.Id == 1).ExecuteUpdateAsync(setters => setters.SetProperty(rom => rom.Sha1, newHash));
        (await service.RebuildPlatformAsync(PlatformId)).ShouldBeTrue();

        var releaseSource = await db.CatalogReleaseSources.SingleAsync(source => source.SourceEntryId == 1);
        var fileSource = await db.CatalogReleaseFileSources.SingleAsync(source => source.SourceEntryId == 1);
        releaseSource.Id.ShouldBe(previousReleaseSource.Id);
        releaseSource.ProviderClaimKey.ShouldBe(previousReleaseSource.ProviderClaimKey);
        releaseSource.CatalogReleaseId.ShouldBe(expectedFile.CatalogReleaseId);
        fileSource.Id.ShouldBe(previousFileSource.Id);
        fileSource.ProviderRequirementKey.ShouldBe(previousFileSource.ProviderRequirementKey);
        fileSource.CatalogReleaseFileId.ShouldBe(expectedFile.Id);
        (await db.CatalogReleaseFiles.Select(file => file.Id).OrderBy(id => id).ToArrayAsync())
            .ShouldBe(new[] { previousFileSource.CatalogReleaseFileId, expectedFile.Id }.Order());
    }

    [Fact]
    public async Task RebuildPlatformAsync_RequirementMovesFromPrunedFallbackFile_PreservesItsProvenance()
    {
        using var db = CreateDb();
        SeedTitle(db, titleId: 10);
        SeedMappedGame(db, datFileId: 1, gameId: 1, romId: 1, titleId: 10, NewSha1(0x65));
        db.DatRoms.Add(new DatRomEntity { Id = 2, DatGameId = 1, Name = "old-sidecar.rom", Size = 1 });
        await db.SaveChangesAsync();
        var service = CreateService(db);
        (await service.RebuildPlatformAsync(PlatformId)).ShouldBeTrue();
        var previous = await db.CatalogReleaseFileSources.SingleAsync(source => source.ProviderRequirementKey == "2");
        int primaryFile = await db.CatalogReleaseFiles.Where(file => file.Sha1 != null).Select(file => file.Id).SingleAsync();

        await db.DatRoms.Where(rom => rom.Id == 2)
            .ExecuteUpdateAsync(setters => setters.SetProperty(rom => rom.Name, "new-sidecar.rom"));
        (await service.RebuildPlatformAsync(PlatformId)).ShouldBeTrue();

        (await db.CatalogReleaseFiles.AnyAsync(file => file.Id == previous.CatalogReleaseFileId)).ShouldBeFalse();
        int replacement = await db.CatalogReleaseFiles.Where(file => file.Name == "new-sidecar.rom").Select(file => file.Id).SingleAsync();
        var next = await db.CatalogReleaseFileSources.SingleAsync(source => source.ProviderRequirementKey == "2");
        next.Id.ShouldBe(previous.Id);
        next.CatalogReleaseFileId.ShouldBe(replacement);
        (await db.CatalogReleaseFiles.Where(file => file.Sha1 != null).Select(file => file.Id).SingleAsync()).ShouldBe(primaryFile);
    }

    [Fact]
    public async Task RebuildPlatformAsync_PinToAnotherPlatformsRelease_LeavesItForThatPlatform()
    {
        var pinnedAt = new DateTimeOffset(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);
        using var db = CreateDb();
        SeedTitle(db, titleId: 10);
        SeedMappedGame(db, datFileId: 1, gameId: 1, romId: 1, titleId: 10, NewSha1(0x62));
        await db.SaveChangesAsync();
        await SeedOtherPlatformStalePinAsync(db, trackedTitleId: 30, releaseTitleId: 31, pinnedAt);

        (await CreateService(db).RebuildPlatformAsync(PlatformId)).ShouldBeTrue();

        var tracked = await db.TrackedTitles.AsNoTracking().SingleAsync(row => row.TitleId == 30);
        tracked.PinnedCatalogReleaseId.ShouldNotBeNull();
        tracked.UpdatedAt.ShouldBe(pinnedAt);
    }

    private static async Task SeedOtherPlatformStalePinAsync(
        RomdDbContext db,
        int trackedTitleId,
        int releaseTitleId,
        DateTimeOffset pinnedAt)
    {
        var now = DateTimeOffset.UtcNow;
        db.Platforms.Add(new PlatformEntity
        {
            Id = OtherPlatformId,
            Name = "Genesis",
            Ownership = Romd.Domain.ReferenceData.ReferenceOwnership.Romd,
            BuiltInVersion = 1,
            BaseName = "Genesis",
            BaseCompactLabel = "Genesis",
            CanonicalKey = "genesis",
            ShortName = "genesis",
            Manufacturer = "Sega",
            CreatedAt = now,
            CreatedByUserId = SystemActor.UserId
        });
        foreach (int titleId in new[] { trackedTitleId, releaseTitleId })
        {
            db.Titles.Add(new TitleEntity
            {
                Id = titleId,
                PlatformId = OtherPlatformId,
                Name = $"Title {titleId}",
                NormalizedName = $"title {titleId}",
                EnrichmentStatus = EnrichmentStatus.None.ToString(),
                CreatedAt = now,
                CreatedByUserId = SystemActor.UserId
            });
        }

        // The pin no longer matches its release's title. Only that platform's rebuild owns it.
        var release = new CatalogReleaseEntity
        {
            PlatformId = OtherPlatformId,
            CatalogTitleId = releaseTitleId,
            Fingerprint = $"sha1-v1:{NewSha1(0x7F)}",
            Name = "Other Platform Game",
            SourceCount = 1,
            CreatedAt = now,
            CreatedByUserId = SystemActor.UserId,
            UpdatedAt = now
        };
        db.CatalogReleases.Add(release);
        await db.SaveChangesAsync();
        db.TrackedTitles.Add(new TrackedTitleEntity
        {
            TitleId = trackedTitleId,
            PinnedCatalogReleaseId = release.Id,
            CreatedAt = pinnedAt,
            UpdatedAt = pinnedAt
        });
        await db.SaveChangesAsync();
    }

    private sealed class RecordingCommandInterceptor : DbCommandInterceptor
    {
        public List<string> Texts { get; } = [];
        public List<(string Text, int Rows)> RowsAffected { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            Texts.Add(command.CommandText);
            return ValueTask.FromResult(result);
        }

        public override ValueTask<int> NonQueryExecutedAsync(DbCommand command, CommandExecutedEventData eventData,
            int result, CancellationToken cancellationToken = default)
        {
            Texts.Add(command.CommandText);
            RowsAffected.Add((command.CommandText, result));
            return ValueTask.FromResult(result);
        }
    }
}
