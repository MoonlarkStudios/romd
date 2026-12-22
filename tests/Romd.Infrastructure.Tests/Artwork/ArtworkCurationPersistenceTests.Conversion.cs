using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Romd.Admin.Application.Artwork;
using Romd.Domain.Catalog;
using Romd.Domain.Storage;
using Romd.Infrastructure.Artwork;
using Romd.Infrastructure.Realtime;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
using Romd.Persistence.Artwork;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.Storage;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using SkiaSharp;
using Xunit;

namespace Romd.Infrastructure.Tests.Artwork;

public sealed partial class ArtworkCurationPersistenceTests
{
    [Fact]
    public async Task ConvertAsync_PngPoster_ReplacesOnlyItsVariantsAndLeavesNothingToConvert()
    {
        await SeedAsync();
        await using var storage = ConversionStorage();
        var poster = await SeedArtworkAsync(storage, ArtworkRole.Poster, "image/png");
        var logo = await SeedArtworkAsync(storage, ArtworkRole.Logo, "image/png");
        var converted = await SeedArtworkAsync(storage, ArtworkRole.Hero, "image/webp");
        await using var db = _database.CreateContext();
        var store = new ArtworkConversionStore(db);
        var pending = (await store.ListPngAsync(0, 10, default)).ShouldHaveSingleItem();
        pending.AssetId.ShouldBe(poster.Id);

        (await Converter(db, storage).ConvertAsync(pending, default)).Value.ShouldBeTrue();

        await using var verify = _database.CreateContext();
        var assets = await verify.ArtworkAssets.Include(asset => asset.Variants).ToDictionaryAsync(asset => asset.Id);
        assets[poster.Id].OriginalFileId.ShouldBe(poster.OriginalFileId);
        assets[poster.Id].ContentVersion.ShouldBe(poster.ContentVersion);
        var variants = assets[poster.Id].Variants.OrderBy(variant => variant.Width).ToArray();
        variants.Select(variant => (variant.Name, variant.ContentType, variant.Width, variant.Height))
            .ShouldBe([("thumb", "image/webp", 300, 450), ("card", "image/webp", 600, 900)]);
        variants.ShouldAllBe(variant => variant.ContentVersion != poster.Variants[0].ContentVersion);
        assets[logo.Id].Variants.ShouldHaveSingleItem().FileId.ShouldBe(logo.Variants[0].FileId);
        assets[converted.Id].Variants.ShouldHaveSingleItem().FileId.ShouldBe(converted.Variants[0].FileId);
        (await new ArtworkConversionStore(verify).ListPngAsync(0, 10, default)).ShouldBeEmpty();
        (await new ArtworkReader(verify).FindVariantAsync(poster.Id, "card", variants[1].ContentVersion)).ShouldNotBeNull();
    }

    [Fact]
    public async Task ConvertAsync_ArtworkRemovedAfterListing_ChangesNothing()
    {
        await SeedAsync();
        await using var storage = ConversionStorage();
        await SeedArtworkAsync(storage, ArtworkRole.Poster, "image/png");
        await using var db = _database.CreateContext();
        var pending = (await new ArtworkConversionStore(db).ListPngAsync(0, 10, default)).ShouldHaveSingleItem();
        await db.ArtworkAssets.ExecuteDeleteAsync();

        (await Converter(db, storage).ConvertAsync(pending, default)).Value.ShouldBeFalse();

        await using var verify = _database.CreateContext();
        (await verify.ArtworkVariants.CountAsync()).ShouldBe(0);
    }

    [Fact]
    public async Task ConvertAsync_ArtworkMovedToAnotherTitleAfterListing_WaitsForTheNextListing()
    {
        await SeedAsync();
        await using var storage = ConversionStorage();
        var poster = await SeedArtworkAsync(storage, ArtworkRole.Poster, "image/png");
        await using var db = _database.CreateContext();
        var store = new ArtworkConversionStore(db);
        var stale = (await store.ListPngAsync(0, 10, default)).ShouldHaveSingleItem();
        await db.ArtworkAssets.ExecuteUpdateAsync(setters => setters.SetProperty(asset => asset.TitleId, 2));

        (await Converter(db, storage).ConvertAsync(stale, default)).Value.ShouldBeFalse();

        await using var verify = _database.CreateContext();
        (await verify.ArtworkVariants.SingleAsync()).FileId.ShouldBe(poster.Variants[0].FileId);
        var moved = (await store.ListPngAsync(0, 10, default)).ShouldHaveSingleItem();
        (await Converter(db, storage).ConvertAsync(moved, default)).Value.ShouldBeTrue();
    }

    private ServiceProvider ConversionStorage() => new ServiceCollection()
        .AddContentAddressableStorage(options => options.RootPath = _root).BuildServiceProvider();

    private static ArtworkConversionService Converter(RomdDbContext db, ServiceProvider storage)
    {
        var unitOfWork = new EfUnitOfWork(db);
        var files = new FileStorageService(storage.GetRequiredService<IContentAddressableStore>(), new FileRepository(db),
            unitOfWork, new FileMutationLock(db), new AdminRealtimeOutbox(db, TimeProvider.System),
            NullLogger<FileStorageService>.Instance, clock: TimeProvider.System);
        return new ArtworkConversionService(new ArtworkConversionStore(db), new ArtworkImageProcessor(), files, unitOfWork,
            NullLogger<ArtworkConversionService>.Instance);
    }

    /// <summary>An asset with a decodable original and one variant labelled with the given content type.</summary>
    private async Task<ArtworkAssetEntity> SeedArtworkAsync(ServiceProvider storage, ArtworkRole role, string variantType)
    {
        await using var db = _database.CreateContext();
        var original = await StoreAsync(Encode(1200, 1800, (byte)role));
        var variant = await StoreAsync(Encode(60, 90, (byte)role));
        var asset = new ArtworkAssetEntity
        {
            TitleId = 1,
            Role = role,
            SourceId = "user",
            OriginalFileId = original.Id,
            ContentVersion = original.Sha256.ToString(),
            ContentType = "image/png",
            Width = 1200,
            Height = 1800,
            IsEligible = true,
            CreatedAt = DateTimeOffset.UnixEpoch,
            Variants =
            [
                new ArtworkVariantEntity
                {
                    Name = "card",
                    FileId = variant.Id,
                    ContentVersion = variant.Sha256.ToString(),
                    ContentType = variantType,
                    Width = 60,
                    Height = 90
                }
            ]
        };
        db.ArtworkAssets.Add(asset);
        await db.SaveChangesAsync();
        return asset;

        async Task<FileEntity> StoreAsync(byte[] bytes)
        {
            var stored = await storage.GetRequiredService<IContentAddressableStore>().StoreAsync(new MemoryStream(bytes));
            return await new FileRepository(db).CreateAndCommitAsync(db, FileEntity.CreateNew(stored.Key.Hash, stored.Size,
                stored.StoredSize, stored.IsCompressed, now: DateTimeOffset.UnixEpoch), CancellationToken.None);
        }
    }

    private static byte[] Encode(int width, int height, byte shade)
    {
        using var bitmap = new SKBitmap(width, height);
        bitmap.Erase(new SKColor(shade, 80, 160));
        using var image = SKImage.FromBitmap(bitmap);
        using var encoded = image.Encode(SKEncodedImageFormat.Png, 100);
        return encoded.ToArray();
    }
}
