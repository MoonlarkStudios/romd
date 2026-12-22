using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Storage.Files;

namespace Romd.Admin.Application.Artwork;

/// <summary>Rebuilds one saved image's delivery variants from its retained original.</summary>
public sealed class ArtworkConversionService(IArtworkConversionStore store, IArtworkImageProcessor processor,
    IFileStorageService files, IUnitOfWork unitOfWork, ILogger<ArtworkConversionService> logger)
{
    /// <summary>Returns false when the artwork changed or was removed before the conversion could be saved.</summary>
    public async Task<ErrorOr<bool>> ConvertAsync(PngArtwork artwork, CancellationToken ct)
    {
        var original = await ReadOriginalAsync(artwork.OriginalFileId, ct);
        if (original is null)
            return Error.NotFound("Artwork.OriginalMissing", "The retained original is not in storage.");
        var image = await processor.ProcessAsync(original, artwork.Role, ct);
        if (image.IsError)
            return image.Errors;

        // Reading, encoding and compression finish before the title or file locks are acquired.
        await using var prepared = await PreparedArtwork.StageAsync(files, original, image.Value, ct);
        return await unitOfWork.ExecuteInTransactionAsync<bool>(async token =>
        {
            if (!await store.LockPngAsync(artwork, token))
                return false;
            var publication = await files.PublishStagedAsync(prepared.Files, token);
            if (publication.RequiresFlush)
                await unitOfWork.FlushAsync(token);
            var content = prepared.Retain(publication.ReadAfterFlush(), null, null);
            await store.StageVariantsAsync(artwork.AssetId, content.Variants, token);
            return true;
        }, logger, ct);
    }

    private async Task<byte[]?> ReadOriginalAsync(int fileId, CancellationToken ct)
    {
        await using var stream = await files.RetrieveByIdAsync(fileId, ct);
        if (stream is null)
            return null;
        using var buffer = new MemoryStream();
        await stream.CopyToAsync(buffer, ct);
        return buffer.ToArray();
    }
}
