using Romd.Contracts.Common.Models;
using Romd.Admin.Application.Libraries.Queries.EvaluateLibrary;
using System.Reflection;
using System.Diagnostics;
using System.Text.Json;
using ErrorOr;
using Romd.Admin.Application.Libraries.Commands.SetLibraryAttachments;
using Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using NSubstitute;
using Romd.Admin.Application.Common.Realtime;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Libraries.Commands.CreateLibrary;
using Romd.Admin.Application.Libraries.Commands.DeleteLibrary;
using Romd.Admin.Application.Libraries.Commands.ForceMaterializeLibrary;
using Romd.Admin.Application.Libraries.Commands.UpdateLibrary;
using Romd.Admin.Application.Libraries.Queries.GetLibraryById;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Admin.Application.Libraries.Queries.GetLibraryDiscSetOptions;
using Romd.Admin.Application.Libraries.Queries.GetLibraryCollections;
using Romd.Admin.Application.Libraries.Queries.GetLibraryGenreFacets;
using Romd.Admin.Application.Libraries.Queries.GetLibraryPlatformFacets;
using Romd.Admin.Application.Libraries.Queries.GetLibraryTitleReleaseDiagnostics;
using Romd.Admin.Application.Libraries.Queries.GetLibraryTitleVisibility;
using Romd.Admin.Application.Libraries.Queries.GetLibraryPublicationStatus;
using Romd.Admin.Application.Libraries.Queries.ReviewLibraryPublication;
using Romd.Admin.Application.Libraries.Queries.ListLibraries;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Validation;
using Romd.Contracts.Management.Libraries;
using Romd.Contracts.Management.Models;
using Romd.Domain.Libraries;
using Romd.Host.Authorization;
using Romd.Host.Endpoints;
using Romd.Persistence;
using Shouldly;
using Xunit;

using ContractLibrary = Romd.Contracts.Management.Libraries.Library;
using ContractLibraryConfiguration = Romd.Contracts.Management.Libraries.LibraryConfiguration;
using ContractLibraryTitleReleaseDiagnostics = Romd.Contracts.Management.Libraries.LibraryTitleReleaseDiagnostics;

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed class LibraryEndpointsTests
{
    [Fact]
    public async Task Evaluate_MapsDraftWithoutCallingSave()
    {
        var handler = Substitute.For<IQueryHandler<EvaluateLibraryQuery, LibraryEvaluation>>();
        handler.HandleAsync(Arg.Any<EvaluateLibraryQuery>(), Arg.Any<CancellationToken>())
            .Returns(new LibraryEvaluation(DateTimeOffset.UtcNow, 2, 1, 0, 1, [], new Page<LibraryEvaluationTitle> { Items = [], HasNextPage = false }));
        var result = await InvokeAsync("Evaluate", new Sqid(7),
            new LibraryEvaluationRequest(new ContractLibraryConfiguration { ShowMissingGames = true, IncludeUntrackedTitles = true }, "removed", "Mario", "opaque-draft-cursor", 37),
            handler, CancellationToken.None);
        result.ShouldBeOfType<Ok<LibraryEvaluation>>();
        await handler.Received(1).HandleAsync(Arg.Is<EvaluateLibraryQuery>(q =>
            q.LibraryId == 7 && q.Configuration.ShowMissingGames && q.Configuration.IncludeUntrackedTitles && q.View == "removed" && q.Search == "Mario" &&
            q.AfterId == 0 && q.Cursor == "opaque-draft-cursor" && q.Limit == 37),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Attachments_DecodeCollectionIdsAndPreservePlacementOrder()
    {
        var handler = Substitute.For<ICommandHandler<SetLibraryAttachmentsCommand, Success>>();
        handler.HandleAsync(Arg.Any<SetLibraryAttachmentsCommand>(), Arg.Any<CancellationToken>()).Returns(Result.Success);
        var context = new DefaultHttpContext();
        context.Request.Headers.IfMatch = "\"observed\"";
        var response = await InvokeAsync("SetAttachments", new Sqid(7), context,
            new SetLibraryAttachmentsRequest([new(IdCoder.Encode(12), false), new(IdCoder.Encode(9), true)]),
            handler, CancellationToken.None);
        response.ShouldBeOfType<NoContent>();
        await handler.Received(1).HandleAsync(Arg.Is<SetLibraryAttachmentsCommand>(c =>
            c.LibraryId == 7 && c.SetupPrecondition.IsSatisfiedBy("observed") && c.Collections[0].CollectionId == 12 && !c.Collections[0].IsFeatured &&
            c.Collections[1].CollectionId == 9 && c.Collections[1].IsFeatured), Arg.Any<CancellationToken>());
    }

    [Theory]
    [InlineData("invalid")]
    [InlineData("3:eED9Qbk")]
    public async Task Preview_MapsOpaqueCursorAndPreservesHandlerCursorRejection(string cursor)
    {
        var handler = Substitute.For<IQueryHandler<GetLibraryPreviewQuery, Page<LibraryPreviewTitle>>>();
        handler.HandleAsync(Arg.Any<GetLibraryPreviewQuery>(), Arg.Any<CancellationToken>())
            .Returns(Task.FromResult<ErrorOr<Page<LibraryPreviewTitle>>>(
                FieldErrors.Validation("Libraries.InvalidCursor", "The cursor is invalid for this query.", "cursor")));
        var result = await InvokeAsync("GetPreview", new Sqid(7), handler, new Sqid(9), cursor, 23,
            LibraryPreviewView.HiddenOnShelf, "observation", "Mario", "Untracked", CancellationToken.None);
        AssertFieldProblem(result, "Libraries.InvalidCursor", "cursor");
        await handler.Received(1).HandleAsync(new GetLibraryPreviewQuery(7, 9, cursor, 23,
            LibraryPreviewView.HiddenOnShelf, "observation", "Mario", "Untracked"), Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Preview_NoFilters_DefaultsToUnpinnedLivePage()
    {
        var handler = Substitute.For<IQueryHandler<GetLibraryPreviewQuery, Page<LibraryPreviewTitle>>>();
        handler.HandleAsync(Arg.Any<GetLibraryPreviewQuery>(), Arg.Any<CancellationToken>())
            .Returns(new Page<LibraryPreviewTitle> { Items = [], HasNextPage = false });

        var result = await InvokeAsync("GetPreview", new Sqid(7), handler, null, null, Type.Missing, Type.Missing,
            null, null, null, CancellationToken.None);

        result.ShouldBeOfType<Ok<Page<LibraryPreviewTitle>>>();
        await handler.Received(1).HandleAsync(new GetLibraryPreviewQuery(7, null, null, 48, LibraryPreviewView.Live),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task PreviewStats_DefaultsToDraftAndPreservesClaimContention()
    {
        var handler = Substitute.For<IQueryHandler<GetLibraryPreviewStatsQuery, LibraryPreviewStats>>();
        handler.HandleAsync(Arg.Any<GetLibraryPreviewStatsQuery>(), Arg.Any<CancellationToken>())
            .Returns(Task.FromResult<ErrorOr<LibraryPreviewStats>>(LibraryErrors.MaterializationInputsChanging()));

        var result = await InvokeAsync("GetPreviewStats", new Sqid(7), handler, Type.Missing, CancellationToken.None);

        await handler.Received(1).HandleAsync(new GetLibraryPreviewStatsQuery(7, LibraryPreviewStatsView.Draft), Arg.Any<CancellationToken>());
        result.ShouldBeAssignableTo<IStatusCodeHttpResult>().StatusCode.ShouldBe(StatusCodes.Status409Conflict);
        var problem = result.ShouldBeAssignableTo<IValueHttpResult<ProblemDetails>>().Value.ShouldNotBeNull();
        problem.Extensions[ProblemResults.ErrorCodeExtensionName].ShouldBe("Libraries.MaterializationInputsChanging");
    }

    [Fact]
    public async Task Attachments_InvalidCollectionId_IsRejectedWithItsField()
    {
        var handler = Substitute.For<ICommandHandler<SetLibraryAttachmentsCommand, Success>>();
        var context = new DefaultHttpContext();
        context.Request.Headers.IfMatch = "\"observed\"";
        var result = await InvokeAsync("SetAttachments", new Sqid(7), context,
            new SetLibraryAttachmentsRequest([new(IdCoder.Encode(12), false), new("not-a-sqid", true)]),
            handler, CancellationToken.None);
        AssertFieldProblem(result, "Libraries.InvalidId", "collections");
        await handler.DidNotReceiveWithAnyArgs().HandleAsync(default!, default);
    }

    [Fact]
    public async Task Evaluate_InvalidConfigurationId_IsRejectedWithItsField()
    {
        var handler = Substitute.For<IQueryHandler<EvaluateLibraryQuery, LibraryEvaluation>>();
        var result = await InvokeAsync("Evaluate", new Sqid(7),
            new LibraryEvaluationRequest(new ContractLibraryConfiguration { ExcludeTitleIds = ["not-a-sqid"] }, "all", null),
            handler, CancellationToken.None);
        AssertFieldProblem(result, "Libraries.InvalidConfiguration", "configuration.excludeTitleIds");
        await handler.DidNotReceiveWithAnyArgs().HandleAsync(default!, default);
    }

    [Fact]
    public async Task Evaluate_InvalidConfiguration_PrecedesOpaqueCursorValidation()
    {
        var handler = Substitute.For<IQueryHandler<EvaluateLibraryQuery, LibraryEvaluation>>();
        var result = await InvokeAsync("Evaluate", new Sqid(7),
            new LibraryEvaluationRequest(new ContractLibraryConfiguration { ExcludeTitleIds = ["not-a-sqid"] }, "all", null, "eED9Qbk"),
            handler, CancellationToken.None);
        AssertFieldProblem(result, "Libraries.InvalidConfiguration", "configuration.excludeTitleIds");
        await handler.DidNotReceiveWithAnyArgs().HandleAsync(default!, default);
    }

    [Fact]
    public async Task Evaluate_MapsOpaqueCursorAndPreservesHandlerCursorRejection()
    {
        var handler = Substitute.For<IQueryHandler<EvaluateLibraryQuery, LibraryEvaluation>>();
        handler.HandleAsync(Arg.Any<EvaluateLibraryQuery>(), Arg.Any<CancellationToken>())
            .Returns(Task.FromResult<ErrorOr<LibraryEvaluation>>(
                FieldErrors.Validation("Libraries.InvalidCursor", "The cursor is invalid for this configuration preview.", "cursor")));
        var result = await InvokeAsync("Evaluate", new Sqid(7),
            new LibraryEvaluationRequest(new ContractLibraryConfiguration(), "all", null, "not-a-sqid"),
            handler, CancellationToken.None);
        AssertFieldProblem(result, "Libraries.InvalidCursor", "cursor");
        await handler.Received(1).HandleAsync(Arg.Is<EvaluateLibraryQuery>(query =>
            query.LibraryId == 7 && query.Cursor == "not-a-sqid" && query.Limit == 48 && query.AfterId == 0),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Create_MissingNameAndInvalidConfiguration_ReportsBothInOneEnvelope()
    {
        var handler = Substitute.For<ICommandHandler<CreateLibraryCommand, ContractLibrary>>();
        var configuration = new ContractLibraryConfiguration { AllowedSystemKeys = ["no-such-system"] };

        var result = await InvokeAsync("Create", new CreateLibraryRequest(" ", configuration), handler, CancellationToken.None);

        AssertFieldProblem(result, "Libraries.InvalidConfiguration", "name", "configuration.allowedSystemKeys");
        await handler.DidNotReceiveWithAnyArgs().HandleAsync(default!, default);
    }

    [Fact]
    public async Task Update_MissingNameAndInvalidConfiguration_ReportsBothInOneEnvelope()
    {
        var handler = Substitute.For<ICommandHandler<UpdateLibraryCommand, ContractLibrary>>();
        var configuration = new ContractLibraryConfiguration { AllowedSystemKeys = ["no-such-system"] };

        var result = await InvokeAsync("Update", new Sqid(7), new UpdateLibraryRequest(" ", configuration), handler,
            CancellationToken.None);

        AssertFieldProblem(result, "Libraries.InvalidConfiguration", "name", "configuration.allowedSystemKeys");
        await handler.DidNotReceiveWithAnyArgs().HandleAsync(default!, default);
    }

    [Fact]
    public async Task Create_SeveralInvalidConfigurationFields_ReportsEveryFieldInOneEnvelope()
    {
        var handler = Substitute.For<ICommandHandler<CreateLibraryCommand, ContractLibrary>>();
        var configuration = new ContractLibraryConfiguration
        {
            SourceLibraryId = "not-a-sqid",
            AllowedSystemKeys = ["no-such-system"],
            ExcludedDatIds = ["not-a-sqid"],
            IncludeTitleIds = [IdCoder.Encode(4), "eED9Qbk"]
        };

        var result = await InvokeAsync("Create", new CreateLibraryRequest("Kids", configuration), handler, CancellationToken.None);

        AssertFieldProblem(result, "Libraries.InvalidConfiguration",
            "configuration.allowedSystemKeys", "configuration.excludedDatIds", "configuration.includeTitleIds", "configuration.sourceLibraryId");
        await handler.DidNotReceiveWithAnyArgs().HandleAsync(default!, default);
    }

    [Fact]
    public void InScopeMethods_UseOnlyFocusedApplicationHandlers()
    {
        AssertParameters("GetAll",
            typeof(IQueryHandler<ListLibrariesQuery, Page<ContractLibrary>>),
            typeof(string),
            typeof(string),
            typeof(CancellationToken),
            typeof(int),
            typeof(bool));
        AssertParameters("GetSetup",
            typeof(Sqid),
            typeof(HttpContext),
            typeof(IQueryHandler<GetLibraryByIdQuery, ContractLibrary>),
            typeof(CancellationToken));
        AssertParameters("UpdateSetup",
            typeof(Sqid),
            typeof(HttpContext),
            typeof(ContractLibraryConfiguration),
            typeof(ICommandHandler<UpdateLibraryCommand, ContractLibrary>),
            typeof(CancellationToken));
        AssertParameters("GetById",
            typeof(Sqid),
            typeof(IQueryHandler<GetLibraryByIdQuery, ContractLibrary>),
            typeof(CancellationToken));
        AssertParameters("Create",
            typeof(CreateLibraryRequest),
            typeof(ICommandHandler<CreateLibraryCommand, ContractLibrary>),
            typeof(CancellationToken));
        AssertParameters("Update",
            typeof(Sqid),
            typeof(UpdateLibraryRequest),
            typeof(ICommandHandler<UpdateLibraryCommand, ContractLibrary>),
            typeof(CancellationToken));
        AssertParameters("Delete",
            typeof(Sqid),
            typeof(ICommandHandler<DeleteLibraryCommand, Deleted>),
            typeof(CancellationToken));
        AssertParameters("ForceMaterialize",
            typeof(Sqid),
            typeof(Guid?),
            typeof(string),
            typeof(ICommandHandler<ForceMaterializeLibraryCommand, Guid>),
            typeof(CancellationToken));
        AssertParameters("GetPlatformFacets",
            typeof(Sqid),
            typeof(IQueryHandler<GetLibraryPlatformFacetsQuery, IReadOnlyList<LibraryFacet>>),
            typeof(int),
            typeof(CancellationToken));
        AssertParameters("GetGenreFacets",
            typeof(Sqid),
            typeof(IQueryHandler<GetLibraryGenreFacetsQuery, Page<LibraryFacet>>),
            typeof(string),
            typeof(CancellationToken),
            typeof(int),
            typeof(int));
        AssertParameters("GetCollections",
            typeof(Sqid),
            typeof(IQueryHandler<GetLibraryCollectionsQuery, Page<LibraryCollection>>),
            typeof(string),
            typeof(CancellationToken),
            typeof(int),
            typeof(int));
        AssertParameters("GetTitleReleaseDiagnostics",
            typeof(Sqid),
            typeof(Sqid),
            typeof(IQueryHandler<
                GetLibraryTitleReleaseDiagnosticsQuery,
                Page<ContractLibraryTitleReleaseDiagnostics>>),
            typeof(string),
            typeof(CancellationToken),
            typeof(int));

        var forbidden = new[]
        {
            typeof(ILibraryRepository),
            typeof(IAdminEventOutbox),
            typeof(RomdDbContext)
        };
        InScopeMethodNames
            .SelectMany(name => EndpointMethod(name).GetParameters())
            .Select(parameter => parameter.ParameterType)
            .ShouldAllBe(type => !forbidden.Contains(type));
    }

    [Fact]
    public async Task Create_MapsRequestToCommandAndUsesGeneratedIdForLocation()
    {
        var handler = Substitute.For<ICommandHandler<CreateLibraryCommand, ContractLibrary>>();
        string id = IdCoder.Encode(17);
        var created = NewDto(id, "Arcade", isDefault: true);
        handler.HandleAsync(Arg.Any<CreateLibraryCommand>(), Arg.Any<CancellationToken>())
            .Returns(created);
        var request = new CreateLibraryRequest(
            "Arcade",
            new ContractLibraryConfiguration
            {
                TitleSelectionMode = Romd.Contracts.Management.Libraries.LibraryTitleSelectionMode.IncludeOnly,
                SourceLibraryId = IdCoder.Encode(11),
                InheritCollections = true,
                IncludeTitleIds = [IdCoder.Encode(42)],
                ShowMissingGames = true
            },
            IsDefault: true);

        var result = await InvokeAsync("Create", request, handler, CancellationToken.None);

        var response = result.ShouldBeOfType<Created<ContractLibrary>>();
        response.Location.ShouldBe($"/api/libraries/{id}");
        response.Value.ShouldBe(created);
        await handler.Received(1).HandleAsync(
            Arg.Is<CreateLibraryCommand>(command =>
                command.Name == "Arcade" &&
                command.IsDefault &&
                command.Configuration.TitleSelectionMode ==
                Romd.Domain.Libraries.LibraryTitleSelectionMode.IncludeOnly &&
                command.Configuration.SourceLibraryId == 11 && command.Configuration.InheritCollections &&
                command.Configuration.IncludeTitleIds.SequenceEqual(new[] { 42 }) &&
                command.Configuration.ShowMissingGames),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Update_MapsRouteAndOptionalDefaultToCommand()
    {
        var handler = Substitute.For<ICommandHandler<UpdateLibraryCommand, ContractLibrary>>();
        handler.HandleAsync(Arg.Any<UpdateLibraryCommand>(), Arg.Any<CancellationToken>())
            .Returns(NewDto(IdCoder.Encode(7), "Updated", isDefault: false));

        var result = await InvokeAsync(
            "Update",
            new Sqid(7),
            new UpdateLibraryRequest("Updated", IsDefault: false),
            handler,
            CancellationToken.None);

        result.ShouldBeOfType<Ok<ContractLibrary>>();
        await handler.Received(1).HandleAsync(
            Arg.Is<UpdateLibraryCommand>(command =>
                command.LibraryId == 7 &&
                command.Name == "Updated" &&
                command.Configuration == null &&
                command.IsDefault == false),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task GetPlatformFacets_PassesMinimumItemsToQuery()
    {
        var handler = Substitute.For<IQueryHandler<
            GetLibraryPlatformFacetsQuery,
            IReadOnlyList<LibraryFacet>>>();
        handler.HandleAsync(Arg.Any<GetLibraryPlatformFacetsQuery>(), Arg.Any<CancellationToken>())
            .Returns(Array.Empty<LibraryFacet>());

        var result = await InvokeAsync(
            "GetPlatformFacets",
            new Sqid(7),
            handler,
            3,
            CancellationToken.None);

        result.ShouldBeOfType<Ok<IReadOnlyList<LibraryFacet>>>();
        await handler.Received(1).HandleAsync(
            new GetLibraryPlatformFacetsQuery(7, 3),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task GetTitleReleaseDiagnostics_PassesBothOpaqueIdsToQuery()
    {
        var handler = Substitute.For<IQueryHandler<
            GetLibraryTitleReleaseDiagnosticsQuery, Page<ContractLibraryTitleReleaseDiagnostics>>>();
        handler.HandleAsync(
                Arg.Any<GetLibraryTitleReleaseDiagnosticsQuery>(),
                Arg.Any<CancellationToken>())
            .Returns(new Page<ContractLibraryTitleReleaseDiagnostics> { Items = [], HasNextPage = false });

        await InvokeAsync(
            "GetTitleReleaseDiagnostics",
            new Sqid(7),
            new Sqid(9),
            handler,
            "opaque-release-cursor",
            CancellationToken.None,
            37);

        await handler.Received(1).HandleAsync(
            new GetLibraryTitleReleaseDiagnosticsQuery(7, 9, "opaque-release-cursor", 37),
            Arg.Any<CancellationToken>());
    }

    [Theory]
    [InlineData("GetById")]
    [InlineData("GetPlatformFacets")]
    [InlineData("GetGenreFacets")]
    [InlineData("GetCollections")]
    [InlineData("GetTitleReleaseDiagnostics")]
    [InlineData("Update")]
    [InlineData("Delete")]
    [InlineData("ForceMaterialize")]
    public async Task MissingLibrary_ReturnsExactProblemEnvelope(string methodName)
    {
        var result = await InvokeMissingAsync(methodName);

        result.ShouldBeAssignableTo<IStatusCodeHttpResult>().StatusCode.ShouldBe(StatusCodes.Status404NotFound);
        var problem = result.ShouldBeAssignableTo<IValueHttpResult<ProblemDetails>>().Value.ShouldNotBeNull();
        problem.Extensions[ProblemResults.ErrorCodeExtensionName].ShouldBe("Libraries.NotFound");
        problem.Detail.ShouldBe("Library not found.");
        using var services = new ServiceCollection().AddLogging().BuildServiceProvider();
        await using var bodyStream = new MemoryStream();
        var context = new DefaultHttpContext
        {
            RequestServices = services,
            TraceIdentifier = "missing-library-test",
            Response = { Body = bodyStream }
        };
        await result.ExecuteAsync(context);
        context.Response.StatusCode.ShouldBe(StatusCodes.Status404NotFound);
        context.Response.ContentType.ShouldStartWith("application/problem+json");
        bodyStream.Position = 0;
        using var body = await JsonDocument.ParseAsync(bodyStream);
        body.RootElement.GetProperty("status").GetInt32().ShouldBe(404);
        body.RootElement.GetProperty("errorCode").GetString().ShouldBe("Libraries.NotFound");
        body.RootElement.GetProperty("detail").GetString().ShouldBe("Library not found.");
        body.RootElement.GetProperty("traceId").GetString().ShouldBe(Activity.Current?.Id ?? context.TraceIdentifier);
    }

    [Fact]
    public async Task Create_MissingName_IsRejectedBeforeTheHandlerWithTheSharedFieldProblem()
    {
        var handler = Substitute.For<ICommandHandler<CreateLibraryCommand, ContractLibrary>>();

        var result = await InvokeAsync(
            "Create",
            new CreateLibraryRequest(""),
            handler,
            CancellationToken.None);

        await handler.DidNotReceiveWithAnyArgs().HandleAsync(default!, default);

        result.ShouldBeAssignableTo<IStatusCodeHttpResult>().StatusCode
            .ShouldBe(StatusCodes.Status400BadRequest);
        var problem = result.ShouldBeAssignableTo<IValueHttpResult<ProblemDetails>>().Value;
        problem.ShouldNotBeNull();
        problem!.Extensions[ProblemResults.ErrorCodeExtensionName].ShouldBe("Libraries.NameRequired");
        var errors = problem.Extensions[ProblemResults.ErrorsExtensionName]
            .ShouldBeAssignableTo<IReadOnlyDictionary<string, string[]>>();
        errors!.Keys.ShouldContain("name");
    }

    [Fact]
    public async Task ForceMaterialize_ReturnsTypedAcceptedJobReferenceAndLocation()
    {
        var handler = Substitute.For<ICommandHandler<ForceMaterializeLibraryCommand, Guid>>();
        var jobId = Guid.NewGuid();
        handler.HandleAsync(Arg.Any<ForceMaterializeLibraryCommand>(), Arg.Any<CancellationToken>())
            .Returns(jobId);

        var result = await InvokeAsync(
            "ForceMaterialize",
            new Sqid(7),
            null,
            "approved-review",
            handler,
            CancellationToken.None);

        var accepted = result.ShouldBeOfType<Accepted<JobReference>>();
        accepted.Location.ShouldBe($"/api/jobs/{jobId}");
        accepted.Value.ShouldBe(new JobReference(jobId));
        await handler.Received(1).HandleAsync(
            new ForceMaterializeLibraryCommand(7, null, "approved-review"),
            Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task RouteMetadata_PreservesExactNamesAuthorizationAndResponseStatuses()
    {
        var builder = WebApplication.CreateBuilder();
        RegisterRouteDependencies(builder.Services);
        await using var app = builder.Build();
        app.MapLibraryEndpoints();
        var endpoints = ((IEndpointRouteBuilder)app).DataSources
            .SelectMany(source => source.Endpoints)
            .OfType<RouteEndpoint>()
            .ToList();

        EndpointExpectation[] expected =
        [
            new("/libraries/{libraryId}/configuration/preview", "POST", "PreviewLibraryConfiguration", [200, 400, 404, 409], typeof(LibraryEvaluation)),
            new("/libraries/{libraryId}/attachments", "GET", "ListLibraryAttachments", [200, 404], typeof(IReadOnlyList<LibraryAttachment>)),
            new("/libraries/{libraryId}/attachments", "PUT", "ReplaceLibraryAttachments", [204, 400, 404, 412, 428], typeof(void)),
            new("/collections/{collectionId}/picks", "GET", "ListCollectionPicks", [200, 400, 404, 409], typeof(LibraryPickPage)),
            new("/game-selections/preview", "POST", "PreviewGameSelection", [200, 400, 404, 409], typeof(GameSelectionPreview)),
            new("/game-selections/batch-apply", "POST", "ApplyGameSelection", [200, 400, 404, 409], typeof(LibraryPickSummary)),
            new("/libraries/{libraryId}/picks", "GET", "ListLibraryPicks", [200, 400, 404, 409], typeof(LibraryPickPage)),
            new("/libraries/{libraryId}/picks", "PATCH", "UpdateLibraryPicks", [200, 400, 404, 409, 412, 428], typeof(LibraryPickSummary)),
            new("/libraries/{libraryId}/titles", "GET", "BrowseLibraryTitles", [200, 400, 404, 409], typeof(LibraryBrowsePage)),
            new("/libraries/{libraryId}/titles/count", "GET", "CountLibraryTitles", [200, 400, 404, 409], typeof(LibraryBrowseCount)),
            new("/libraries/{libraryId}/preview", "GET", "ListLibraryPreviewTitles", [200, 400, 404, 409], typeof(Page<LibraryPreviewTitle>)),
            new("/libraries/{libraryId}/preview/stats", "GET", "GetLibraryPreviewStats", [200, 400, 404, 409], typeof(LibraryPreviewStats)),
            new("/collections/{collectionId}/library-placements", "GET", "ListCollectionLibraryPlacements", [200, 400, 404], typeof(Page<CollectionLibraryPlacement>)),
            new("/libraries", "GET", "ListLibraries", [200, 400], typeof(Page<ContractLibrary>)),
            new("/libraries/{libraryId}", "GET", "GetLibrary", [200, 404], typeof(ContractLibrary)),
            new("/libraries/{libraryId}/setup", "GET", "GetLibrarySetup", [200, 404, 409], typeof(ContractLibrary)),
            new("/libraries/{libraryId}/setup", "PUT", "UpdateLibrarySetup", [200, 400, 404, 409, 412, 428], typeof(ContractLibrary)),
            new("/libraries/{libraryId}/disc-set-options", "GET", "GetLibraryDiscSetOptions", [200, 400, 404], typeof(LibraryDiscSetOptions)),
            new("/libraries", "POST", "CreateLibrary", [201, 400, 409], typeof(ContractLibrary)),
            new("/libraries/{libraryId}", "PATCH", "UpdateLibrary", [200, 400, 404, 409], typeof(ContractLibrary)),
            new("/libraries/{libraryId}", "DELETE", "DeleteLibrary", [204, 404, 409], typeof(void)),
            new("/libraries/{libraryId}/materialize", "POST", "MaterializeLibrary", [202, 404, 409], typeof(JobReference)),
            new("/libraries/{libraryId}/publication", "GET", "GetLibraryPublicationStatus", [200, 404], typeof(LibraryPublicationStatus)),
            new("/libraries/{libraryId}/publication/review", "GET", "ReviewLibraryPublication", [200, 404, 409], typeof(LibraryPublicationReview)),
            new("/libraries/{libraryId}/facets/systems", "GET", "ListLibrarySystemFacets", [200, 404], typeof(IEnumerable<LibraryFacet>)),
            new("/libraries/{libraryId}/facets/genres", "GET", "ListLibraryGenreFacets", [200, 400, 404], typeof(Page<LibraryFacet>)),
            new("/libraries/{libraryId}/collections", "GET", "ListLibraryCollections", [200, 400, 404], typeof(Page<LibraryCollection>)),
            new("/libraries/{libraryId}/titles/{titleId}/releases", "GET", "ListLibraryTitleReleaseDiagnostics", [200, 400, 404], typeof(Page<ContractLibraryTitleReleaseDiagnostics>)),
            new("/libraries/{libraryId}/titles/{titleId}/visibility", "GET", "GetLibraryTitleVisibility", [200, 404, 409], typeof(LibraryTitleVisibility))
        ];

        endpoints.Count.ShouldBe(expected.Length);
        foreach (var item in expected)
        {
            var endpoint = endpoints.Single(candidate =>
                NormalizeRoute(candidate.RoutePattern.RawText) == NormalizeRoute(item.Route) &&
                candidate.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods.Contains(item.HttpMethod) == true);
            endpoint.Metadata.GetMetadata<IEndpointNameMetadata>()?.EndpointName.ShouldBe(item.Name);
            endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>()
                .Select(metadata => metadata.Policy)
                .ShouldContain(AuthorizationPolicies.RequireAdmin);
            endpoint.Metadata.GetOrderedMetadata<IProducesResponseTypeMetadata>()
                .Select(metadata => metadata.StatusCode)
                .Order()
                .ShouldBe(item.StatusCodes.Order());
            endpoint.Metadata.GetOrderedMetadata<IProducesResponseTypeMetadata>()
                .Single(metadata => metadata.StatusCode is >= 200 and < 300)
                .Type.ShouldBe(item.SuccessType);
        }

        var notFoundEndpoints = endpoints
            .Where(endpoint => endpoint.Metadata.GetOrderedMetadata<IProducesResponseTypeMetadata>()
                .Any(metadata => metadata.StatusCode == StatusCodes.Status404NotFound))
            .ToList();
        foreach (var endpoint in notFoundEndpoints)
        {
            var metadata = endpoint.Metadata.GetOrderedMetadata<IProducesResponseTypeMetadata>()
                .Single(item => item.StatusCode == StatusCodes.Status404NotFound);
            metadata.Type.ShouldBe(typeof(ProblemDetails));
            metadata.ContentTypes.ShouldBe(["application/problem+json"]);
        }

        var forceMaterialize = endpoints.Single(endpoint =>
            endpoint.Metadata.GetMetadata<IEndpointNameMetadata>()?.EndpointName ==
            "MaterializeLibrary");
        forceMaterialize.Metadata.GetOrderedMetadata<IProducesResponseTypeMetadata>()
            .Single(metadata => metadata.StatusCode == StatusCodes.Status202Accepted)
            .Type.ShouldBe(typeof(JobReference));
    }

    private static readonly string[] InScopeMethodNames =
    [
        "GetAll",
        "GetSetup",
        "UpdateSetup",
        "GetById",
        "Create",
        "Update",
        "Delete",
        "ForceMaterialize",
        "GetPlatformFacets",
        "GetGenreFacets",
        "GetCollections",
        "GetTitleReleaseDiagnostics"
    ];

    private static async Task<IResult> InvokeMissingAsync(string methodName)
    {
        return methodName switch
        {
            "GetById" => await InvokeMissingQuery<GetLibraryByIdQuery, ContractLibrary>(methodName, new Sqid(7)),
            "GetPlatformFacets" => await InvokeMissingQuery<
                GetLibraryPlatformFacetsQuery,
                IReadOnlyList<LibraryFacet>>(methodName, [new Sqid(7)], [1, CancellationToken.None]),
            "GetGenreFacets" => await InvokeMissingQuery<
                GetLibraryGenreFacetsQuery,
                Page<LibraryFacet>>(methodName, [new Sqid(7)], [null, CancellationToken.None, 1, 50]),
            "GetCollections" => await InvokeMissingQuery<
                GetLibraryCollectionsQuery,
                Page<LibraryCollection>>(methodName, [new Sqid(7)], [null, CancellationToken.None, 1, 50]),
            "GetTitleReleaseDiagnostics" => await InvokeMissingQuery<
                GetLibraryTitleReleaseDiagnosticsQuery,
                Page<ContractLibraryTitleReleaseDiagnostics>>(
                    methodName,
                    [new Sqid(7), new Sqid(9)],
                    [null, CancellationToken.None, 50]),
            "Update" => await InvokeMissingCommand<UpdateLibraryCommand, ContractLibrary>(
                methodName,
                new Sqid(7),
                new UpdateLibraryRequest("Missing")),
            "Delete" => await InvokeMissingCommand<DeleteLibraryCommand, Deleted>(methodName, new Sqid(7)),
            "ForceMaterialize" => await InvokeMissingCommand<ForceMaterializeLibraryCommand, Guid>(
                methodName,
                new Sqid(7), null!, null!),
            _ => throw new ArgumentOutOfRangeException(nameof(methodName))
        };
    }

    private static async Task<IResult> InvokeMissingQuery<TQuery, TResult>(
        string methodName,
        params object[] prefix)
        where TQuery : IQuery<TResult>
        => await InvokeMissingQuery<TQuery, TResult>(methodName, prefix, [CancellationToken.None]);

    private static async Task<IResult> InvokeMissingQuery<TQuery, TResult>(
        string methodName,
        object[] prefix,
        object?[] suffix)
        where TQuery : IQuery<TResult>
    {
        var handler = Substitute.For<IQueryHandler<TQuery, TResult>>();
        handler.HandleAsync(Arg.Any<TQuery>(), Arg.Any<CancellationToken>())
            .Returns(Task.FromResult<ErrorOr<TResult>>(LibraryErrors.NotFound()));
        return await InvokeAsync(methodName, [.. prefix, handler, .. suffix]);
    }

    private static async Task<IResult> InvokeMissingCommand<TCommand, TResult>(
        string methodName,
        params object[] prefix)
        where TCommand : ICommand<TResult>
    {
        var handler = Substitute.For<ICommandHandler<TCommand, TResult>>();
        handler.HandleAsync(Arg.Any<TCommand>(), Arg.Any<CancellationToken>())
            .Returns(Task.FromResult<ErrorOr<TResult>>(LibraryErrors.NotFound()));
        return await InvokeAsync(methodName, [.. prefix, handler, CancellationToken.None]);
    }

    private static void RegisterRouteDependencies(IServiceCollection services)
    {
        services.AddSingleton(Substitute.For<IQueryHandler<EvaluateLibraryQuery, LibraryEvaluation>>());
        services.AddSingleton(Substitute.For<IQueryHandler<GetLibraryAttachmentsQuery, IReadOnlyList<LibraryAttachment>>>());
        services.AddSingleton(Substitute.For<IQueryHandler<ListLibraryPicksQuery, LibraryPickPage>>());
        services.AddSingleton(Substitute.For<IQueryHandler<Romd.Admin.Application.Curation.Queries.PreviewGameSelection.PreviewGameSelectionQuery, GameSelectionPreview>>());
        services.AddSingleton(Substitute.For<ICommandHandler<Romd.Admin.Application.Curation.Commands.ApplyGameSelection.ApplyGameSelectionCommand, LibraryPickSummary>>());
        services.AddSingleton(Substitute.For<ICommandHandler<UpdateLibraryPicksCommand, LibraryPickSummary>>());
        services.AddSingleton(Substitute.For<IQueryHandler<BrowseLibraryQuery, LibraryBrowsePage>>());
        services.AddSingleton(Substitute.For<IQueryHandler<CountLibraryTitlesQuery, LibraryBrowseCount>>());
        services.AddSingleton(Substitute.For<IQueryHandler<GetLibraryPreviewQuery, Page<LibraryPreviewTitle>>>());
        services.AddSingleton(Substitute.For<IQueryHandler<GetLibraryPreviewStatsQuery, LibraryPreviewStats>>());
        services.AddSingleton(Substitute.For<IQueryHandler<GetCollectionPlacementsQuery, Page<CollectionLibraryPlacement>>>());
        services.AddSingleton(Substitute.For<ICommandHandler<SetLibraryAttachmentsCommand, Success>>());
        services.AddSingleton(Substitute.For<IQueryHandler<ListLibrariesQuery, Page<ContractLibrary>>>());
        services.AddSingleton(Substitute.For<IQueryHandler<GetLibraryByIdQuery, ContractLibrary>>());
        services.AddSingleton(Substitute.For<IQueryHandler<GetLibraryDiscSetOptionsQuery, LibraryDiscSetOptions>>());
        services.AddSingleton(Substitute.For<ICommandHandler<CreateLibraryCommand, ContractLibrary>>());
        services.AddSingleton(Substitute.For<ICommandHandler<UpdateLibraryCommand, ContractLibrary>>());
        services.AddSingleton(Substitute.For<ICommandHandler<DeleteLibraryCommand, Deleted>>());
        services.AddSingleton(Substitute.For<ICommandHandler<ForceMaterializeLibraryCommand, Guid>>());
        services.AddSingleton(Substitute.For<IQueryHandler<
            GetLibraryPlatformFacetsQuery,
            IReadOnlyList<LibraryFacet>>>());
        services.AddSingleton(Substitute.For<IQueryHandler<
            GetLibraryGenreFacetsQuery, Page<LibraryFacet>>>());
        services.AddSingleton(Substitute.For<IQueryHandler<
            GetLibraryCollectionsQuery, Page<LibraryCollection>>>());
        services.AddSingleton(Substitute.For<IQueryHandler<
            GetLibraryTitleReleaseDiagnosticsQuery, Page<ContractLibraryTitleReleaseDiagnostics>>>());
        services.AddSingleton(Substitute.For<IQueryHandler<GetLibraryTitleVisibilityQuery, LibraryTitleVisibility>>());
        services.AddSingleton(Substitute.For<IQueryHandler<GetLibraryPublicationStatusQuery, LibraryPublicationStatus>>());
        services.AddSingleton(Substitute.For<IQueryHandler<ReviewLibraryPublicationQuery, LibraryPublicationReview>>());
    }

    private static async Task<IResult> InvokeAsync(string methodName, params object?[] args)
    {
        var method = EndpointMethod(methodName);
        if (method.GetParameters().FirstOrDefault()?.ParameterType == typeof(Romd.Application.Common.ReferenceCatalog.IReferenceCatalogService))
            args = [Romd.Hosting.IntegrationTests.Infrastructure.TestReferenceCatalog.Create(), .. args];
        var task = method.Invoke(null, args);
        return await task.ShouldBeOfType<Task<IResult>>();
    }

    private static MethodInfo EndpointMethod(string methodName)
    {
        var method = typeof(LibraryEndpoints).GetMethod(
            methodName,
            BindingFlags.NonPublic | BindingFlags.Static);
        method.ShouldNotBeNull();
        return method;
    }

    private static void AssertFieldProblem(IResult result, string errorCode, params string[] fields)
    {
        result.ShouldBeAssignableTo<IStatusCodeHttpResult>()!.StatusCode.ShouldBe(StatusCodes.Status400BadRequest);
        var problem = result.ShouldBeAssignableTo<IValueHttpResult<ProblemDetails>>()!.Value.ShouldNotBeNull();
        problem.Extensions[ProblemResults.ErrorCodeExtensionName].ShouldBe(errorCode);
        problem.Extensions[ProblemResults.ErrorsExtensionName]
            .ShouldBeAssignableTo<IReadOnlyDictionary<string, string[]>>()!.Keys.ShouldBe(fields, ignoreOrder: true);
    }

    private static void AssertParameters(string methodName, params Type[] expected) =>
        EndpointMethod(methodName).GetParameters()
            .Select(parameter => parameter.ParameterType)
            .Where(type => type != typeof(Romd.Application.Common.ReferenceCatalog.IReferenceCatalogService))
            .ShouldBe(expected);

    private static string NormalizeRoute(string? route) =>
        (route ?? string.Empty).TrimEnd('/');

    private static ContractLibrary NewDto(string id, string name, bool isDefault) =>
        new()
        {
            Id = id,
            Name = name,
            Configuration = new ContractLibraryConfiguration(),
            ConfigurationState = LibraryConfigurationState.Valid.ToString(),
            IsDefault = isDefault,
            NeedsMaterialization = true,
            ItemCount = 0,
            ExportFormats = [],
            CreatedAt = DateTimeOffset.UtcNow
        };

    private sealed record EndpointExpectation(
        string Route,
        string HttpMethod,
        string Name,
        int[] StatusCodes,
        Type SuccessType);
}
