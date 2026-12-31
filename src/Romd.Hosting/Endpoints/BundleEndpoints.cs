using System.ComponentModel.DataAnnotations;
using ErrorOr;
using Romd.Admin.Application.Bundles.Commands.DeleteBundle;
using Romd.Admin.Application.Bundles.Commands.SaveBundle;
using Romd.Admin.Application.Bundles.Queries.GetBundle;
using Romd.Admin.Application.Bundles.Queries.ListBundles;
using Romd.Admin.Application.Bundles.Queries.PreviewBundle;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Bundles;
using Romd.Host.Authorization;

namespace Romd.Host.Endpoints;

public static class BundleEndpoints
{
    public static void MapBundleEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/bundles").RequireAuthorization(AuthorizationPolicies.RequireAdmin)
            .WithTags("Bundles");
        group.MapGet("", List).WithName("ListBundles").Produces<Page<BundleSummary>>().ProducesProblems(400);
        group.MapGet("{bundleId}", Get).WithName("GetBundle").Produces<BundleDetail>()
            .ProducesProblems(404).ETagOnlyRead();
        group.MapPost("/preview", Preview).WithName("PreviewBundle").Produces<BundlePreview>()
            .ProducesProblems(400, 404, 409);
        group.MapPost("", Create).WithName("CreateBundle").ProducesCreated<BundleDetail>()
            .ProducesProblems(400, 409).ConditionalCreate();
        group.MapPut("{bundleId}", Replace).WithName("ReplaceBundle").Produces<BundleDetail>()
            .ProducesProblems(404, 409).ConditionalWrite();
        group.MapDelete("{bundleId}", Delete).WithName("DeleteBundle").Produces(204)
            .ProducesProblems(404, 409).ConditionalWriteWithoutETag();
    }

    private static async Task<IResult> List(string? query, string? cursor,
        IQueryHandler<ListBundlesQuery, Page<BundleSummary>> handler, CancellationToken ct, [Range(1, 100)] int limit = 50) =>
        (await handler.HandleAsync(new(query, cursor, limit), ct)).Match(Results.Ok, errors => errors.ToProblem());

    private static async Task<IResult> Get(Sqid bundleId, HttpContext context,
        IQueryHandler<GetBundleQuery, BundleDetail> handler, CancellationToken ct) =>
        (await handler.HandleAsync(new(bundleId.Value), ct))
            .Match(detail => Results.Ok(detail).WithETag(context, detail.Revision), errors => errors.ToProblem());

    private static async Task<IResult> Preview(PreviewBundleRequest request,
        IQueryHandler<PreviewBundleQuery, BundlePreview> handler, CancellationToken ct) =>
        (await handler.HandleAsync(new(request), ct)).Match(Results.Ok, errors => errors.ToProblem());

    private static async Task<IResult> Create(SaveBundleRequest request, HttpContext context,
        ICommandHandler<SaveBundleCommand, BundleDetail> handler, CancellationToken ct) =>
        (await handler.HandleAsync(new(request), ct))
            .Match(detail => Results.Created($"/api/bundles/{detail.Id}", detail).WithETag(context, detail.Revision),
                errors => errors.ToProblem());

    private static async Task<IResult> Replace(Sqid bundleId, SaveBundleRequest request, HttpContext context,
        ICommandHandler<SaveBundleCommand, BundleDetail> handler, CancellationToken ct)
    {
        var condition = Preconditions.IfMatch(context, "Bundles");
        if (condition.IsError)
            return condition.Errors.ToProblem();
        return (await handler.HandleAsync(new(request, bundleId.Value, condition.Value), ct))
            .Match(detail => Results.Ok(detail).WithETag(context, detail.Revision), errors => errors.ToProblem());
    }

    private static async Task<IResult> Delete(Sqid bundleId, HttpContext context,
        ICommandHandler<DeleteBundleCommand, Deleted> handler, CancellationToken ct)
    {
        var condition = Preconditions.IfMatch(context, "Bundles");
        if (condition.IsError)
            return condition.Errors.ToProblem();
        return (await handler.HandleAsync(new(bundleId.Value, condition.Value), ct))
            .Match(_ => Results.NoContent(), errors => errors.ToProblem());
    }
}
