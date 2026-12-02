using System.IO.Compression;
using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Hosting;

public sealed class JsonResponseCompressionTests
{
    private const string Payload = "{\"message\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"}";

    [Theory]
    [InlineData("application/json")]
    [InlineData("application/problem+json")]
    public async Task Read_EligibleJsonAndGzipAccepted_CompressesTheSamePayload(string contentType)
    {
        await using var app = await StartAsync(contentType);
        using var client = CreateClient(app);
        using var response = await client.GetAsync("/api/probe");

        response.Content.Headers.ContentEncoding.ShouldBe(["gzip"]);
        response.Headers.Vary.ShouldContain("Accept-Encoding");
        await using var stream = await response.Content.ReadAsStreamAsync();
        await using var gzip = new GZipStream(stream, CompressionMode.Decompress);
        using var reader = new StreamReader(gzip);
        (await reader.ReadToEndAsync()).ShouldBe(Payload);
    }

    [Theory]
    [InlineData("/api/probe", "application/json", "\"identity\"", null, "gzip")]
    [InlineData("/api/probe", "application/json", null, "private, no-store", "gzip")]
    [InlineData("/api/probe", "application/octet-stream", null, null, "gzip")]
    [InlineData("/api/download-tickets/probe", "application/problem+json", null, null, "gzip")]
    [InlineData("/delivery/probe", "application/problem+json", null, null, "gzip")]
    [InlineData("/vfs/probe", "application/problem+json", null, null, "gzip")]
    public async Task Read_IneligibleForGzip_PreservesIdentityBytesAndHeaders(string path, string contentType, string? etag,
        string? cacheControl, string acceptEncoding)
    {
        await using var app = await StartAsync(contentType, etag, cacheControl);
        using var client = CreateClient(app, acceptEncoding);
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        using var response = await client.SendAsync(request);

        response.Content.Headers.ContentEncoding.ShouldBeEmpty();
        (response.Headers.ETag?.ToString()).ShouldBe(etag);
        (await response.Content.ReadAsStringAsync()).ShouldBe(Payload);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("gzip;q=0")]
    [InlineData("gzip;q=0, *;q=1")]
    [InlineData("*;q=1, gzip;q=0")]
    [InlineData("gzip;q=0.2, *;q=1, identity;q=0.8")]
    [InlineData("*;q=1, identity;q=0.8, gzip;q=0.2")]
    public async Task Read_IdentityVariant_StillVariesByAcceptEncoding(string? acceptEncoding)
    {
        await using var app = await StartAsync("application/json");
        using var client = CreateClient(app, acceptEncoding);
        using var response = await client.GetAsync("/api/probe");

        response.Content.Headers.ContentEncoding.ShouldBeEmpty();
        response.Headers.Vary.ShouldContain("Accept-Encoding");
        (await response.Content.ReadAsStringAsync()).ShouldBe(Payload);
    }

    [Theory]
    [InlineData("identity;q=0.8, *;q=0.1, gzip;q=0.9")]
    [InlineData("identity;q=0.8, gzip;q=0.9, *;q=0.1")]
    [InlineData("br, *;q=0.8, identity;q=0.5")]
    public async Task Read_GzipPreferred_CompressesRegardlessOfWildcardOrder(string acceptEncoding)
    {
        await using var app = await StartAsync("application/json");
        using var client = CreateClient(app, acceptEncoding);
        using var response = await client.GetAsync("/api/probe");

        response.Content.Headers.ContentEncoding.ShouldBe(["gzip"]);
        response.Headers.Vary.ShouldContain("Accept-Encoding");
    }

    [Theory]
    [InlineData("bytes=0-1")]
    [InlineData("items=0-1")]
    public async Task Read_FullJsonResponseToIgnoredRange_NegotiatesNormally(string range)
    {
        await using var app = await StartAsync("application/json");
        using var client = CreateClient(app);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/probe");
        request.Headers.Range = System.Net.Http.Headers.RangeHeaderValue.Parse(range);
        using var response = await client.SendAsync(request);

        response.StatusCode.ShouldBe(HttpStatusCode.OK);
        response.Content.Headers.ContentEncoding.ShouldBe(["gzip"]);
        response.Headers.Vary.ShouldContain("Accept-Encoding");
        response.Headers.Vary.ShouldNotContain("Range");
    }

    [Fact]
    public async Task Read_ActualPartialResponse_PreservesTheRangeBytes()
    {
        await using var app = await StartAsync("application/json", contentRange: $"bytes 0-{Payload.Length - 1}/{Payload.Length + 2}");
        using var client = CreateClient(app);
        using var response = await client.GetAsync("/api/probe");

        response.StatusCode.ShouldBe(HttpStatusCode.PartialContent);
        response.Content.Headers.ContentEncoding.ShouldBeEmpty();
        (await response.Content.ReadAsStringAsync()).ShouldBe(Payload);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Head_IgnoresRangeWhenSelectingEncoding(bool hasRange)
    {
        await using var app = await StartAsync("application/json");
        using var client = CreateClient(app);
        using var request = new HttpRequestMessage(HttpMethod.Head, "/api/probe");
        if (hasRange)
            request.Headers.Range = new(0, 1);
        using var response = await client.SendAsync(request);

        response.StatusCode.ShouldBe(HttpStatusCode.OK);
        response.Content.Headers.ContentEncoding.ShouldBe(["gzip"]);
    }

    [Fact]
    public async Task Read_FrameworkBindingFailure_PreservesNoStoreProblemWithoutCompression()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddRomdHttpContract().AddRomdJsonCompression();
        await using var app = builder.Build();
        app.UseRomdExceptionHandling();
        app.UseRomdJsonCompression();
        app.MapGet("/api/binding", (int page) => Results.Ok(page));
        await app.StartAsync();

        using var client = CreateClient(app);
        using var response = await client.GetAsync("/api/binding?page=invalid");

        response.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        response.Content.Headers.ContentType?.MediaType.ShouldBe("application/problem+json");
        response.Headers.CacheControl?.NoStore.ShouldBe(true);
        response.Content.Headers.ContentEncoding.ShouldBeEmpty();
    }

    private static async Task<WebApplication> StartAsync(string contentType, string? etag = null, string? cacheControl = null,
        string? contentRange = null)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddRomdJsonCompression();
        var app = builder.Build();
        app.UseRomdJsonCompression();
        app.Run(async context =>
        {
            context.Response.ContentType = contentType;
            if (etag is not null)
                context.Response.Headers.ETag = etag;
            if (cacheControl is not null)
                context.Response.Headers.CacheControl = cacheControl;
            if (contentRange is not null)
            {
                context.Response.StatusCode = StatusCodes.Status206PartialContent;
                context.Response.Headers.ContentRange = contentRange;
            }
            await context.Response.WriteAsync(Payload);
        });
        await app.StartAsync();
        return app;
    }

    private static HttpClient CreateClient(WebApplication app, string? acceptEncoding = "gzip")
    {
        var client = app.GetTestClient();
        client.BaseAddress = new Uri("https://localhost");
        if (acceptEncoding is not null)
            client.DefaultRequestHeaders.AcceptEncoding.ParseAdd(acceptEncoding);
        return client;
    }
}
