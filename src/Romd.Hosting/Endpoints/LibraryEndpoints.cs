using System.ComponentModel.DataAnnotations;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Romd.Admin.Application.Curation.Commands.ApplyGameSelection;
using Romd.Contracts.Common.Models;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Admin.Application.Libraries.Queries.GetLibraryDiscSetOptions;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Admin.Application.Libraries.Queries.EvaluateLibrary;
using ErrorOr;
using Romd.Admin.Application.Libraries.Commands.SetLibraryAttachments;
using Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;
using Microsoft.AspNetCore.Mvc;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Libraries.Commands.CreateLibrary;
using Romd.Admin.Application.Libraries.Commands.DeleteLibrary;
using Romd.Admin.Application.Libraries.Commands.ForceMaterializeLibrary;
using Romd.Admin.Application.Libraries.Commands.UpdateLibrary;
using Romd.Admin.Application.Libraries.Queries.GetLibraryById;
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
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Libraries;
using Romd.Host.Authorization;
using JobReference = Romd.Contracts.Management.Models.JobReference;

using ContractContentRatingPolicy = Romd.Contracts.Management.Libraries.ContentRatingPolicy;
using ContractLibrary = Romd.Contracts.Management.Libraries.Library;
using ContractLibraryConfiguration = Romd.Contracts.Management.Libraries.LibraryConfiguration;
using ContractLibraryTitleReleaseDiagnostics = Romd.Contracts.Management.Libraries.LibraryTitleReleaseDiagnostics;

using ContentRatingPolicy = Romd.Domain.Libraries.ContentRatingPolicy;
using LibraryConfiguration = Romd.Domain.Libraries.LibraryConfiguration;

namespace Romd.Host.Endpoints;

public static class LibraryEndpoints
{
    public static IEndpointRouteBuilder MapLibraryEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/libraries")
            .WithTags("Libraries")
            .RequireAuthorization(AuthorizationPolicies.RequireAdmin);

        group.MapGet("", GetAll)
            .WithName("ListLibraries")
            .Produces<Page<ContractLibrary>>().ProducesProblems(400);

        group.MapGet("{libraryId}", GetById)
            .WithName("GetLibrary")
            .Produces<ContractLibrary>()
            .ProducesProblems(StatusCodes.Status404NotFound);

        group.MapGet("{libraryId}/disc-set-options", async (Sqid libraryId, string? query, string? cursor,
            [Range(1, 100)] int? limit, IQueryHandler<GetLibraryDiscSetOptionsQuery, LibraryDiscSetOptions> handler, CancellationToken ct) =>
        {
            var result = await handler.HandleAsync(new(libraryId, cursor, limit ?? 100, query), ct);
            return result.Match<IResult>(Results.Ok, errors => errors.ToProblem());
        }).WithName("GetLibraryDiscSetOptions").Produces<LibraryDiscSetOptions>().ProducesProblems(400, 404);

        group.MapPost("", Create)
            .WithName("CreateLibrary")
            .ProducesCreated<ContractLibrary>()
            .ProducesProblems(StatusCodes.Status400BadRequest, StatusCodes.Status409Conflict);

        group.MapPatch("{libraryId}", Update)
            .WithName("UpdateLibrary")
            .Produces<ContractLibrary>()
            .ProducesProblems(StatusCodes.Status404NotFound)
            .ProducesProblems(StatusCodes.Status400BadRequest, StatusCodes.Status409Conflict);

        group.MapDelete("{libraryId}", Delete)
            .WithName("DeleteLibrary")
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblems(StatusCodes.Status404NotFound)
            .ProducesProblems(StatusCodes.Status409Conflict);

        group.MapPost("{libraryId}/materialize", ForceMaterialize)
            .WithName("MaterializeLibrary")
            .ProducesAcceptedJob()
            .ProducesProblems(404, 409);

        group.MapGet("{libraryId}/publication", async (Sqid libraryId,
            IQueryHandler<GetLibraryPublicationStatusQuery, LibraryPublicationStatus> handler, CancellationToken ct) =>
            (await handler.HandleAsync(new(libraryId.Value), ct)).Match(Results.Ok, ToLibraryProblem))
            .WithName("GetLibraryPublicationStatus").Produces<LibraryPublicationStatus>().ProducesProblems(404);

        group.MapGet("{libraryId}/publication/review", async (Sqid libraryId,
            IQueryHandler<ReviewLibraryPublicationQuery, LibraryPublicationReview> handler, CancellationToken ct) =>
            (await handler.HandleAsync(new(libraryId.Value), ct)).Match(Results.Ok, ToLibraryProblem))
            .WithName("ReviewLibraryPublication").Produces<LibraryPublicationReview>().ProducesProblems(404, 409);

        group.MapGet("{libraryId}/facets/systems", GetPlatformFacets)
            .WithName("ListLibrarySystemFacets")
            .Produces<IEnumerable<LibraryFacet>>().ProducesProblems(404).WithDescription("At most one facet per configured reference system.");

        group.MapGet("{libraryId}/facets/genres", GetGenreFacets)
            .WithName("ListLibraryGenreFacets")
            .Produces<Page<LibraryFacet>>().ProducesProblems(400, 404);

        group.MapGet("{libraryId}/collections", GetCollections)
            .WithName("ListLibraryCollections")
            .Produces<Page<LibraryCollection>>().ProducesProblems(400, 404);

        app.MapGet("/collections/{collectionId}/picks", ListCollectionPicks)
            .RequireAuthorization(AuthorizationPolicies.RequireAdmin).WithTags("Collections")
            .WithName("ListCollectionPicks").Produces<LibraryPickPage>().ProducesProblems(404, 409);
        var selections = app.MapGroup("/game-selections").RequireAuthorization(AuthorizationPolicies.RequireAdmin)
            .WithTags("Game selections");
        selections.MapPost("/preview", async (PreviewGameSelectionRequest request,
            IQueryHandler<PreviewGameSelectionQuery, GameSelectionPreview> handler, CancellationToken ct) =>
            (await handler.HandleAsync(new(request), ct)).Match(Results.Ok, ToLibraryProblem))
            .WithName("PreviewGameSelection").Produces<GameSelectionPreview>().ProducesProblems(400, 404, 409);
        selections.MapPost("/batch-apply", async (ApplyGameSelectionRequest request,
            ICommandHandler<ApplyGameSelectionCommand, LibraryPickSummary> handler, CancellationToken ct) =>
            (await handler.HandleAsync(new(request), ct)).Match(Results.Ok, ToLibraryProblem))
            .WithName("ApplyGameSelection").Produces<LibraryPickSummary>().ProducesProblems(400, 404, 409);

        group.MapGet("{libraryId}/setup", GetSetup)
            .WithName("GetLibrarySetup").Produces<ContractLibrary>().ProducesProblems(404, 409).ETagOnlyRead();

        group.MapPut("{libraryId}/setup", UpdateSetup)
            .WithName("UpdateLibrarySetup").Produces<ContractLibrary>().ProducesProblems(404, 409).ConditionalWrite();

        group.MapGet("{libraryId}/picks", ListPicks)
            .WithName("ListLibraryPicks").Produces<LibraryPickPage>().ProducesProblems(404, 409).ETagOnlyRead();

        group.MapPatch("{libraryId}/picks", UpdatePicks)
            .WithName("UpdateLibraryPicks").Produces<LibraryPickSummary>().ProducesProblems(404, 409).ConditionalWrite();

        group.MapGet("{libraryId}/titles", BrowseTitles)
            .WithName("BrowseLibraryTitles")
            .WithDescription("Browse this library's published owned games. Each cursor is bound to the filters and result version.")
            .Produces<LibraryBrowsePage>().ProducesProblems(404, 409);
        group.MapGet("{libraryId}/titles/count", CountTitles)
            .WithName("CountLibraryTitles")
            .WithDescription("Count distinct matching Live games without reading artwork. Compare observationId with the displayed page.")
            .Produces<LibraryBrowseCount>().ProducesProblems(404, 409);

        group.MapGet("{libraryId}/titles/{titleId}/releases", GetTitleReleaseDiagnostics)
            .WithName("ListLibraryTitleReleaseDiagnostics")
            .Produces<Page<ContractLibraryTitleReleaseDiagnostics>>().ProducesProblems(400)
            .ProducesProblems(StatusCodes.Status404NotFound);

        group.MapGet("{libraryId}/titles/{titleId}/visibility", async (Sqid libraryId, Sqid titleId,
            IQueryHandler<GetLibraryTitleVisibilityQuery, LibraryTitleVisibility> handler, CancellationToken ct) =>
            (await handler.HandleAsync(new(libraryId.Value, titleId.Value), ct)).Match(Results.Ok, ToLibraryProblem))
            .WithName("GetLibraryTitleVisibility")
            .WithDescription("Compare one title's current saved-rule eligibility with its owned visibility in the active publication.")
            .Produces<LibraryTitleVisibility>().ProducesProblems(404, 409);

        group.MapGet("{libraryId}/attachments", GetAttachments)
            .WithName("ListLibraryAttachments").Produces<IReadOnlyList<LibraryAttachment>>().ProducesProblems(404).WithDescription("At most 500 attachments; the replacement write enforces uniqueness and this bound.");
        group.MapPut("{libraryId}/attachments", SetAttachments)
            .WithName("ReplaceLibraryAttachments").Produces(StatusCodes.Status204NoContent).ProducesProblems(404)
            .WithDescription("Replace the draft shelf layout using the ETag from GET /api/libraries/{libraryId}/setup.")
            .ConditionalWriteWithoutETag();
        group.MapGet("{libraryId}/preview", GetPreview)
            .WithName("ListLibraryPreviewTitles")
            .WithDescription("Defaults to Live. All other views require a Draft observationId from preview/stats. HiddenOnShelf requires collectionId. Only Hidden, HiddenOnShelf and Removed accept a reason.")
            .Produces<Page<LibraryPreviewTitle>>().ProducesProblems(400, 404, 409);
        group.MapGet("{libraryId}/preview/stats", GetPreviewStats)
            .WithName("GetLibraryPreviewStats")
            .WithDescription("Start a preview observation. Draft compares the saved configuration with Live. Live reads only the published audience.")
            .Produces<LibraryPreviewStats>().ProducesProblems(400, 404, 409);
        app.MapGet("/collections/{collectionId}/library-placements", GetCollectionPlacements).RequireAuthorization(AuthorizationPolicies.RequireAdmin)
            .WithName("ListCollectionLibraryPlacements").Produces<Page<CollectionLibraryPlacement>>().ProducesProblems(400, 404);
        group.MapPost("{libraryId}/configuration/preview", Evaluate)
            .WithName("PreviewLibraryConfiguration").Produces<LibraryEvaluation>()
            .ProducesProblems(StatusCodes.Status400BadRequest)
            .ProducesProblems(StatusCodes.Status409Conflict)
            .ProducesProblems(StatusCodes.Status404NotFound);
        return app;
    }

    private static async Task<IResult> Evaluate([FromServices] IReferenceCatalogService referenceCatalog, Sqid libraryId, LibraryEvaluationRequest request,
        IQueryHandler<EvaluateLibraryQuery, LibraryEvaluation> handler, CancellationToken ct)
    {
        if (request.Configuration is null)
            return ProblemResults.ValidationProblem("Libraries.InvalidConfiguration", "configuration", "Configuration is required.");
        var failures = new Dictionary<string, string[]>();
        var configuration = await MapConfigFromDto(request.Configuration, referenceCatalog, failures, ct);
        var resume = RequestBodyIds.CollectOptional(request.ResumeAfterTitleId, "resumeAfterTitleId", failures);
        if (resume.HasValue && request.Cursor is not null)
            failures["resumeAfterTitleId"] = ["Restart from a title or continue with a cursor, not both."];
        CollectionChange? change = null;
        if (request.CollectionChange is { } edit)
        {
            int collectionId = RequestBodyIds.Collect([edit.CollectionId], "collectionChange.collectionId", failures)[0];
            var ids = RequestBodyIds.Collect(edit.TitleIds ?? [], "collectionChange.titleIds", failures).ToArray();
            if (ids.Length is < 1 or > 24 || ids.Distinct().Count() != ids.Length)
                failures["collectionChange.titleIds"] = ["Choose between one and 24 distinct games."];
            change = new(collectionId, ids, edit.Adding);
        }
        if (configuration is null || failures.Count > 0)
            return InvalidConfiguration(failures);
        var result = await handler.HandleAsync(new(libraryId.Value, configuration, request.View, request.Query, resume ?? 0,
            request.Cursor, request.Limit, change, request.UseSavedChoices), ct);
        return result.Match(Results.Ok, ToLibraryProblem);
    }

    private static async Task<IResult> GetCollectionPlacements(Sqid collectionId, string? cursor,
        IQueryHandler<GetCollectionPlacementsQuery, Page<CollectionLibraryPlacement>> handler, CancellationToken ct, [Range(1, 100)] int limit = 50) =>
        (await handler.HandleAsync(new(collectionId.Value, cursor, limit), ct)).Match(Results.Ok, ToLibraryProblem);

    private static async Task<IResult> GetAttachments(Sqid libraryId,
        IQueryHandler<GetLibraryAttachmentsQuery, IReadOnlyList<LibraryAttachment>> handler, CancellationToken ct)
    {
        var result = await handler.HandleAsync(new GetLibraryAttachmentsQuery(libraryId), ct);
        return result.Match(Results.Ok, ToLibraryProblem);
    }

    private static async Task<IResult> SetAttachments(Sqid libraryId, HttpContext context, SetLibraryAttachmentsRequest request,
        ICommandHandler<SetLibraryAttachmentsCommand, Success> handler, CancellationToken ct)
    {
        var condition = Preconditions.IfMatch(context, "Libraries");
        if (condition.IsError)
            return ToLibraryProblem(condition.Errors);
        if (request.Collections is null || request.Collections.Any(c => c is null))
            return ProblemResults.ValidationProblem("Libraries.InvalidAttachments", "collections", "Choose a collection array with no null members.");
        if (RequestBodyIds.DecodeAll(request.Collections.Select(c => c.CollectionId), "collections", InvalidIdCode,
                out IReadOnlyList<int> ids) is { } problem)
            return problem;
        var result = await handler.HandleAsync(new SetLibraryAttachmentsCommand(libraryId,
            ids.Select((id, index) => (id, request.Collections[index].IsFeatured)).ToList(), condition.Value,
            ids.Where((_, index) => request.Collections[index].ConfirmSmart).ToArray()), ct);
        return result.Match(_ => Results.NoContent(), ToLibraryProblem);
    }

    private static async Task<IResult> ListPicks(Sqid libraryId, HttpContext context,
        IQueryHandler<ListLibraryPicksQuery, LibraryPickPage> handler, CancellationToken ct,
        LibraryPickScope scope = LibraryPickScope.Available, [StringLength(200)] string? query = null,
        SystemKeyParameter? systemKey = null, [StringLength(200, MinimumLength = 1)] string? genre = null,
        bool localFilesOnly = false, string? cursor = null, [Range(1, 100)] int limit = 24,
        [StringLength(32, MinimumLength = 32)] string? ruleKey = null, Sqid? sourceId = null, Sqid? titleId = null) =>
        (await handler.HandleAsync(new(libraryId, scope, query, systemKey?.SystemId, genre, localFilesOnly,
            cursor, limit, false, ruleKey, sourceId, titleId), ct))
            .Match(page => Results.Ok(page).WithETag(context, page.Revision), ToLibraryProblem);

    private static async Task<IResult> ListCollectionPicks(Sqid collectionId,
        IQueryHandler<ListLibraryPicksQuery, LibraryPickPage> handler, CancellationToken ct,
        LibraryPickScope scope = LibraryPickScope.Available, [StringLength(200)] string? query = null,
        SystemKeyParameter? systemKey = null, [StringLength(200, MinimumLength = 1)] string? genre = null,
        bool localFilesOnly = false, string? cursor = null, [Range(1, 100)] int limit = 24,
        [StringLength(32, MinimumLength = 32)] string? ruleKey = null, Sqid? titleId = null) =>
        (await handler.HandleAsync(new(collectionId, scope, query, systemKey?.SystemId, genre, localFilesOnly,
            cursor, limit, true, ruleKey, null, titleId), ct))
            .Match(Results.Ok, ToLibraryProblem);

    private static async Task<IResult> GetSetup(Sqid libraryId, HttpContext context,
        IQueryHandler<GetLibraryByIdQuery, ContractLibrary> handler, CancellationToken ct)
    {
        var result = await handler.HandleAsync(new(libraryId, true), ct);
        if (result.IsError)
            return ToLibraryProblem(result.Errors);
        return result.Value.Revision is { } revision
            ? Results.Ok(result.Value).WithETag(context, revision)
            : ToLibraryProblem([Error.Conflict("Libraries.InvalidBaseline", "Repair the library configuration before editing sources.")]);
    }

    private static async Task<IResult> UpdateSetup(Sqid libraryId, HttpContext context,
        ContractLibraryConfiguration request, [FromServices] IReferenceCatalogService referenceCatalog,
        ICommandHandler<UpdateLibraryCommand, ContractLibrary> handler, CancellationToken ct)
    {
        var condition = Preconditions.IfMatch(context, "Libraries");
        if (condition.IsError)
            return ToLibraryProblem(condition.Errors);
        var failures = new Dictionary<string, string[]>();
        var configuration = await MapConfigFromDto(request, referenceCatalog, failures, ct);
        if (configuration is null || failures.Count > 0)
            return InvalidConfiguration(failures);
        LibraryShelf[]? shelves = null;
        if (request.Shelves is { } layout)
        {
            if (layout.Any(s => s is null))
                return ProblemResults.ValidationProblem("Libraries.InvalidAttachments", "shelves", "Choose a valid shelf layout.");
            if (RequestBodyIds.DecodeAll(layout.Select(s => s.CollectionId), "shelves", InvalidIdCode,
                    out IReadOnlyList<int> ids) is { } problem)
                return problem;
            shelves = ids.Select((id, index) => new LibraryShelf(id, layout[index].IsFeatured)).ToArray();
        }
        var result = await handler.HandleAsync(new(libraryId, string.Empty, configuration, null,
            SetupPrecondition: condition.Value, Shelves: shelves), ct);
        return result.Match(library => Results.Ok(library).WithETag(context, library.Revision!), ToLibraryProblem);
    }

    private static async Task<IResult> UpdatePicks(Sqid libraryId, HttpContext context, UpdateLibraryPicksRequest request,
        ICommandHandler<UpdateLibraryPicksCommand, LibraryPickSummary> handler, CancellationToken ct)
    {
        var condition = Preconditions.IfMatch(context, "Libraries");
        if (condition.IsError)
            return ToLibraryProblem(condition.Errors);
        if (request.Add is null || request.Remove is null)
            return ProblemResults.ValidationProblem("Libraries.InvalidPicks", "picks", "Supply both add and remove arrays.");
        if (RequestBodyIds.DecodeAll(request.Add, "add", InvalidIdCode, out var add) is { } addError)
            return addError;
        if (RequestBodyIds.DecodeAll(request.Remove, "remove", InvalidIdCode, out var remove) is { } removeError)
            return removeError;

        var result = await handler.HandleAsync(new(libraryId, add, remove, condition.Value), ct);
        return result.Match(summary => Results.Ok(summary).WithETag(context, summary.Revision), ToLibraryProblem);
    }

    private static async Task<IResult> BrowseTitles(Sqid libraryId,
        IQueryHandler<BrowseLibraryQuery, LibraryBrowsePage> handler, CancellationToken ct,
        Sqid? collectionId = null, [StringLength(200)] string? query = null, SystemKeyParameter? systemKey = null,
        [StringLength(200, MinimumLength = 1)] string? genre = null, LibraryCoverage coverage = LibraryCoverage.All,
        LibraryCompleteness completeness = LibraryCompleteness.All, LibraryBrowseOrder order = LibraryBrowseOrder.Name,
        string? cursor = null, [Range(1, 100)] int limit = 48) =>
        (await handler.HandleAsync(new(new(libraryId.Value, collectionId?.Value, query, systemKey?.SystemId, genre,
            coverage, completeness), order, cursor, limit), ct)).Match(Results.Ok, ToLibraryProblem);

    private static async Task<IResult> CountTitles(Sqid libraryId,
        IQueryHandler<CountLibraryTitlesQuery, LibraryBrowseCount> handler, CancellationToken ct,
        Sqid? collectionId = null, [StringLength(200)] string? query = null, SystemKeyParameter? systemKey = null,
        [StringLength(200, MinimumLength = 1)] string? genre = null, LibraryCoverage coverage = LibraryCoverage.All,
        LibraryCompleteness completeness = LibraryCompleteness.All) =>
        (await handler.HandleAsync(new(new(libraryId.Value, collectionId?.Value, query, systemKey?.SystemId, genre,
            coverage, completeness)), ct)).Match(Results.Ok, ToLibraryProblem);

    private static async Task<IResult> GetPreview(Sqid libraryId, IQueryHandler<GetLibraryPreviewQuery, Page<LibraryPreviewTitle>> handler,
        Sqid? collectionId = null, string? cursor = null, [Range(1, 100)] int limit = 48, LibraryPreviewView view = LibraryPreviewView.Live,
        [StringLength(100, MinimumLength = 1)] string? observationId = null, [StringLength(200)] string? query = null,
        [StringLength(100, MinimumLength = 1)] string? reason = null, CancellationToken ct = default) =>
        (await handler.HandleAsync(new(libraryId.Value, collectionId?.Value, cursor, limit, view, observationId, query, reason), ct))
            .Match(Results.Ok, ToLibraryProblem);

    private static async Task<IResult> GetPreviewStats(Sqid libraryId, IQueryHandler<GetLibraryPreviewStatsQuery, LibraryPreviewStats> handler,
        LibraryPreviewStatsView view = LibraryPreviewStatsView.Draft, CancellationToken ct = default) =>
        (await handler.HandleAsync(new(libraryId.Value, view), ct)).Match(Results.Ok, ToLibraryProblem);

    private static async Task<IResult> GetAll(IQueryHandler<ListLibrariesQuery, Page<ContractLibrary>> handler,
        string? query, string? cursor, CancellationToken cancellationToken, [Range(1, 100)] int limit = 50, bool setupOnly = false)
    {
        var result = await handler.HandleAsync(new ListLibrariesQuery(query, cursor, limit, setupOnly), cancellationToken);
        return result.Match(Results.Ok, errors => errors.ToProblem());
    }

    private static async Task<IResult> GetById(Sqid libraryId,
        IQueryHandler<GetLibraryByIdQuery, ContractLibrary> handler,
        CancellationToken cancellationToken)
    {
        var result = await handler.HandleAsync(new GetLibraryByIdQuery(libraryId), cancellationToken);
        return result.Match(Results.Ok, ToLibraryProblem);
    }

    private static async Task<IResult> Create([FromServices] IReferenceCatalogService referenceCatalog,
        [FromBody] CreateLibraryRequest request,
        ICommandHandler<CreateLibraryCommand, ContractLibrary> handler,
        CancellationToken cancellationToken)
    {
        var failures = new Dictionary<string, string[]>();
        CollectName(request.Name, failures);
        var configuration = request.Configuration is not null
            ? await MapConfigFromDto(request.Configuration, referenceCatalog, failures, cancellationToken)
            : new LibraryConfiguration();
        if (configuration is null)
            return InvalidConfiguration(failures);
        if (failures.Count > 0)
            return NameRequired(failures);
        var result = await handler.HandleAsync(
            new CreateLibraryCommand(request.Name, configuration, request.IsDefault),
            cancellationToken);
        return result.Match(
            created => Results.Created($"/api/libraries/{created.Id}", created),
            ToLibraryProblem);
    }

    private static async Task<IResult> Update([FromServices] IReferenceCatalogService referenceCatalog,
        Sqid libraryId,
        [FromBody] UpdateLibraryRequest request,
        ICommandHandler<UpdateLibraryCommand, ContractLibrary> handler,
        CancellationToken cancellationToken)
    {
        var failures = new Dictionary<string, string[]>();
        CollectName(request.Name, failures);
        LibraryConfiguration? configuration = null;
        if (request.Configuration is not null)
        {
            configuration = await MapConfigFromDto(request.Configuration, referenceCatalog, failures, cancellationToken);
            if (configuration is null)
                return InvalidConfiguration(failures);
        }

        if (failures.Count > 0)
            return NameRequired(failures);

        var result = await handler.HandleAsync(
            new UpdateLibraryCommand(libraryId, request.Name, configuration, request.IsDefault, request.PreserveHandpicks),
            cancellationToken);
        return result.Match(Results.Ok, ToLibraryProblem);
    }

    private static async Task<IResult> Delete(Sqid libraryId,
        ICommandHandler<DeleteLibraryCommand, Deleted> handler,
        CancellationToken cancellationToken)
    {
        var result = await handler.HandleAsync(new DeleteLibraryCommand(libraryId), cancellationToken);
        return result.Match(_ => Results.NoContent(), ToLibraryProblem);
    }

    private static async Task<IResult> ForceMaterialize(Sqid libraryId, Guid? reviewedRevision, string? exceptionReviewId,
        ICommandHandler<ForceMaterializeLibraryCommand, Guid> handler,
        CancellationToken cancellationToken)
    {
        var result = await handler.HandleAsync(
            new ForceMaterializeLibraryCommand(libraryId, reviewedRevision, exceptionReviewId),
            cancellationToken);
        return result.Match(
            JobAccepted.Result,
            ToLibraryProblem);
    }

    private static async Task<IResult> GetPlatformFacets(Sqid libraryId,
        IQueryHandler<GetLibraryPlatformFacetsQuery, IReadOnlyList<LibraryFacet>> handler,
        int minimumItems = 1,
        CancellationToken cancellationToken = default)
    {
        var result = await handler.HandleAsync(
            new GetLibraryPlatformFacetsQuery(libraryId, minimumItems),
            cancellationToken);
        return result.Match(Results.Ok, ToLibraryProblem);
    }

    private static async Task<IResult> GetGenreFacets(Sqid libraryId, IQueryHandler<GetLibraryGenreFacetsQuery, Page<LibraryFacet>> handler, string? cursor,
        CancellationToken ct, [Range(0, int.MaxValue)] int minimumItems = 1, [Range(1, 100)] int limit = 50) =>
        (await handler.HandleAsync(new(libraryId.Value, minimumItems, cursor, limit), ct)).Match(Results.Ok, ToLibraryProblem);

    private static async Task<IResult> GetCollections(Sqid libraryId, IQueryHandler<GetLibraryCollectionsQuery, Page<LibraryCollection>> handler, string? cursor,
        CancellationToken ct, [Range(0, int.MaxValue)] int minimumItems = 1, [Range(1, 100)] int limit = 50) =>
        (await handler.HandleAsync(new(libraryId.Value, minimumItems, cursor, limit), ct)).Match(Results.Ok, ToLibraryProblem);

    private static async Task<IResult> GetTitleReleaseDiagnostics(Sqid libraryId, Sqid titleId, IQueryHandler<GetLibraryTitleReleaseDiagnosticsQuery, Page<ContractLibraryTitleReleaseDiagnostics>> handler, string? cursor,
        CancellationToken ct, [Range(1, 100)] int limit = 50) =>
        (await handler.HandleAsync(new(libraryId.Value, titleId.Value, cursor, limit), ct)).Match(Results.Ok, ToLibraryProblem);

    /// <summary>
    ///     Maps a configuration body, recording every invalid id or system key by field in the
    ///     request's <paramref name="failures" />, so one envelope reports the configuration's failures
    ///     with the request's others. The configuration is <c>null</c> exactly when one of its fields
    ///     failed.
    /// </summary>
    private static async Task<LibraryConfiguration?> MapConfigFromDto(ContractLibraryConfiguration dto,
        [FromServices] IReferenceCatalogService referenceCatalog, IDictionary<string, string[]> failures, CancellationToken ct)
    {
        int priorFailures = failures.Count;
        // Omitted arrays retain their contract defaults. Reject explicit nulls before
        // decoding IDs so a malformed exclusion never silently widens access.
        void CheckArray(object? value, string field)
        {
            if (value is null)
                failures[$"configuration.{field}"] = ["Expected an array."];
        }

        CheckArray(dto.Bundles, "bundles");
        CheckArray(dto.LibraryInputs, "libraryInputs");
        CheckArray(dto.SourceCollectionIds, "sourceCollectionIds");
        CheckArray(dto.RequiredCollectionIds, "requiredCollectionIds");
        CheckArray(dto.ExcludedCollectionIds, "excludedCollectionIds");
        CheckArray(dto.MatchingSystemKeys, "matchingSystemKeys");
        CheckArray(dto.MatchingGenres, "matchingGenres");
        CheckArray(dto.AllowedSystemKeys, "allowedSystemKeys");
        CheckArray(dto.AllowedGenres, "allowedGenres");
        CheckArray(dto.ExcludedDatIds, "excludedDatIds");
        CheckArray(dto.SelectedDiscSetIds, "selectedDiscSetIds");
        CheckArray(dto.IncludeTitleIds, "includeTitleIds");
        CheckArray(dto.ExcludeTitleIds, "excludeTitleIds");
        if (dto.ContentRatingPolicy is { } rating)
            CheckArray(rating.BoardPreference, "contentRatingPolicy.boardPreference");
        if (failures.Count > priorFailures)
            return null;

        var sourceId = RequestBodyIds.CollectOptional(dto.SourceLibraryId, "configuration.sourceLibraryId", failures);
        var excludedDatIds = RequestBodyIds.Collect(dto.ExcludedDatIds, "configuration.excludedDatIds", failures);
        var selectedDiscSetIds = RequestBodyIds.Collect(dto.SelectedDiscSetIds, "configuration.selectedDiscSetIds", failures);
        var bundles = new List<Romd.Domain.Libraries.LibraryBundleInput>();
        foreach (var bundle in dto.Bundles)
        {
            if (bundle is null || !IdCoder.TryDecode(bundle.Id, out int bundleId) ||
                !Guid.TryParseExact(bundle.Version, "D", out var version) || bundle.CollectionIds is null ||
                string.IsNullOrWhiteSpace(bundle.Name))
            {
                failures["configuration.bundles"] = ["Choose a current bundle."];
                break;
            }
            var ids = RequestBodyIds.Collect(bundle.CollectionIds, "configuration.bundles.collectionIds", failures);
            var skipped = RequestBodyIds.Collect(bundle.SkippedCollectionIds ?? [], "configuration.bundles.skippedCollectionIds", failures);
            bundles.Add(new(bundleId, bundle.Name, version, ids) { SkippedCollectionIds = skipped });
        }
        var sourceCollectionIds = RequestBodyIds.Collect(dto.SourceCollectionIds, "configuration.sourceCollectionIds", failures);
        var required = RequestBodyIds.Collect(dto.RequiredCollectionIds, "configuration.requiredCollectionIds", failures);
        var excluded = RequestBodyIds.Collect(dto.ExcludedCollectionIds, "configuration.excludedCollectionIds", failures);
        var inputIds = RequestBodyIds.Collect(dto.LibraryInputs.Select(i => i?.LibraryId), "configuration.libraryInputs", failures);
        var matching = await referenceCatalog.CollectBodySystemKeysAsync(
            dto.MatchingSystemKeys, "configuration.matchingSystemKeys", failures, ct);
        var includeTitleIds = RequestBodyIds.Collect(dto.IncludeTitleIds, "configuration.includeTitleIds", failures);
        var excludeTitleIds = RequestBodyIds.Collect(dto.ExcludeTitleIds, "configuration.excludeTitleIds", failures);
        var systemIds = await referenceCatalog.CollectBodySystemKeysAsync(
            dto.AllowedSystemKeys, "configuration.allowedSystemKeys", failures, ct);
        if (failures.Count > priorFailures)
            return null;

        var policy = dto.ContentRatingPolicy is not null
            ? MapPolicyFromDto(dto.ContentRatingPolicy)
            : new ContentRatingPolicy();

        return new LibraryConfiguration
        {
            TitleSelectionMode = dto.TitleSelectionMode.ToDomain(),
            AllowedPlatformIds = systemIds,
            ExcludedDatIds = excludedDatIds,
            ContentRatingPolicy = policy,
            AllowedGenres = dto.AllowedGenres.ToList(),
            UnknownGenrePolicy = dto.UnknownGenrePolicy.ToDomain(),
            IncludeUntrackedTitles = dto.IncludeUntrackedTitles,
            ShowMissingGames = dto.ShowMissingGames,
            SelectedDiscSetIds = selectedDiscSetIds,
            SourceLibraryId = sourceId,
            SourceMode = dto.SourceMode.ToDomain(),
            InheritCollections = dto.InheritCollections,
            Bundles = bundles,
            SourceCollectionIds = sourceCollectionIds,
            RequiredCollectionIds = required,
            ExcludedCollectionIds = excluded,
            LibraryInputs = dto.LibraryInputs.Select((i, index) =>
                new Romd.Domain.Libraries.LibraryInput(inputIds[index], i.Mode.ToDomain(), i.Role.ToDomain())).ToArray(),
            IncludeAllTitles = dto.IncludeAllTitles,
            IncludeAllTrackedGames = dto.IncludeAllTrackedGames,
            IncludeMatchingGames = dto.IncludeMatchingGames,
            MatchingPlatformIds = matching,
            MatchingGenres = dto.MatchingGenres,
            IncludeTitleIds = includeTitleIds,
            ExcludeTitleIds = excludeTitleIds
        };
    }

    private static void CollectName(string? name, IDictionary<string, string[]> failures)
    {
        if (string.IsNullOrWhiteSpace(name))
            failures["name"] = [LibraryErrors.NameRequired().Description];
    }

    // One envelope carries one code: a failed configuration names it, since it is the aggregate
    // validation (docs/decisions/api-contract-policy.md, "One Error Envelope").
    private static IResult InvalidConfiguration(IReadOnlyDictionary<string, string[]> failures) =>
        ProblemResults.ValidationProblem(InvalidConfigurationCode, failures);

    private static IResult NameRequired(IReadOnlyDictionary<string, string[]> failures) =>
        ProblemResults.ValidationProblem(LibraryErrors.NameRequired().Code, failures);

    private static ContentRatingPolicy MapPolicyFromDto(ContractContentRatingPolicy dto) =>
        new()
        {
            BasisSelection = dto.BasisSelection.ToDomain(),
            BoardPreference = dto.BoardPreference.Count > 0
                ? dto.BoardPreference.Select(board =>
                    LibraryConfigurationContractMapping.ToDomain(board)).ToList()
                : RatingBoardCatalog.DefaultBoardPreference,
            MaxMinimumAge = dto.MaxMinimumAge,
            AllowRefusedClassification = dto.AllowRefusedClassification,
            UnknownRatingPolicy = dto.UnknownRatingPolicy.ToDomain()
        };

    private static IResult ToLibraryProblem(IReadOnlyList<Error> errors) => errors.ToProblem();

    private const string InvalidIdCode = "Libraries.InvalidId";

    private const string InvalidConfigurationCode = "Libraries.InvalidConfiguration";
}
