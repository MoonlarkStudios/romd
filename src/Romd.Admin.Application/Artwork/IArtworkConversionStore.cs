using Romd.Domain.Catalog;

namespace Romd.Admin.Application.Artwork;

/// <summary>A saved poster or hero whose delivery variants are still PNG.</summary>
public sealed record PngArtwork(int AssetId, int TitleId, ArtworkRole Role, int OriginalFileId);

/// <summary>Finds and replaces delivery variants saved before posters and heroes became WebP.</summary>
public interface IArtworkConversionStore
{
    /// <summary>PNG posters and heroes with an asset id above <paramref name="afterAssetId" />, in id order.</summary>
    Task<IReadOnlyList<PngArtwork>> ListPngAsync(int afterAssetId, int limit, CancellationToken ct);

    /// <summary>
    ///     Locks the title until the caller's transaction ends, then reports whether the asset still belongs to it,
    ///     keeps the same original and has PNG variants.
    /// </summary>
    Task<bool> LockPngAsync(PngArtwork artwork, CancellationToken ct);

    /// <summary>
    ///     Replaces the asset's variants in the caller's transaction, after <see cref="LockPngAsync" />. The asset, its
    ///     original and the title's selections are unchanged.
    /// </summary>
    Task StageVariantsAsync(int assetId, IReadOnlyList<RetainedArtworkFile> variants, CancellationToken ct);
}
