using Hangfire;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Artwork;
using Romd.Application.Common.Jobs;

namespace Romd.Infrastructure.Jobs;

/// <summary>
///     Converts posters and heroes saved as PNG to the current delivery format. The PNG variants are the durable record
///     of remaining work and each image commits on its own, so an interrupted sweep continues at the next run and a
///     finished library costs one query. One unreadable image never blocks the others. The daily orphaned-file cleanup
///     reclaims the replaced PNG files.
/// </summary>
public sealed class ArtworkConversionSweepJob(IServiceScopeFactory scopes, ILogger<ArtworkConversionSweepJob> logger)
{
    internal const int BatchSize = 100;

    [AutomaticRetry(Attempts = 0)]
    [DisableConcurrentExecution(timeoutInSeconds: 0)]
    [Queue(JobQueues.Default)]
    public async Task ExecuteAsync(CancellationToken cancellationToken)
    {
        var converted = 0;
        var failed = 0;
        var batch = await ListAsync(0, cancellationToken);
        while (batch.Count > 0)
        {
            foreach (var artwork in batch)
            {
                switch (await TryConvertAsync(artwork, cancellationToken))
                {
                    case true:
                        converted++;
                        break;
                    case null:
                        failed++;
                        break;
                }
            }
            batch = await ListAsync(batch[^1].AssetId, cancellationToken);
        }
        if (converted + failed > 0)
            logger.LogInformation("Converted {Converted} saved images to WebP; {Failed} could not be converted",
                converted, failed);
    }

    private async Task<IReadOnlyList<PngArtwork>> ListAsync(int afterAssetId, CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<IArtworkConversionStore>()
            .ListPngAsync(afterAssetId, BatchSize, ct);
    }

    /// <summary>True when converted, false when the artwork changed meanwhile, null when it failed.</summary>
    private async Task<bool?> TryConvertAsync(PngArtwork artwork, CancellationToken ct)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var result = await scope.ServiceProvider.GetRequiredService<ArtworkConversionService>().ConvertAsync(artwork, ct);
            if (!result.IsError)
                return result.Value;
            logger.LogWarning("Could not convert artwork {AssetId} of title {TitleId}: {Error}",
                artwork.AssetId, artwork.TitleId, result.FirstError.Code);
        }
        catch (Exception exception) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning(exception, "Could not convert artwork {AssetId} of title {TitleId}",
                artwork.AssetId, artwork.TitleId);
        }
        return null;
    }
}
