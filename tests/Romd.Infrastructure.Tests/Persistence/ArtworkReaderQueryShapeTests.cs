using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Romd.Application.Common.Ids;
using Romd.Domain.Catalog;
using Romd.Domain.Hashing;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed class ArtworkReaderQueryShapeTests : IDisposable
{
    private const int PageSize = 50;
    private static readonly string[] VariantNames = ["card", "thumbnail"];
    private static readonly (ArtworkRole Role, string Source)[] AssetsPerTitle =
        [(ArtworkRole.Poster, "igdb"), (ArtworkRole.Poster, "steamgriddb"), (ArtworkRole.Hero, "igdb"), (ArtworkRole.Hero, "steamgriddb")];
    private static readonly (ArtworkRole Role, string Source)[] Preferences =
        [(ArtworkRole.Poster, "steamgriddb"), (ArtworkRole.Poster, "igdb"), (ArtworkRole.Hero, "igdb"),
         (ArtworkRole.Hero, "steamgriddb"), (ArtworkRole.Logo, "steamgriddb"), (ArtworkRole.Backdrop, "igdb")];

    private readonly PostgreSqlTestDatabase _database = PostgreSqlTestDatabase.Create();
    private readonly RowCountingInterceptor _rows = new();

    [Fact]
    public async Task ResolveAsync_BrowsePage_ReadsPreferencesOnceAndRowsLinearInTitleArtwork()
    {
        await SeedAsync();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(_rows)));

        var resolved = await new ArtworkReader(db).ResolveAsync(Enumerable.Range(1, PageSize).ToArray());

        resolved.Count.ShouldBe(PageSize);
        resolved.Values.ShouldAllBe(roles => roles.Select(role => role.Role).SequenceEqual(Enum.GetValues<ArtworkRole>()));
        resolved[7].Single(role => role.Role == ArtworkRole.Poster).Asset.ShouldNotBeNull().Id.ShouldBe(AssetId(7, 0));
        resolved[7].Single(role => role.Role == ArtworkRole.Hero).Asset.ShouldNotBeNull().Id.ShouldBe(AssetId(7, 2));
        resolved[7].Single(role => role.Role == ArtworkRole.Logo).Asset.ShouldBeNull();
        _rows.Commands.Count(command => command.Text.Contains("\"ArtworkPreferences\"")).ShouldBe(1);
        _rows.Commands.Count(command => command.Text.Contains("\"ArtworkSelections\"") &&
            command.Text.Contains("\"ArtworkVariants\"")).ShouldBe(1);
        var emptyRolesPerTitle = Enum.GetValues<ArtworkRole>().Length - AssetsPerTitle.Select(asset => asset.Role).Distinct().Count();
        _rows.RowsRead
            .ShouldBeLessThanOrEqualTo(PageSize * (AssetsPerTitle.Length * VariantNames.Length + emptyRolesPerTitle) + Preferences.Length);
    }

    [Fact]
    public async Task ResolvePosterUrlsAsync_CollectionPage_LoadsOnlyPosterArtwork()
    {
        await SeedAsync();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(_rows)));

        var posters = await new ArtworkReader(db).ResolvePosterUrlsAsync(Enumerable.Range(1, PageSize).ToArray(), default);

        posters.Count.ShouldBe(PageSize);
        posters[7].ShouldBe($"/artwork/{IdCoder.Encode(AssetId(7, 0))}/card/card-v1");
        var posterAssets = AssetsPerTitle.Count(asset => asset.Role == ArtworkRole.Poster);
        var posterPreferences = Preferences.Count(preference => preference.Role == ArtworkRole.Poster);
        _rows.RowsRead
            .ShouldBeLessThanOrEqualTo(PageSize * posterAssets * VariantNames.Length + posterPreferences);
    }

    public void Dispose() => _database.Dispose();

    private static int AssetId(int titleId, int index) => (titleId - 1) * AssetsPerTitle.Length + index + 1;

    private async Task SeedAsync()
    {
        await using var db = _database.CreateContext();
        var now = DateTimeOffset.UtcNow;
        var userId = Guid.NewGuid();
        db.Platforms.Add(new PlatformEntity
        {
            Id = 1,
            Name = "Super Nintendo",
            Ownership = Romd.Domain.ReferenceData.ReferenceOwnership.Romd,
            BuiltInVersion = 1,
            BaseName = "Super Nintendo",
            BaseCompactLabel = "Super Nintendo",
            CanonicalKey = "snes",
            ShortName = "snes",
            Manufacturer = "Nintendo",
            CreatedAt = now,
            CreatedByUserId = userId
        });
        db.Files.Add(new FileEntityPersistence
        {
            Id = 1,
            Sha256 = Sha256.FromBytes(new byte[Sha256.ByteLength]),
            Size = 100,
            SizeOnDisk = 100,
            CreatedAt = now,
            CreatedByUserId = userId
        });
        db.ArtworkPreferences.AddRange(Preferences.Select((preference, index) => new ArtworkPreferenceEntity
        {
            Role = preference.Role,
            SourceId = preference.Source,
            Priority = index
        }));
        foreach (var titleId in Enumerable.Range(1, PageSize))
        {
            db.Titles.Add(new TitleEntity
            {
                Id = titleId,
                PlatformId = 1,
                Name = $"Title {titleId}",
                NormalizedName = $"title {titleId}",
                EnrichmentStatus = "None",
                FieldProvenanceJson = "{}",
                FieldSourceOverridesJson = "{}",
                ScreenshotPrefsJson = "{}",
                CreatedAt = now,
                CreatedByUserId = userId
            });
            db.ArtworkAssets.AddRange(AssetsPerTitle.Select((asset, index) => Asset(titleId, index, asset.Role, asset.Source)));
            db.ArtworkSelections.AddRange(
                new ArtworkSelectionEntity
                {
                    TitleId = titleId,
                    Role = ArtworkRole.Poster,
                    Mode = ArtworkSelectionMode.Pinned,
                    PinnedAssetId = AssetId(titleId, 0),
                    Revision = 1
                },
                new ArtworkSelectionEntity
                {
                    TitleId = titleId,
                    Role = ArtworkRole.Hero,
                    Mode = ArtworkSelectionMode.Automatic,
                    Revision = 1
                });
        }
        await db.SaveChangesAsync();
    }

    private static ArtworkAssetEntity Asset(int titleId, int index, ArtworkRole role, string source)
    {
        var id = AssetId(titleId, index);
        return new ArtworkAssetEntity
        {
            Id = id,
            TitleId = titleId,
            Role = role,
            SourceId = source,
            ProviderAssetId = $"asset-{id}",
            OriginalFileId = 1,
            ContentVersion = "original-v1",
            ContentType = "image/png",
            Width = 600,
            Height = 900,
            IsEligible = true,
            CreatedAt = DateTimeOffset.UnixEpoch,
            Variants = [.. VariantNames.Select(name => new ArtworkVariantEntity
            {
                AssetId = id,
                Name = name,
                FileId = 1,
                ContentVersion = $"{name}-v1",
                ContentType = "image/webp",
                Width = 300,
                Height = 450
            })]
        };
    }

    private sealed class RowCountingInterceptor : DbCommandInterceptor
    {
        public List<(string Text, int ReadCount)> Commands { get; } = [];

        // ReadCount includes the final Read() call that reports the end of each fully read result.
        public int RowsRead => Commands.Sum(command => command.ReadCount - 1);

        public override InterceptionResult DataReaderDisposing(DbCommand command, DataReaderDisposingEventData eventData,
            InterceptionResult result)
        {
            Commands.Add((command.CommandText, eventData.ReadCount));
            return base.DataReaderDisposing(command, eventData, result);
        }
    }
}
