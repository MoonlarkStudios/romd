using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using NSubstitute;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Commands.AcceptUpload;
using Romd.Admin.Application.Ingestion.Preparation;
using Romd.Admin.Application.Ingestion.Import.Commands.ImportFromPath;
using Romd.Admin.Application.Ingestion.Import.Queries.ListImportFolders;
using Romd.Contracts.Management.Models;
using Job = Romd.Domain.Jobs.Job;
using UploadJob = Romd.Domain.Jobs.UploadJob;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Titles;
using Romd.Application.Common.Configuration;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Application.Common.Security;
using Romd.Domain.Jobs;
using Romd.Host.Endpoints;
using Romd.Host.Authorization;
using Romd.Host.Configuration;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure.Jobs;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Hosting;

/// <summary>
///     Exercises real endpoint binding on Kestrel with small file limits, the real job workspace and
///     no database. Uploads stream the <c>file</c> part straight into the workspace.
/// </summary>
public sealed class MultipartUploadBoundaryTests : IDisposable
{
    private const int FileLimit = 1024 * 1024;
    private const int MultipartAllowance = 2 * 1024 * 1024;
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(10);
    private readonly string _root = Directory.CreateTempSubdirectory("romd-multipart-boundary-").FullName;

    [Theory]
    [InlineData("/api/upload")]
    [InlineData("/api/upload/rom")]
    public async Task Upload_FileExactlyAtLimit_IsAccepted(string route)
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var form = Multipart(FileLimit);

        using var response = await client.PostAsync(route, form);

        response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        body.RootElement.EnumerateObject().Select(property => property.Name).ShouldBe(["jobId"]);
        var jobId = body.RootElement.GetProperty("jobId").GetGuid();
        response.Headers.Location?.OriginalString.ShouldBe($"/api/jobs/{jobId}");
        response.Headers.ETag.ShouldBeNull();
        await app.Services.GetRequiredService<IUploadWorkspacePreparation>().Received(1).PrepareAsync(
            Arg.Is<JobWorkspaceInput>(input => input.FileName == "game.rom"), Arg.Any<Stream>(),
            Arg.Any<IJobWorkspaceLease>(), Arg.Any<CancellationToken>());
        await app.Services.GetRequiredService<IUploadJobAcceptance>().Received(1).AddStagedAsync(
            Arg.Any<UploadJob>(), Arg.Any<CancellationToken>());
        new FileInfo(InputPath(jobId, "game.rom")).Length.ShouldBe(FileLimit);
    }

    [Theory]
    [InlineData("/api/upload")]
    [InlineData("/api/upload/rom")]
    public async Task Upload_FileAboveLimitWithinBodyAllowance_IsRejectedMidStreamWithoutWorkspace(string route)
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var form = Multipart(FileLimit + 1);

        using var response = await client.PostAsync(route, form);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Upload.FileTooLarge");
        body.RootElement.GetProperty("errors").EnumerateObject().Select(property => property.Name).ShouldBe(["file"]);
        await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        await app.Services.GetRequiredService<IFileClassifier>().DidNotReceiveWithAnyArgs()
            .ClassifyAsync(default!, default!, default);
        Workspaces().ShouldBeEmpty();
    }

    [Theory]
    [InlineData("/api/upload?maxParallelRoms=0&trackedOnly=true", false, "Upload.FileRequired", "file")]
    [InlineData("/api/upload?maxParallelRoms=0&trackedOnly=true", true, "Upload.InvalidConcurrency", "maxParallelRoms")]
    [InlineData("/api/upload?requestId=00000000-0000-0000-0000-000000000000&trackedOnly=true", true, "Upload.InvalidIdentity", "requestId")]
    [InlineData("/api/upload?trackedOnly=true", true, "Upload.NoTrackedTitles", "trackedOnly")]
    [InlineData("/api/upload/rom?trackedOnly=true", true, "Upload.NoTrackedTitles", "trackedOnly")]
    public async Task Upload_ValidationPrecedencePreservesExactProblemFields(string route, bool file, string code, string field)
    {
        await using var app = await StartAppAsync(classification: FileType.Dat);
        using var client = CreateClient(app);
        using var form = file ? Multipart(FileLimit) : new MultipartFormDataContent();
        if (!file)
            form.Add(new StringContent("present"), "ordinaryField");

        using var response = await client.PostAsync(route, form);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, code);
        body.RootElement.GetProperty("errors").EnumerateObject().Select(property => property.Name).ShouldBe([field]);
        response.Headers.Location.ShouldBeNull();
        response.Headers.ETag.ShouldBeNull();
        await app.Services.GetRequiredService<IFileClassifier>().DidNotReceiveWithAnyArgs().ClassifyAsync(default!, default!, default);
        await app.Services.GetRequiredService<IUploadWorkspacePreparation>().DidNotReceiveWithAnyArgs().PrepareAsync(default!, default!, default!, default);
    }

    [Theory]
    [InlineData("/api/upload")]
    [InlineData("/api/upload/rom")]
    [InlineData("/api/upload/dat")]
    public async Task Upload_EmptyFile_IsRequiredWithoutWorkspace(string route)
    {
        await using var app = await StartAppAsync(classification: FileType.Dat);
        using var client = CreateClient(app);
        using var form = Multipart(0);

        using var response = await client.PostAsync(route, form);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Upload.FileRequired");
        await app.Services.GetRequiredService<IFileClassifier>().DidNotReceiveWithAnyArgs().ClassifyAsync(default!, default!, default);
        await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        Workspaces().ShouldBeEmpty();
    }

    [Theory]
    [InlineData("/api/upload/dat", FileType.Rom, false, "Upload.InvalidDatFile")]
    [InlineData("/api/upload/dat", FileType.Archive, false, "Upload.InvalidDatFile")]
    [InlineData("/api/upload/dat", FileType.Unknown, false, "Upload.InvalidDatFile")]
    [InlineData("/api/upload/dat", FileType.Dat, true, null)]
    [InlineData("/api/upload/rom", FileType.Dat, false, "Upload.InvalidRomFile")]
    [InlineData("/api/upload/rom", FileType.Unknown, true, null)]
    [InlineData("/api/upload/rom", FileType.Archive, true, null)]
    public async Task Upload_ClassificationReadsTheWorkspaceCopyAndKeepsDatOnlyAndRomNonDatRules(
        string route, FileType classification, bool accepted, string? code)
    {
        await using var app = await StartAppAsync(classification: classification);
        using var client = CreateClient(app);
        using var form = Multipart(FileLimit);

        using var response = await client.PostAsync(route, form);

        response.StatusCode.ShouldBe(accepted ? HttpStatusCode.Accepted : HttpStatusCode.BadRequest);
        await app.Services.GetRequiredService<IFileClassifier>().Received(1).ClassifyAsync(Arg.Any<Stream>(), "game.rom", Arg.Any<CancellationToken>());
        app.Services.GetRequiredService<Observations>().Classified.ShouldHaveSingleItem().ShouldBe((true, (long)FileLimit));
        if (accepted)
            Workspaces().ShouldHaveSingleItem();
        else
        {
            using var body = await ProblemEnvelope.ReadAsync(response, 400, code!);
            body.RootElement.GetProperty("errors").EnumerateObject().Select(property => property.Name).ShouldBe(["file"]);
            await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
            Workspaces().ShouldBeEmpty();
        }
    }

    [Theory]
    [InlineData("/api/upload")]
    [InlineData("/api/upload/rom")]
    public async Task Upload_RequestAboveBodyAllowance_IsRejectedByKestrel(string route)
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        client.DefaultRequestHeaders.ExpectContinue = true;
        using var form = Multipart(FileLimit + MultipartAllowance);

        using var response = await client.PostAsync(route, form);

        using var body = await ProblemEnvelope.ReadAsync(response, 413, "Request.PayloadTooLarge");
        Workspaces().ShouldBeEmpty();
    }

    [Theory]
    [InlineData("multipart/form-data", "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"game.rom\"\r\n\r\nabc\r\n--x--\r\n")]
    [InlineData("multipart/form-data; boundary=x", "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"game.rom\"\r\n\r\nabc")]
    [InlineData("multipart/form-data; boundary=x", "--x\r\nContent-Disposition: form-data; name=\"note\"\r\n\r\nabc")]
    public async Task Upload_MalformedMultipartBody_IsAnInvalidBodyWithoutWorkspace(string contentType, string payload)
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var content = new StringContent(payload);
        content.Headers.ContentType = MediaTypeHeaderValue.Parse(contentType);

        using var response = await client.PostAsync("/api/upload", content);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Request.InvalidBody");
        await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        Workspaces().ShouldBeEmpty();
    }

    [Theory]
    [InlineData("multipart/form-data; boundary=x")]
    [InlineData("multipart/form-data")]
    [InlineData((string?)null)]
    public async Task Upload_ZeroLengthBody_IsAnInvalidBodyWithoutJob(string? contentType)
    {
        // Form binding refuses a request that cannot have a body before it checks the media type.
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var content = new StringContent("");
        content.Headers.ContentType = contentType is null ? null : MediaTypeHeaderValue.Parse(contentType);

        using var response = await client.PostAsync("/api/upload", content);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Request.InvalidBody");
        await app.Services.GetRequiredService<IUploadJobAcceptance>().DidNotReceiveWithAnyArgs().AddStagedAsync(default!, default);
        await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        Workspaces().ShouldBeEmpty();
    }

    [Fact]
    public async Task Upload_BodyWithOnlyTheClosingBoundary_IsFileRequiredWithoutJob()
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var content = new StringContent("--x--\r\n");
        content.Headers.ContentType = MediaTypeHeaderValue.Parse("multipart/form-data; boundary=x");

        using var response = await client.PostAsync("/api/upload", content);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Upload.FileRequired");
        body.RootElement.GetProperty("errors").EnumerateObject().Select(property => property.Name).ShouldBe(["file"]);
        await app.Services.GetRequiredService<IUploadJobAcceptance>().DidNotReceiveWithAnyArgs().AddStagedAsync(default!, default);
        Workspaces().ShouldBeEmpty();
    }

    [Fact]
    public async Task Upload_EmptyChunkedMultipartBody_IsAnInvalidBodyWithoutJob()
    {
        // A chunked request can have a body, so reading finds the multipart preamble missing.
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/upload") { Content = new StringContent("") };
        request.Content.Headers.ContentType = MediaTypeHeaderValue.Parse("multipart/form-data; boundary=x");
        request.Headers.TransferEncodingChunked = true;

        using var response = await client.SendAsync(request);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Request.InvalidBody");
        await app.Services.GetRequiredService<IUploadJobAcceptance>().DidNotReceiveWithAnyArgs().AddStagedAsync(default!, default);
        Workspaces().ShouldBeEmpty();
    }

    [Theory]
    [InlineData("application/json", "{}")]
    [InlineData("text/plain", "abc")]
    [InlineData("application/x-www-form-urlencoded", "file=game.rom")]
    [InlineData("application/x-www-form-urlencoded", "")]
    [InlineData(null, "abc")]
    public async Task Upload_BodyThatIsNotMultipart_IsUnsupportedMediaTypeWithoutJob(string? contentType, string payload)
    {
        // Routing refuses a declared media type other than multipart; form binding refuses a body without one.
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var content = new StringContent(payload);
        content.Headers.ContentType = contentType is null ? null : MediaTypeHeaderValue.Parse(contentType);

        using var response = await client.PostAsync("/api/upload", content);

        using var body = await ProblemEnvelope.ReadAsync(response, 415, "Request.UnsupportedMediaType");
        body.RootElement.TryGetProperty("errors", out _).ShouldBeFalse();
        await app.Services.GetRequiredService<IUploadWorkspacePreparation>().DidNotReceiveWithAnyArgs()
            .PrepareAsync(default!, default!, default!, default);
        await app.Services.GetRequiredService<IUploadJobAcceptance>().DidNotReceiveWithAnyArgs().AddStagedAsync(default!, default);
        Workspaces().ShouldBeEmpty();
    }

    [Theory]
    [InlineData("count")]
    [InlineData("section")]
    public async Task Upload_ConfiguredFormLimitExceeded_IsAnInvalidBodyWithoutWorkspace(string limit)
    {
        // The DAT route has no form-limit metadata, so the configured form options apply to it.
        await using var app = await StartAppAsync(classification: FileType.Dat, form: options =>
        {
            if (limit == "count")
                options.ValueCountLimit = 2;
            else
                options.MultipartBodyLengthLimit = 2;
        });
        using var client = CreateClient(app);
        using var form = new MultipartFormDataContent
        {
            { new StringContent("1"), "first" },
            { new StringContent("2"), "second" },
            { new StringContent("3"), "third" },
            { new ByteArrayContent([1, 2, 3]), "file", "game.dat" }
        };

        using var response = await client.PostAsync("/api/upload/dat", form);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Request.InvalidBody");
        await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        Workspaces().ShouldBeEmpty();
    }

    [Fact]
    public async Task Upload_FieldsAndFileTogetherOverTheValueCountLimit_IsAnInvalidBodyWithoutJob()
    {
        // Form binding counts every section, fields and files alike, against the one value count limit.
        await using var app = await StartAppAsync(classification: FileType.Dat, form: options => options.ValueCountLimit = 2);
        using var client = CreateClient(app);
        using var form = new MultipartFormDataContent
        {
            { new StringContent("1"), "first" },
            { new StringContent("2"), "second" },
            { new ByteArrayContent([1, 2, 3]), "file", "game.dat" }
        };

        using var response = await client.PostAsync("/api/upload/dat", form);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Request.InvalidBody");
        await app.Services.GetRequiredService<IUploadJobAcceptance>().DidNotReceiveWithAnyArgs().AddStagedAsync(default!, default);
        await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        Workspaces().ShouldBeEmpty();
    }

    [Theory]
    [InlineData("--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"game.rom\"\r\n\r\nabc\r\n"
        + "--x\r\nContent-Type: text/plain\r\n\r\nafter\r\n--x--\r\n")]
    [InlineData("--x\r\nContent-Type: text/plain\r\n\r\nbefore\r\n"
        + "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"game.rom\"\r\n\r\nabc\r\n--x--\r\n")]
    public async Task Upload_SectionWithoutContentDisposition_IsAnInvalidBodyWithoutJob(string payload)
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var content = new StringContent(payload);
        content.Headers.ContentType = MediaTypeHeaderValue.Parse("multipart/form-data; boundary=x");

        using var response = await client.PostAsync("/api/upload", content);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Request.InvalidBody");
        await app.Services.GetRequiredService<IUploadJobAcceptance>().DidNotReceiveWithAnyArgs().AddStagedAsync(default!, default);
        await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        Workspaces().ShouldBeEmpty();
    }

    [Theory]
    [InlineData("===")]
    [InlineData("form-data; name=\"note")]
    public async Task Upload_SectionAfterTheFileWithUnparseableContentDisposition_IsAnInvalidBodyWithoutJob(string disposition)
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var content = new StringContent(
            "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"game.rom\"\r\n\r\nabc\r\n"
            + $"--x\r\nContent-Disposition: {disposition}\r\n\r\nafter\r\n--x--\r\n");
        content.Headers.ContentType = MediaTypeHeaderValue.Parse("multipart/form-data; boundary=x");

        using var response = await client.PostAsync("/api/upload", content);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Request.InvalidBody");
        await app.Services.GetRequiredService<IUploadJobAcceptance>().DidNotReceiveWithAnyArgs().AddStagedAsync(default!, default);
        await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        Workspaces().ShouldBeEmpty();
    }

    [Fact]
    public async Task Upload_NonFormDispositionAfterTheFile_IsIgnoredAndTheFileIsAccepted()
    {
        // Form binding skips a parsed disposition that is neither form-data nor a file.
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var content = new StringContent(
            "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"game.rom\"\r\n\r\nabc\r\n"
            + "--x\r\nContent-Disposition: attachment; name=\"file\"; filename=\"other.rom\"\r\n\r\nxyz\r\n--x--\r\n");
        content.Headers.ContentType = MediaTypeHeaderValue.Parse("multipart/form-data; boundary=x");

        using var response = await client.PostAsync("/api/upload", content);

        response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
        var jobId = (await response.Content.ReadFromJsonAsync<JobReference>())!.JobId;
        Directory.GetFiles(Workspaces().ShouldHaveSingleItem()).Select(Path.GetFileName).ShouldBe(["game.rom"]);
        (await File.ReadAllTextAsync(InputPath(jobId, "game.rom"))).ShouldBe("abc");
    }

    [Fact]
    public async Task Upload_OnlyANonFormDispositionFilePart_IsFileRequiredWithoutJob()
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var content = new StringContent(
            "--x\r\nContent-Disposition: attachment; name=\"file\"; filename=\"game.rom\"\r\n\r\nabc\r\n--x--\r\n");
        content.Headers.ContentType = MediaTypeHeaderValue.Parse("multipart/form-data; boundary=x");

        using var response = await client.PostAsync("/api/upload", content);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Upload.FileRequired");
        await app.Services.GetRequiredService<IUploadJobAcceptance>().DidNotReceiveWithAnyArgs().AddStagedAsync(default!, default);
        Workspaces().ShouldBeEmpty();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Upload_FormLimitMetadataLeavingALimitUnset_KeepsTheConfiguredOrEarlierLimit(bool earlierMetadata)
    {
        // The last form-limit metadata sets only the section limit, so the value count comes from before it.
        await using var app = await StartAppAsync(classification: FileType.Dat,
            form: earlierMetadata ? null : options => options.ValueCountLimit = 2,
            group: api => (earlierMetadata ? api.WithFormOptions(valueCountLimit: 2) : api)
                .WithFormOptions(multipartBodyLengthLimit: MultipartAllowance));
        using var client = CreateClient(app);
        using var form = new MultipartFormDataContent
        {
            { new StringContent("1"), "first" },
            { new StringContent("2"), "second" },
            { new StringContent("3"), "third" },
            { new ByteArrayContent([1, 2, 3]), "file", "game.dat" }
        };

        using var response = await client.PostAsync("/api/upload/dat", form);

        using var body = await ProblemEnvelope.ReadAsync(response, 400, "Request.InvalidBody");
        await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        Workspaces().ShouldBeEmpty();
    }

    [Fact]
    public async Task Upload_FilePartAmongOtherParts_StagesOnlyTheFirstFileField()
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var form = new MultipartFormDataContent
        {
            { new StringContent("before"), "note" },
            { new ByteArrayContent([7, 7]), "other", "decoy.rom" },
            { new ByteArrayContent([1, 2, 3]), "file", "game.rom" },
            { new ByteArrayContent([9]), "file", "second.rom" },
            { new StringContent("after"), "trailer" }
        };

        using var response = await client.PostAsync("/api/upload", form);

        response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
        var jobId = (await response.Content.ReadFromJsonAsync<JobReference>())!.JobId;
        Directory.GetFiles(Workspaces().ShouldHaveSingleItem()).Select(Path.GetFileName).ShouldBe(["game.rom"]);
        (await File.ReadAllBytesAsync(InputPath(jobId, "game.rom"))).ShouldBe([1, 2, 3]);
    }

    [Fact]
    public async Task Upload_BatchOfFiles_StagesEachFileInItsOwnWorkspace()
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        var batchId = Guid.NewGuid();
        (string Name, byte[] Bytes)[] files = [("one.rom", [1]), ("two.zip", [2, 2]), ("three.bin", [3, 3, 3])];

        foreach (var (name, bytes) in files)
        {
            var requestId = Guid.NewGuid();
            using var form = new MultipartFormDataContent { { new ByteArrayContent(bytes), "file", name } };
            using var response = await client.PostAsync($"/api/upload?requestId={requestId}&batchId={batchId}", form);
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
            (await File.ReadAllBytesAsync(InputPath(requestId, name))).ShouldBe(bytes);
        }

        Workspaces().Length.ShouldBe(files.Length);
        await app.Services.GetRequiredService<IUploadJobAcceptance>().Received(files.Length).AddStagedAsync(
            Arg.Is<UploadJob>(job => job.CorrelationId == batchId), Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Upload_MatchingReplay_AnswersBeforeReadingTheFileBody()
    {
        var requestId = Guid.NewGuid();
        var batchId = Guid.NewGuid();
        var previous = UploadJob.Create("game.rom", DateTimeOffset.UnixEpoch, requestId: requestId, batchId: batchId);
        await using var app = await StartAppAsync(previous: previous);
        using var client = CreateClient(app);
        using var form = Multipart(FileLimit);

        using var response = await client.PostAsync($"/api/upload?requestId={requestId}&batchId={batchId}", form);

        response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
        (await response.Content.ReadFromJsonAsync<JobReference>())!.JobId.ShouldBe(requestId);
        // Only the multipart preamble and the part headers are read; the file bytes stay unread.
        app.Services.GetRequiredService<Observations>().BodyBytesRead.ShouldBeLessThan(64 * 1024);
        await app.Services.GetRequiredService<IUploadWorkspacePreparation>().DidNotReceiveWithAnyArgs()
            .PrepareAsync(default!, default!, default!, default);
        Workspaces().ShouldBeEmpty();
    }

    [Fact]
    public async Task Upload_LargeBody_StreamsIntoTheWorkspaceBeforeTheRequestEnds()
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var content = new GatedFileContent(FileLimit, WaitForStagedBytesAsync);

        using var response = await client.PostAsync("/api/upload", content);

        response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
        var jobId = (await response.Content.ReadFromJsonAsync<JobReference>())!.JobId;
        (await File.ReadAllBytesAsync(InputPath(jobId, "game.rom"))).ShouldBe(GatedFileContent.Bytes(FileLimit));
        var observations = app.Services.GetRequiredService<Observations>();
        observations.PreparedSeekable.ShouldBe([false]);
        observations.FormRead.ShouldBe([false]);
    }

    [Fact]
    public async Task Upload_ClientDisconnectMidStream_RemovesThePartialWorkspace()
    {
        await using var app = await StartAppAsync();
        using var client = CreateClient(app);
        using var content = new GatedFileContent(FileLimit, async () =>
        {
            await WaitForStagedBytesAsync();
            throw new IOException("The client abandoned the upload.");
        });

        await Should.ThrowAsync<HttpRequestException>(() => client.PostAsync("/api/upload", content));

        var observations = app.Services.GetRequiredService<Observations>();
        await WaitUntilAsync(() => Volatile.Read(ref observations.PreparationsEnded) == 1);
        Workspaces().ShouldBeEmpty();
        await app.Services.GetRequiredService<IUnitOfWork>().DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        await app.Services.GetRequiredService<IUploadJobAcceptance>().DidNotReceiveWithAnyArgs().AddStagedAsync(default!, default);
    }

    [Fact]
    public async Task Upload_MaximumLongFileLimit_RequestAllowanceDoesNotOverflow()
    {
        await using var app = await StartAppAsync(long.MaxValue);
        var limits = app.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .Where(endpoint => endpoint.Metadata.GetMetadata<IEndpointNameMetadata>()?.EndpointName is "Upload" or "UploadRom")
            .Select(endpoint => endpoint.Metadata.GetMetadata<IRequestSizeLimitMetadata>()!.MaxRequestBodySize)
            .ToArray();

        limits.ShouldBe([long.MaxValue, long.MaxValue]);
    }

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private string[] Workspaces()
    {
        string jobs = Path.Combine(_root, "temp", "jobs");
        return Directory.Exists(jobs) ? Directory.GetDirectories(jobs) : [];
    }

    private string InputPath(Guid jobId, string name) => Path.Combine(_root, "temp", "jobs", jobId.ToString("N"), name);

    private Task WaitForStagedBytesAsync() => WaitUntilAsync(() =>
        Workspaces().SelectMany(Directory.GetFiles).Any(file => new FileInfo(file).Length > 0));

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        using var timeout = new CancellationTokenSource(Patience);
        while (!condition())
            await Task.Delay(20, timeout.Token);
    }

    private static MultipartFormDataContent Multipart(int size) =>
        new() { { new ByteArrayContent(new byte[size]), "file", "game.rom" } };

    private static HttpClient CreateClient(WebApplication app) => new()
    {
        BaseAddress = new Uri(app.Services.GetRequiredService<IServer>().Features
            .Get<IServerAddressesFeature>()!.Addresses.Single())
    };

    private async Task<WebApplication> StartAppAsync(long maxFileBytes = FileLimit, FileType classification = FileType.Rom,
        UploadJob? previous = null, Action<FormOptions>? form = null, Action<RouteGroupBuilder>? group = null)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = "Testing" });
        builder.WebHost.UseKestrel().UseUrls("http://127.0.0.1:0");
        builder.Services.AddRomdHttpContract();
        builder.Services.AddAuthorization(options =>
        {
            options.AddPolicy(AuthorizationPolicies.RequireContributor, policy => policy.RequireAssertion(_ => true));
            options.AddPolicy(AuthorizationPolicies.RequireManager, policy => policy.RequireAssertion(_ => true));
        });
        var romd = new RomdOptions { MaxUploadBytes = maxFileBytes, DataDirectory = _root };
        builder.Services.AddSingleton<IRomdOptions>(romd);
        // Match production's global section limit; route metadata must add the allowance.
        builder.Services.Configure<FormOptions>(options =>
        {
            options.MultipartBodyLengthLimit = maxFileBytes;
            form?.Invoke(options);
        });
        var observations = new Observations();
        builder.Services.AddSingleton(observations);
        builder.Services.AddSingleton(Substitute.For<IReferenceCatalogService>());
        builder.Services.AddSingleton(Substitute.For<ITrackedTitleReader>());
        builder.Services.AddSingleton(Substitute.For<ICurrentUser>());
        builder.Services.AddSingleton(Substitute.For<IUploadJobRepository>());
        builder.Services.AddSingleton(Substitute.For<ICommandHandler<ImportFromPathCommand, Guid>>());
        builder.Services.AddSingleton(Substitute.For<IQueryHandler<ListImportFoldersQuery, ImportFolderListing>>());
        var classifier = Substitute.For<IFileClassifier>();
        classifier.ClassifyAsync(Arg.Any<Stream>(), Arg.Any<string>(), Arg.Any<CancellationToken>()).Returns(call =>
        {
            var stream = call.Arg<Stream>();
            observations.Classified.Add((stream.CanSeek, stream.CanSeek ? stream.Length : -1));
            return new FileClassification(classification, null, 1);
        });
        builder.Services.AddSingleton(classifier);
        var jobs = Substitute.For<IJobRepository>();
        jobs.GetByIdAsync(Arg.Any<Guid>(), Arg.Any<CancellationToken>())
            .Returns(call => Task.FromResult<Job?>(call.Arg<Guid>() == previous?.Id ? previous : null));
        builder.Services.AddSingleton(jobs);
        builder.Services.AddSingleton(Substitute.For<IUploadJobAcceptance>());
        builder.Services.AddSingleton<TimeProvider>(TimeProvider.System);
        builder.Services.AddSingleton<IJobWorkspaceExclusion>(new JobWorkspaceExclusion(romd));
        var workspace = new UploadWorkspacePreparation(romd);
        var preparation = Substitute.For<IUploadWorkspacePreparation>();
        preparation.PrepareAsync(Arg.Any<JobWorkspaceInput>(), Arg.Any<Stream>(),
            Arg.Any<IJobWorkspaceLease>(), Arg.Any<CancellationToken>()).Returns(async call =>
            {
                observations.PreparedSeekable.Add(call.Arg<Stream>().CanSeek);
                try
                {
                    return await workspace.PrepareAsync(call.Arg<JobWorkspaceInput>(), call.Arg<Stream>(),
                        call.Arg<IJobWorkspaceLease>(), call.Arg<CancellationToken>());
                }
                finally
                {
                    Interlocked.Increment(ref observations.PreparationsEnded);
                }
            });
        builder.Services.AddSingleton(preparation);
        var work = Substitute.For<IUnitOfWork>();
        var transaction = Substitute.For<ITransaction>();
        work.BeginTransactionAsync(Arg.Any<CancellationToken>()).Returns(Task.FromResult(transaction));
        builder.Services.AddSingleton(work);
        builder.Services.AddSingleton<ICommandHandler<AcceptUploadCommand, Guid>, AcceptUploadCommandHandler>();
        var app = builder.Build();
        app.UseRomdExceptionHandling();
        app.UseAuthorization();
        app.UseRomdApiRoutingProblems();
        app.Use(async (context, next) =>
        {
            var counted = new CountingStream(context.Request.Body);
            context.Request.Body = counted;
            await next(context);
            observations.BodyBytesRead = counted.BytesRead;
            if (context.GetEndpoint() is not null)
                observations.FormRead.Add(context.Features.Get<IFormFeature>()?.Form is not null);
        });
        var api = app.MapGroup("/api").AllowAnonymous();
        group?.Invoke(api);
        api.MapUploadEndpoints();
        await app.StartAsync();
        return app;
    }

    private sealed class Observations
    {
        public int PreparationsEnded;
        public List<(bool Seekable, long Length)> Classified { get; } = [];
        public List<bool> PreparedSeekable { get; } = [];
        public List<bool> FormRead { get; } = [];
        public long BodyBytesRead { get; set; }
    }

    /// <summary>Counts the request bytes the application reads, excluding Kestrel's own draining.</summary>
    private sealed class CountingStream(Stream inner) : Stream
    {
        public long BytesRead { get; private set; }
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            int read = await inner.ReadAsync(buffer, cancellationToken);
            BytesRead += read;
            return read;
        }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    /// <summary>A chunked multipart upload of <c>game.rom</c> that sends half the file and runs a step before the rest.</summary>
    private sealed class GatedFileContent : HttpContent
    {
        private const string Boundary = "romd-gated-boundary";
        private readonly int _size;
        private readonly Func<Task> _midway;

        public GatedFileContent(int size, Func<Task> midway)
        {
            _size = size;
            _midway = midway;
            Headers.ContentType = MediaTypeHeaderValue.Parse($"multipart/form-data; boundary={Boundary}");
        }

        public static byte[] Bytes(int size) => Enumerable.Range(0, size).Select(index => (byte)(index % 251)).ToArray();

        protected override async Task SerializeToStreamAsync(Stream stream, TransportContext? context)
        {
            byte[] bytes = Bytes(_size);
            int half = _size / 2;
            await stream.WriteAsync(Encoding.ASCII.GetBytes(
                $"--{Boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"game.rom\"\r\n\r\n"));
            await stream.WriteAsync(bytes.AsMemory(0, half));
            await stream.FlushAsync();
            await _midway();
            await stream.WriteAsync(bytes.AsMemory(half));
            await stream.WriteAsync(Encoding.ASCII.GetBytes($"\r\n--{Boundary}--\r\n"));
        }

        protected override bool TryComputeLength(out long length)
        {
            length = 0;
            return false;
        }
    }
}
