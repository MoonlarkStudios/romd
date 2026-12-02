using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Romd.Domain.Identity;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Endpoints;

[Collection(IntegrationTestCollection.Name)]
public sealed class S5cDownloadTicketHttpTests(IntegrationTestFixture fixture)
{
    [Theory]
    [InlineData("")]
    [InlineData("not-an-id")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    [InlineData("AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA")]
    [InlineData("11111111111111111111111111111111")]
    public async Task ExportJob_NoncanonicalOrEmptyGuid_IsAttributed400(string id)
    {
        using var client = fixture.CreateAuthenticatedClient();
        using var response = await client.PostAsJsonAsync("/api/download-tickets", new { target = "ExportJob", id });
        using var problem = await ProblemEnvelope.ReadAsync(response, 400, "Export.InvalidDownloadTicket");
        problem.RootElement.GetProperty("errors").EnumerateObject().Select(field => field.Name).ShouldBe(["id"]);
    }
    [Theory]
    [InlineData("original")]
    [InlineData("rvz")]
    [InlineData("")]
    [InlineData("unknown")]
    public async Task ExportJob_AnyNonnullFormat_IsAttributed400(string format)
    {
        using var client = fixture.CreateAuthenticatedClient();
        using var response = await client.PostAsJsonAsync("/api/download-tickets", new { target = "ExportJob", id = Guid.NewGuid().ToString("D"), format });
        using var problem = await ProblemEnvelope.ReadAsync(response, 400, "Export.InvalidDownloadTicket");
        problem.RootElement.GetProperty("errors").EnumerateObject().Select(field => field.Name).ShouldBe(["format"]);
    }
    [Fact]
    public async Task ExportJob_OmittedOrNullFormat_CreatesPrivateCanonicalRedeemableTicket()
    {
        string path = Path.Combine(Path.GetTempPath(), $"romd-s5c-ticket-{Guid.NewGuid():N}.zip");
        try
        {
            await File.WriteAllBytesAsync(path, [1, 2, 3]);
            var job = Completed(path);
            await SeedAsync(ExportJobEntity.FromDomain(job));
            using var client = fixture.CreateAuthenticatedClient();
            using var anonymous = fixture.CreateClient();
            string? issuedUrl = null;
            foreach (bool explicitNull in new[] { false, true })
            {
                var body = new Dictionary<string, object?> { ["target"] = "ExportJob", ["id"] = job.Id.ToString("D") };
                if (explicitNull)
                    body["format"] = null;
                using var response = await client.PostAsJsonAsync("/api/download-tickets", body);
                ((int)response.StatusCode).ShouldBe(201);
                response.Headers.CacheControl!.Private.ShouldBeTrue();
                response.Headers.CacheControl.NoStore.ShouldBeTrue();
                response.Headers.Location!.OriginalString.StartsWith("/api/download-tickets/", StringComparison.Ordinal).ShouldBeTrue();
                using var ticket = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                string url = ticket.RootElement.GetProperty("downloadUrl").GetString()!;
                (response.Headers.Location.OriginalString == url).ShouldBeTrue();
                if (issuedUrl is not null)
                    url.ShouldBe(issuedUrl);
                issuedUrl = url;
                (await anonymous.GetByteArrayAsync(url)).ShouldBe(new byte[] { 1, 2, 3 });
            }
        }
        finally { File.Delete(path); }
    }
    [Fact]
    public async Task ExportJob_RangeWithCurrentOrStaleIfRange_ResumesOnlyTheCurrentArchive()
    {
        string path = Path.Combine(Path.GetTempPath(), $"romd-export-{Guid.NewGuid():N}.zip");
        byte[] bytes = [1, 2, 3, 4, 5];
        try
        {
            await File.WriteAllBytesAsync(path, bytes);
            var lastModified = DateTimeOffset.UtcNow.AddMinutes(-1);
            lastModified = DateTimeOffset.FromUnixTimeSeconds(lastModified.ToUnixTimeSeconds());
            File.SetLastWriteTimeUtc(path, lastModified.UtcDateTime);
            var job = Completed(path);
            await SeedAsync(ExportJobEntity.FromDomain(job));
            using var admin = fixture.CreateAuthenticatedClient();
            using var created = await admin.PostAsJsonAsync("/api/download-tickets", new { target = "ExportJob", id = job.Id.ToString("D") });
            created.StatusCode.ShouldBe(HttpStatusCode.Created);
            var url = created.Headers.Location.ShouldNotBeNull();
            using var anonymous = fixture.CreateClient();
            using var original = await anonymous.GetAsync(url);
            original.StatusCode.ShouldBe(HttpStatusCode.OK);
            var etag = original.Headers.ETag.ShouldNotBeNull();
            etag.IsWeak.ShouldBeFalse();
            original.Content.Headers.LastModified.ShouldBe(lastModified);
            original.Headers.AcceptRanges.ShouldBe(["bytes"]);

            using var resume = new HttpRequestMessage(HttpMethod.Get, url);
            resume.Headers.Range = new RangeHeaderValue(2, 3);
            resume.Headers.IfRange = new RangeConditionHeaderValue(etag);
            using var resumed = await anonymous.SendAsync(resume);
            resumed.StatusCode.ShouldBe(HttpStatusCode.PartialContent);
            resumed.Content.Headers.ContentRange!.ToString().ShouldBe("bytes 2-3/5");
            (await resumed.Content.ReadAsByteArrayAsync()).ShouldBe(bytes[2..4]);

            using var stale = new HttpRequestMessage(HttpMethod.Get, url);
            stale.Headers.Range = new RangeHeaderValue(2, 3);
            stale.Headers.IfRange = new RangeConditionHeaderValue(new EntityTagHeaderValue("\"old-attempt\""));
            using var full = await anonymous.SendAsync(stale);
            full.StatusCode.ShouldBe(HttpStatusCode.OK);
            full.Content.Headers.ContentRange.ShouldBeNull();
            (await full.Content.ReadAsByteArrayAsync()).ShouldBe(bytes);

            foreach (int delta in new[] { -1, 0, 1 })
            {
                using var date = new HttpRequestMessage(HttpMethod.Get, url);
                date.Headers.Range = new RangeHeaderValue(2, null);
                date.Headers.IfRange = new RangeConditionHeaderValue(lastModified.AddSeconds(delta));
                using var dated = await anonymous.SendAsync(date);
                dated.StatusCode.ShouldBe(delta == 0 ? HttpStatusCode.PartialContent : HttpStatusCode.OK);
                dated.Headers.AcceptRanges.ShouldBe(["bytes"]);
                (await dated.Content.ReadAsByteArrayAsync()).ShouldBe(delta == 0 ? bytes[2..] : bytes);
            }

            using var suffix = new HttpRequestMessage(HttpMethod.Get, url);
            suffix.Headers.Range = new RangeHeaderValue(null, 2);
            using var suffixResponse = await anonymous.SendAsync(suffix);
            suffixResponse.StatusCode.ShouldBe(HttpStatusCode.PartialContent);
            (await suffixResponse.Content.ReadAsByteArrayAsync()).ShouldBe(bytes[^2..]);

            using var cached = new HttpRequestMessage(HttpMethod.Get, url);
            cached.Headers.IfNoneMatch.Add(etag);
            cached.Headers.IfModifiedSince = lastModified.AddSeconds(-1);
            using var notModified = await anonymous.SendAsync(cached);
            notModified.StatusCode.ShouldBe(HttpStatusCode.NotModified);
            (await notModified.Content.ReadAsByteArrayAsync()).ShouldBeEmpty();
            notModified.Headers.ETag.ShouldBe(etag);

            using var current = new HttpRequestMessage(HttpMethod.Get, url);
            current.Headers.IfMatch.Add(etag);
            current.Headers.IfUnmodifiedSince = lastModified.AddSeconds(-1);
            current.Headers.Range = new RangeHeaderValue(2, 3);
            using var matchedRange = await anonymous.SendAsync(current);
            matchedRange.StatusCode.ShouldBe(HttpStatusCode.PartialContent);
            (await matchedRange.Content.ReadAsByteArrayAsync()).ShouldBe(bytes[2..4]);

            using var bothTags = new HttpRequestMessage(HttpMethod.Get, url);
            bothTags.Headers.IfMatch.Add(etag);
            bothTags.Headers.IfNoneMatch.Add(etag);
            using var bothTagsResponse = await anonymous.SendAsync(bothTags);
            bothTagsResponse.StatusCode.ShouldBe(HttpStatusCode.NotModified);

            using var needsMatch = new HttpRequestMessage(HttpMethod.Get, url);
            needsMatch.Headers.IfMatch.Add(new EntityTagHeaderValue("\"old-attempt\""));
            needsMatch.Headers.IfNoneMatch.Add(etag);
            using var mismatch = await anonymous.SendAsync(needsMatch);
            using var mismatchProblem = await ProblemEnvelope.ReadAsync(mismatch, 412, "Export.DownloadPreconditionFailed");

            using var malformed = new HttpRequestMessage(HttpMethod.Get, url);
            malformed.Headers.TryAddWithoutValidation("If-Match", "unquoted");
            using var badHeader = await anonymous.SendAsync(malformed);
            using var headerProblem = await ProblemEnvelope.ReadAsync(badHeader, 400, "Request.InvalidParameter");
            headerProblem.RootElement.GetProperty("errors").TryGetProperty("If-Match", out _).ShouldBeTrue();

            using var pastEof = new HttpRequestMessage(HttpMethod.Get, url);
            pastEof.Headers.Range = new RangeHeaderValue(bytes.Length, null);
            using var beyond = await anonymous.SendAsync(pastEof);
            beyond.Content.Headers.ContentRange!.ToString().ShouldBe("bytes */5");
            using var rangeProblem = await ProblemEnvelope.ReadAsync(beyond, 416, "Export.DownloadRangeNotSatisfiable");

            foreach (string range in new[] { "bytes=not-a-range", "bytes=0-0,2-3", "items=0-0", "items=50-100" })
            {
                using var unsupportedRange = new HttpRequestMessage(HttpMethod.Get, url);
                unsupportedRange.Headers.TryAddWithoutValidation("Range", range);
                using var entireArchive = await anonymous.SendAsync(unsupportedRange);
                entireArchive.StatusCode.ShouldBe(HttpStatusCode.OK);
                entireArchive.Content.Headers.ContentRange.ShouldBeNull();
                (await entireArchive.Content.ReadAsByteArrayAsync()).ShouldBe(bytes);
            }

            using var upperCaseRange = new HttpRequestMessage(HttpMethod.Get, url);
            upperCaseRange.Headers.TryAddWithoutValidation("Range", "BYTES=1-2");
            using var upperCaseResponse = await anonymous.SendAsync(upperCaseRange);
            upperCaseResponse.StatusCode.ShouldBe(HttpStatusCode.PartialContent);
            upperCaseResponse.Content.Headers.ContentRange!.ToString().ShouldBe("bytes 1-2/5");
            (await upperCaseResponse.Content.ReadAsByteArrayAsync()).ShouldBe(bytes[1..3]);
        }
        finally { File.Delete(path); }
    }

    [Fact]
    public async Task ExportJob_FutureFileTimestamp_KeepsCompletionValidatorAsClockAdvances()
    {
        string path = Path.Combine(Path.GetTempPath(), $"romd-future-timestamp-export-{Guid.NewGuid():N}.zip");
        var now = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.AddDays(2).ToUnixTimeSeconds());
        var completedAt = now.AddMinutes(-2);
        var clock = new AdvanceableClock(now);
        try
        {
            await File.WriteAllBytesAsync(path, [1, 2, 3]);
            File.SetLastWriteTimeUtc(path, now.AddMinutes(1).UtcDateTime);
            var job = Completed(path, completedAt);
            await SeedAsync(ExportJobEntity.FromDomain(job));
            await using var host = fixture.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<TimeProvider>();
                services.AddSingleton<TimeProvider>(clock);
            }));
            using var admin = host.CreateClient().WithTestUser(Guid.NewGuid(), roles: [RomdRoleType.Admin]);
            using var anonymous = host.CreateClient();
            using var created = await admin.PostAsJsonAsync("/api/download-tickets", new { target = "ExportJob", id = job.Id.ToString("D") });
            created.StatusCode.ShouldBe(HttpStatusCode.Created);
            var url = created.Headers.Location.ShouldNotBeNull();
            using var first = await anonymous.GetAsync(url);
            first.StatusCode.ShouldBe(HttpStatusCode.OK);
            first.Content.Headers.LastModified.ShouldBe(completedAt);

            using var unchanged = new HttpRequestMessage(HttpMethod.Get, url);
            unchanged.Headers.IfModifiedSince = now;
            using var second = await anonymous.SendAsync(unchanged);
            second.StatusCode.ShouldBe(HttpStatusCode.NotModified);
            second.Content.Headers.LastModified.ShouldBe(completedAt);
            second.Headers.ETag.ShouldBe(first.Headers.ETag);

            clock.UtcNow = now.AddMinutes(2);
            using var resume = new HttpRequestMessage(HttpMethod.Get, url);
            resume.Headers.Range = new(1, 1);
            resume.Headers.IfRange = new(first.Content.Headers.LastModified!.Value);
            using var resumed = await anonymous.SendAsync(resume);
            resumed.StatusCode.ShouldBe(HttpStatusCode.PartialContent);
            resumed.Content.Headers.LastModified.ShouldBe(completedAt);
            (await resumed.Content.ReadAsByteArrayAsync()).ShouldBe([2]);
        }
        finally { File.Delete(path); }
    }

    [Fact]
    public async Task ExportJob_RetainedFilePastCutoff_StatusAndIssuanceBothRejectDownload()
    {
        string path = Path.Combine(Path.GetTempPath(), $"romd-expired-export-{Guid.NewGuid():N}.zip");
        try
        {
            await File.WriteAllBytesAsync(path, [1, 2, 3]);
            var job = Completed(path, DateTimeOffset.UtcNow.AddHours(-24));
            await SeedAsync(ExportJobEntity.FromDomain(job));
            using var admin = fixture.CreateAuthenticatedClient();

            using var status = await admin.GetAsync($"/api/jobs/{job.Id:D}");
            status.StatusCode.ShouldBe(HttpStatusCode.OK);
            using var payload = JsonDocument.Parse(await status.Content.ReadAsStringAsync());
            payload.RootElement.GetProperty("hasDownload").GetBoolean().ShouldBeFalse();
            using var issue = await admin.PostAsJsonAsync("/api/download-tickets", new { target = "ExportJob", id = job.Id.ToString("D") });
            using var problem = await ProblemEnvelope.ReadAsync(issue, 404, "Export.NotFound");
            File.Exists(path).ShouldBeTrue();
        }
        finally { File.Delete(path); }
    }

    [Theory]
    [InlineData(RomdRoleType.User)]
    [InlineData(RomdRoleType.Manager)]
    public async Task ExportJob_ForeignCreatorOrNonadminManager_PreservesSpecialized403(RomdRoleType role)
    {
        var job = Completed(Path.Combine(Path.GetTempPath(), "not-needed-before-authorization.zip"));
        await SeedAsync(ExportJobEntity.FromDomain(job));
        using var client = fixture.CreateClient().WithTestUser(Guid.NewGuid(), roles: [role]);
        using var response = await client.PostAsJsonAsync("/api/download-tickets", new { target = "ExportJob", id = job.Id.ToString("D") });
        using var problem = await ProblemEnvelope.ReadAsync(response, 403, "Export.AccessDenied");
    }
    [Theory]
    [InlineData("unknown")]
    [InlineData("wrong-family")]
    [InlineData("nonterminal")]
    [InlineData("missing-file")]
    public async Task ExportJob_UnavailableArtifact_Is404(string reason)
    {
        Guid id = Guid.NewGuid();
        if (reason == "wrong-family")
        { var upload = UploadJob.Create("not-export.zip", createdAt: DateTimeOffset.UtcNow); upload.Fail("Read-only wrong-family fixture.", failedAt: DateTimeOffset.UtcNow); await SeedAsync(UploadJobEntity.FromDomain(upload)); id = upload.Id; }
        if (reason == "nonterminal")
        { var job = ExportJob.CreateAllCatalog(createdAt: DateTimeOffset.UtcNow); job.Start("s5c-nonterminal-fixture", startedAt: DateTimeOffset.UtcNow); await SeedAsync(ExportJobEntity.FromDomain(job)); id = job.Id; }
        if (reason == "missing-file")
        { var job = Completed(Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N") + ".zip")); await SeedAsync(ExportJobEntity.FromDomain(job)); id = job.Id; }
        using var client = fixture.CreateAuthenticatedClient();
        using var response = await client.PostAsJsonAsync("/api/download-tickets", new { target = "ExportJob", id = id.ToString("D") });
        using var problem = await ProblemEnvelope.ReadAsync(response, 404, "Export.NotFound");
    }
    private static ExportJob Completed(string path, DateTimeOffset? completedAt = null)
    {
        var finished = completedAt ?? DateTimeOffset.UtcNow;
        var job = ExportJob.CreateAllCatalog(createdAt: finished.AddMinutes(-2));
        job.Start("ticket-test", startedAt: finished.AddMinutes(-1));
        job.BeginPackaging();
        job.BeginStoring();
        job.SetExportPath(path);
        job.Complete(completedAt: finished);
        return job;
    }
    private async Task SeedAsync(JobEntity row)
    {
        using var scope = fixture.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        db.Add(row);
        await db.SaveChangesAsync();
    }

    private sealed class AdvanceableClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset UtcNow { get; set; } = now;

        public override DateTimeOffset GetUtcNow() => UtcNow;
    }
}
