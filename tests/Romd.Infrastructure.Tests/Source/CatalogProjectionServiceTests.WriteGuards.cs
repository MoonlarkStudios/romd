using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Romd.Domain.Catalog;
using Romd.Domain.Identity;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Infrastructure.Tests.Helpers;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Source;

public sealed partial class CatalogProjectionServiceTests
{
    private const int OtherPlatformId = 2;

    [Fact]
    public async Task RebuildPlatformAsync_UnchangedSnapshot_WritesNoTitleOrReleaseRows()
    {
        var firstRebuildAt = new DateTimeOffset(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);
        using (var seed = CreateDb())
        {
            SeedTitle(seed, titleId: 10);
            SeedTitle(seed, titleId: 20);
            SeedMappedGame(seed, datFileId: 1, gameId: 1, romId: 1, titleId: 10, NewSha1(0x61));
            await seed.SaveChangesAsync();
            (await CreateService(seed, new ManualTimeProvider(firstRebuildAt)).RebuildPlatformAsync(PlatformId)).ShouldBeTrue();
        }

        var commands = new RecordingCommandInterceptor();
        using (var db = CreateDb(commands))
        {
            (await CreateService(db, new ManualTimeProvider(firstRebuildAt.AddHours(1))).RebuildPlatformAsync(PlatformId))
                .ShouldBeTrue();
        }

        commands.Texts.ShouldNotContain(text => text.Contains("UPDATE romd.\"CatalogReleases\"", StringComparison.Ordinal));
        commands.RowsAffected
            .Where(command => command.Text.Contains("UPDATE romd.\"Titles\"", StringComparison.Ordinal))
            .Sum(command => command.Rows)
            .ShouldBe(0);
        using var assertDb = CreateDb();
        (await assertDb.CatalogReleases.AsNoTracking().SingleAsync()).UpdatedAt.ShouldBe(firstRebuildAt);
        var states = await assertDb.Titles.AsNoTracking().OrderBy(t => t.Id).Select(t => t.CatalogState).ToListAsync();
        states.ShouldBe([TitleCatalogState.Active, TitleCatalogState.UserOnly]);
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
