using Microsoft.AspNetCore.StaticFiles;
using Romd.Consumer.Host.Testing;
using Romd.Host.Configuration;
using Romd.Host.Endpoints;
using Romd.Hosting;
using Romd.Hosting.Security;
using Romd.Hosting.Vfs;
using Romd.Infrastructure;
using Romd.Storage;
using Serilog;

Log.Logger = new LoggerConfiguration()
    .WriteTo.Console()
    .CreateBootstrapLogger();

try
{
    Log.Information("Starting ROMD consumer host");

    var builder = WebApplication.CreateBuilder(args);
    builder.UseRomdIngressListener();
    builder.Configuration.AddRomdSecretFiles(
        Environment.GetEnvironmentVariable(RomdSecretFilesExtensions.DirectoryVariable));

    await ConsumerHostTestStartupGate.WaitIfRequestedAsync(builder.Environment);

    builder.Host.UseSerilog((context, services, configuration) => configuration
        .ReadFrom.Configuration(context.Configuration)
        .ReadFrom.Services(services)
        .Enrich.FromLogContext()
        .Enrich.With<RomdLogRedactionEnricher>()
        .WriteTo.Console());

    var romdOptions = builder.Services.AddRomdOptions(
        builder.Configuration,
        builder.Environment,
        ProductionSecretValidator.Validate);
    builder.AddRomdStorage(romdOptions);

    builder.Services.AddRomdConsumerVfs(builder.Configuration);
    builder.Services
        .AddRomdForwardedHeaders(builder.Configuration)
        .AddRomdBrowserPlayback(builder.Configuration)
        .AddRomdDataProtection(romdOptions)
        .AddRomdConsumerInfrastructure(builder.Configuration)
        .AddRomdConsumerIdentity()
        .AddRomdConsumerAuth(romdOptions, builder.Configuration, builder.Environment)
        .AddRomdConsumerHttp(builder.Configuration, builder.Environment, "consumer-v1")
        .AddRomdReadinessSignal(builder.Configuration);

    var app = builder.Build();

    // Must run first so the proxy's X-Forwarded-Proto/Host are applied before request logging and OpenIddict.
    app.UseRomdForwardedHeaders();

    // Request logging wraps the exception handler, so it records the final enveloped status
    // instead of logging every handled exception a second time.
    app.UseSerilogRequestLogging();

    // Unhandled exceptions become sanitized ProblemDetails envelopes (no exception details).
    app.UseRomdExceptionHandling();
    app.UseRomdJsonCompression();
    app.UseRomdAssetCompression();

    app.UseRomdInteractiveAuthenticationForms();
    app.UseCors(RomdCorsPolicyNames.Consumer);
    app.UseAuthentication();
    app.UseAuthorization();

    // Unmatched /api routes and routing's 405/415 rejections answer with the shared envelope.
    app.UseRomdApiRoutingProblems();
    app.UseRomdQueryNameValidation();

    if (app.Environment.IsDevelopment())
    {
        app.MapOpenApi();
        app.UseSwaggerUI(options =>
        {
            options.SwaggerEndpoint("/openapi/consumer-v1.json", "ROMD Consumer API v1");
        });
    }

    app.MapRomdHealthCheck();
    app.MapRomdReadinessCheck();
    app.MapRomdOpenIddictEndpoints();
    app.MapGroup("/api").MapRomdConsumerHttp();
    app.MapArtworkDeliveryEndpoints();
    app.MapConsumerStorageEndpoints();
    app.MapConsumerVfsEndpoints();

    // EmulatorJS ships its core packages as `.data` files, which aren't in ASP.NET's default
    // content-type map and would otherwise 404. Map the extensions browser playback fetches.
    var staticContentTypes = new FileExtensionContentTypeProvider();
    staticContentTypes.Mappings[".data"] = "application/octet-stream";
    staticContentTypes.Mappings[".wasm"] = "application/wasm";
    // The consumer document owns cross-origin isolation. The player iframe
    // inherits it only when both documents opt in and the parent delegates it.
    var consumerFiles = new StaticFileOptions
    {
        ContentTypeProvider = staticContentTypes,
        OnPrepareResponse = context =>
        {
            var headers = context.Context.Response.Headers;
            if (context.Context.Request.Path.StartsWithSegments("/assets"))
            {
                // Vite puts a content hash in every name here, so the URL is the validator. Compression
                // skips responses with an ETag because the encoded bytes would need a different one.
                headers.CacheControl = "public, max-age=31536000, immutable";
                headers.Remove("ETag");
                return;
            }

            if (!string.Equals(context.File.Name, "index.html", StringComparison.OrdinalIgnoreCase))
            {
                headers.CacheControl = "no-cache";
                return;
            }

            // The portal chooses the player entry URL. Retaining an old document
            // can send a returning browser to a bundle retired during an upgrade.
            headers.CacheControl = "no-store";
            headers["Cross-Origin-Opener-Policy"] = "same-origin";
            headers["Cross-Origin-Embedder-Policy"] = "credentialless";
        }
    };
    app.UseStaticFiles(consumerFiles);

    // Match the consumer router on direct visits without intercepting API or missing asset requests.
    string[] consumerSpaRoutes =
    [
        "/", "login", "auth/callback", "library", "my-games", "play-later", "systems", "systems/{path:nonfile}",
        "player-controls", "connections", "sessions", "activity", "activity/sessions/{path:nonfile}",
        "titles/{*path:nonfile}", "collections/{*path:nonfile}"
    ];
    foreach (string route in consumerSpaRoutes)
        app.MapFallbackToFile(route, "index.html", consumerFiles);

    await app.RunRomdServerAsync();
}
catch (Exception ex)
{
    Log.Fatal(ex, "Application terminated unexpectedly");
    throw;
}
finally
{
    Log.CloseAndFlush();
}

namespace Romd.Consumer.Host
{
    public partial class Program;
}
