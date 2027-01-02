using System.ComponentModel.DataAnnotations;
using Microsoft.AspNetCore.Mvc;
using Romd.Admin.Application.Libraries.Commands.EditLiveSelection;
using Romd.Admin.Application.Libraries.Queries.InspectLiveSelection;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Libraries;
using Romd.Host.Authorization;

namespace Romd.Host.Endpoints;

public static class LiveCurationEndpoints
{
    public static IEndpointRouteBuilder MapLiveCurationEndpoints(this IEndpointRouteBuilder api)
    {
        var group = api.MapGroup("/me").WithTags("Libraries").RequireAuthorization(AuthorizationPolicies.RequireAdmin);
        group.MapGet("/library-selection", Inspect)
            .WithName("InspectLiveSelection").Produces<LiveSelectionPage>().ProducesProblems(400, 404, 409).ETagOnlyRead();
        group.MapPatch("/library-selection", async (EditLiveSelectionRequest input, HttpContext context,
            ICommandHandler<EditLiveSelectionCommand, LiveSelectionReceipt> handler, CancellationToken ct) =>
        {
            var condition = Preconditions.IfMatch(context, "Libraries");
            if (condition.IsError)
                return condition.Errors.ToProblem();
            return (await handler.HandleAsync(new(input, condition.Value), ct)).Match(
                result => Results.Ok(result).WithETag(context, result.Revision), errors => errors.ToProblem());
        }).WithName("EditLiveSelection").Produces<LiveSelectionReceipt>().ProducesProblems(400, 404, 409).ConditionalWrite();
        return api;
    }

    private static async Task<IResult> Inspect(HttpContext context, Sqid libraryId,
        IQueryHandler<InspectLiveSelectionQuery, LiveSelectionPage> handler, CancellationToken ct,
        Sqid? collectionId = null, [StringLength(200)] string? query = null, SystemKeyParameter? systemKey = null,
        [StringLength(200, MinimumLength = 1)] string? genre = null, LibraryCoverage coverage = LibraryCoverage.All,
        LibraryCompleteness completeness = LibraryCompleteness.All, LiveSelectionSection section = LiveSelectionSection.Selected,
        [FromQuery] string[]? titleIds = null, string? cursor = null, [Range(1, 48)] int limit = 48)
    {
        if (RequestBodyIds.DecodeAll(titleIds ?? [], "titleIds", "Libraries.InvalidId", out IReadOnlyList<int> ids) is { } problem)
            return problem;
        var result = await handler.HandleAsync(new(new(new(libraryId.Value, collectionId?.Value, query,
            systemKey?.SystemId, genre, coverage, completeness), section, ids.ToArray(), cursor, limit)), ct);
        return result.Match(page => Results.Ok(page).WithETag(context, page.Revision), errors => errors.ToProblem());
    }
}
