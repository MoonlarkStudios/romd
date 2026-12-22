using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Artwork;
using Romd.Domain.Catalog;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;

namespace Romd.Persistence.Artwork;

public sealed class ArtworkConversionStore(RomdDbContext context) : IArtworkConversionStore
{
    private const string PngContentType = "image/png";

    public async Task<IReadOnlyList<PngArtwork>> ListPngAsync(int afterAssetId, int limit, CancellationToken ct) =>
        await PngAssets().Where(asset => asset.Id > afterAssetId).OrderBy(asset => asset.Id).Take(limit)
            .Select(asset => new PngArtwork(asset.Id, asset.TitleId, asset.Role, asset.OriginalFileId)).ToListAsync(ct);

    public async Task<bool> LockPngAsync(PngArtwork artwork, CancellationToken ct)
    {
        RequireTransaction();
        return await TitleRowLock.AcquireAsync(context, artwork.TitleId, ct) &&
            await PngAssets().AnyAsync(asset => asset.Id == artwork.AssetId && asset.TitleId == artwork.TitleId &&
                asset.OriginalFileId == artwork.OriginalFileId, ct);
    }

    public async Task StageVariantsAsync(int assetId, IReadOnlyList<RetainedArtworkFile> variants, CancellationToken ct)
    {
        RequireTransaction();
        await context.ArtworkVariants.Where(variant => variant.AssetId == assetId).ExecuteDeleteAsync(ct);
        context.ArtworkVariants.AddRange(variants.Select(file => new ArtworkVariantEntity
        {
            AssetId = assetId,
            Name = file.Name,
            FileId = file.FileId,
            ContentVersion = file.Hash.ToString(),
            ContentType = file.ContentType,
            Width = file.Width,
            Height = file.Height
        }));
    }

    private IQueryable<ArtworkAssetEntity> PngAssets() => context.ArtworkAssets.Where(asset =>
        (asset.Role == ArtworkRole.Poster || asset.Role == ArtworkRole.Hero) &&
        asset.Variants.Any(variant => variant.ContentType == PngContentType));

    private void RequireTransaction()
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Artwork conversion requires a caller-owned transaction.");
    }
}
