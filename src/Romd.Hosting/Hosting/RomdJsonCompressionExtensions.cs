using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;

namespace Romd.Hosting;

public static class RomdJsonCompressionExtensions
{
    public static IServiceCollection AddRomdJsonCompression(this IServiceCollection services)
    {
        services.AddSingleton<GzipCompressionProvider>();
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
                !context.Request.Path.StartsWithSegments("/api/download-tickets"),
            branch => branch.UseResponseCompression());

    private sealed class ValidatorPreservingCompressionProvider(IServiceProvider services,
        IOptions<ResponseCompressionOptions> options, GzipCompressionProvider gzip)
        : ResponseCompressionProvider(services, options), IResponseCompressionProvider
    {
        // Evaluate the response even for the default identity variant so caches see the same Vary header.
        bool IResponseCompressionProvider.CheckRequestAcceptsCompression(HttpContext context) => true;

        public override ICompressionProvider? GetCompressionProvider(HttpContext context)
        {
            // A server can ignore Range and produce a full JSON response. That response is still an identity variant.
            bool rangeRead = HttpMethods.IsGet(context.Request.Method) && context.Request.Headers.ContainsKey(HeaderNames.Range);
            if (rangeRead ||
                !StringWithQualityHeaderValue.TryParseList(context.Request.Headers.AcceptEncoding, out var codings))
                return null;

            // A wildcard only matches codings the client did not list explicitly.
            var gzipQuality = Quality(codings, "gzip") ?? Quality(codings, "*") ?? 0;
            return gzipQuality > 0 && gzipQuality >= (Quality(codings, "identity") ?? 0) ? gzip : null;
        }

        private static double? Quality(IEnumerable<StringWithQualityHeaderValue> codings, string coding) =>
            codings.Where(entry => entry.Value.Equals(coding, StringComparison.OrdinalIgnoreCase))
                .Select(entry => (double?)(entry.Quality ?? 1))
                .Min();

        // Changing the identity bytes would require a different strong validator.
        // Capability and credential responses use no-store and do not enter compression.
        public override bool ShouldCompressResponse(HttpContext context)
        {
            var headers = context.Response.Headers;
            if (headers.ContainsKey(HeaderNames.ETag) || context.Response.GetTypedHeaders().CacheControl?.NoStore == true ||
                !base.ShouldCompressResponse(context))
                return false;

            // Both full variants depend on Range, even when the endpoint itself ignores it.
            if (!headers.GetCommaSeparatedValues(HeaderNames.Vary)
                    .Any(value => value == "*" || value.Equals(HeaderNames.Range, StringComparison.OrdinalIgnoreCase)))
                headers.AppendCommaSeparatedValues(HeaderNames.Vary, HeaderNames.Range);

            return true;
        }
    }
}
