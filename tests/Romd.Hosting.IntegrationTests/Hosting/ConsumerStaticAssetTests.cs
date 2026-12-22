using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using Microsoft.AspNetCore.Mvc.Testing;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Hosting;

public sealed class ConsumerStaticAssetTests : IDisposable
{
    private static readonly string Payload = new('a', 4096);
    private readonly string _dataDirectory = Path.Combine(Path.GetTempPath(), $"romd-consumer-assets-{Guid.NewGuid():N}");
    private readonly WebApplicationFactory<Romd.Consumer.Host.Program> _factory;

    public ConsumerStaticAssetTests()
    {
        _factory = RomdHostTestFactory.Create<Romd.Consumer.Host.Program>(
            _dataDirectory, "Testing", "consumer-static-asset-test-secret-at-least-32-characters");
        string webRoot = Path.Combine(_dataDirectory, "wwwroot");
        Directory.CreateDirectory(Path.Combine(webRoot, "assets"));
        foreach (string asset in new[] { "index-abc123.js", "index-abc123.css", "Archivo-abc123.ttf", "logo-abc123.svg" })
            File.WriteAllText(Path.Combine(webRoot, "assets", asset), Payload);
        File.WriteAllText(Path.Combine(webRoot, "favicon.svg"), Payload);
    }

    public void Dispose()
    {
        _factory.Dispose();
        Directory.Delete(_dataDirectory, recursive: true);
    }

    [Theory]
    [InlineData("/assets/index-abc123.js")]
    [InlineData("/assets/index-abc123.css")]
    [InlineData("/assets/Archivo-abc123.ttf")]
    [InlineData("/assets/logo-abc123.svg")]
    public async Task GetAsset_GzipAccepted_CompressesAndCachesImmutably(string path)
    {
        using var client = _factory.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.AcceptEncoding.ParseAdd("gzip, deflate, br, zstd");
        using var response = await client.SendAsync(request);

        response.StatusCode.ShouldBe(HttpStatusCode.OK);
        response.Content.Headers.ContentEncoding.ShouldBe(["gzip"]);
        response.Headers.Vary.ShouldContain("Accept-Encoding");
        response.Headers.ETag.ShouldBeNull();
        ShouldBeImmutable(response);
        await using var gzip = new GZipStream(await response.Content.ReadAsStreamAsync(), CompressionMode.Decompress);
        using var reader = new StreamReader(gzip);
        (await reader.ReadToEndAsync()).ShouldBe(Payload);
    }

    [Fact]
    public async Task GetAsset_GzipNotAccepted_ServesIdentityBytesThatVaryByEncoding()
    {
        using var client = _factory.CreateClient();
        using var response = await client.GetAsync("/assets/index-abc123.js");

        response.Content.Headers.ContentEncoding.ShouldBeEmpty();
        response.Headers.Vary.ShouldContain("Accept-Encoding");
        ShouldBeImmutable(response);
        (await response.Content.ReadAsStringAsync()).ShouldBe(Payload);
    }

    [Fact]
    public async Task GetAsset_Range_ServesUncompressedPartialBytes()
    {
        using var client = _factory.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/assets/index-abc123.js");
        request.Headers.AcceptEncoding.ParseAdd("gzip");
        request.Headers.Range = new RangeHeaderValue(0, 9);
        using var response = await client.SendAsync(request);

        response.StatusCode.ShouldBe(HttpStatusCode.PartialContent);
        response.Content.Headers.ContentEncoding.ShouldBeEmpty();
        (await response.Content.ReadAsStringAsync()).ShouldBe(Payload[..10]);
    }

    [Fact]
    public async Task GetAsset_Missing_IsNotCachedAsImmutable()
    {
        using var client = _factory.CreateClient();
        using var response = await client.GetAsync("/assets/index-removed.js");

        response.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        response.Headers.CacheControl.ShouldBeNull();
    }

    [Theory]
    [InlineData("/", true)]
    [InlineData("/index.html", true)]
    [InlineData("/library", true)]
    [InlineData("/favicon.svg", false)]
    public async Task GetUnhashedFile_PreservesDocumentPolicyOnConditionalRequests(string path, bool isDocument)
    {
        using var client = _factory.CreateClient();
        using var response = await client.GetAsync(path);

        response.StatusCode.ShouldBe(HttpStatusCode.OK);
        var expectedCacheControl = isDocument ? "no-store" : "no-cache";
        response.Headers.CacheControl.ShouldNotBeNull().ToString().ShouldBe(expectedCacheControl);
        response.Headers.Contains("Cross-Origin-Opener-Policy").ShouldBe(isDocument);
        response.Headers.Contains("Cross-Origin-Embedder-Policy").ShouldBe(isDocument);

        using var revalidation = new HttpRequestMessage(HttpMethod.Get, path);
        revalidation.Headers.IfNoneMatch.Add(response.Headers.ETag.ShouldNotBeNull());
        using var unchanged = await client.SendAsync(revalidation);
        unchanged.StatusCode.ShouldBe(HttpStatusCode.NotModified);
        unchanged.Headers.CacheControl.ShouldNotBeNull().ToString().ShouldBe(expectedCacheControl);
        unchanged.Headers.Contains("Cross-Origin-Opener-Policy").ShouldBe(isDocument);
        unchanged.Headers.Contains("Cross-Origin-Embedder-Policy").ShouldBe(isDocument);
    }

    private static void ShouldBeImmutable(HttpResponseMessage response)
    {
        var cacheControl = response.Headers.CacheControl.ShouldNotBeNull();
        cacheControl.Public.ShouldBeTrue();
        cacheControl.MaxAge.ShouldBe(TimeSpan.FromDays(365));
        cacheControl.Extensions.ShouldContain(new NameValueHeaderValue("immutable"));
    }
}
