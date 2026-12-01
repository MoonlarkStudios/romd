using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;

namespace Romd.Hosting;

public static class RomdJsonCompressionExtensions
{
    public static IServiceCollection AddRomdJsonCompression(this IServiceCollection services)
    {
        services.AddSingleton<IResponseCompressionProvider, ValidatorPreservingCompressionProvider>();
        return services.AddResponseCompression(options =>
        {
            options.EnableForHttps = true;
            options.MimeTypes = ["application/json", "application/problem+json"];
            options.Providers.Add<GzipCompressionProvider>();
        });
    }

    public static IApplicationBuilder UseRomdJsonCompression(this IApplicationBuilder app) =>
        app.UseWhen(context =>
                (HttpMethods.IsGet(context.Request.Method) || HttpMethods.IsHead(context.Request.Method)) &&
                context.Request.Path.StartsWithSegments("/api") &&
                !context.Request.Path.StartsWithSegments("/api/download-tickets") &&
                !context.Request.Headers.ContainsKey(HeaderNames.Range),
            branch => branch.UseResponseCompression());

    private sealed class ValidatorPreservingCompressionProvider(IServiceProvider services, IOptions<ResponseCompressionOptions> options)
        : ResponseCompressionProvider(services, options)
    {
        public override bool ShouldCompressResponse(HttpContext context) =>
            // Changing the identity bytes would require a different strong validator.
            // Capability and credential responses use no-store and do not enter compression.
            !context.Response.Headers.ContainsKey(HeaderNames.ETag) &&
            context.Response.GetTypedHeaders().CacheControl?.NoStore != true &&
            base.ShouldCompressResponse(context);
    }
}
