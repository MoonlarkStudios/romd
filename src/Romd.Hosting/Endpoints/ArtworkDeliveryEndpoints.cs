using Microsoft.Net.Http.Headers;
using Romd.Application.Common.Artwork;
using Romd.Application.Common.Ids;

namespace Romd.Host.Endpoints;

public static class ArtworkDeliveryEndpoints
{
    public static IEndpointRouteBuilder MapArtworkDeliveryEndpoints(this IEndpointRouteBuilder app)
    {
        // The version is the content hash, so a URL never changes meaning and can be kept for good.
        // Withdrawn artwork leaves the title data, so clients stop asking for its URL.
        app.MapGet("/artwork/{assetId}/{variantName}/{contentVersion}", ServeArtwork)
            .WithName("ServeArtwork")
            .WithTags("Storage")
            .AllowAnonymous();
        return app;
    }

    private static async Task<IResult> ServeArtwork(Sqid assetId, string variantName, string contentVersion,
        HttpContext context, IArtworkDelivery delivery, CancellationToken ct)
    {
        var artifact = await delivery.OpenAsync(assetId.Value, variantName, contentVersion, ct);
        if (artifact is null)
        {
            context.Response.Headers.CacheControl = "no-store";
            return ProblemResults.Problem(StatusCodes.Status404NotFound, ProblemCodes.DeliveryContentNotFound,
                "The artwork is unavailable.");
        }
        context.Response.GetTypedHeaders().CacheControl = new CacheControlHeaderValue
        {
            Public = true,
            MaxAge = TimeSpan.FromDays(365),
            Extensions = { new NameValueHeaderValue("immutable") }
        };
        context.Response.Headers.XContentTypeOptions = "nosniff";
        return Results.File(artifact.Content, artifact.ContentType,
            entityTag: new EntityTagHeaderValue($"\"{artifact.ContentHash}\""));
    }
}
