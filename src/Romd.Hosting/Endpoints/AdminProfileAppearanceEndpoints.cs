using Romd.Admin.Application.Profiles;
using Romd.Admin.Application.Profiles.Commands.CreateProfileOption;
using Romd.Admin.Application.Profiles.Commands.ReplaceProfileDefaults;
using Romd.Admin.Application.Profiles.Commands.UpdateProfileOption;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Profiles;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Management.Profiles;
using Romd.Host.Authorization;

namespace Romd.Host.Endpoints;

public static class AdminProfileAppearanceEndpoints
{
    public static void MapAdminProfileAppearanceEndpoints(this IEndpointRouteBuilder api)
    {
        var group = api.MapGroup("server/profile-appearance").WithTags("Profile Appearance")
            .RequireAuthorization(AuthorizationPolicies.RequireAdmin);

        group.MapGet("", (IAdminProfileAppearanceStore store, CancellationToken ct) => store.GetCatalogAsync(ct))
            .WithName("GetAdminProfileAppearance").Produces<AdminProfileAppearance>();

        group.MapGet("options/{id}", async (Sqid id, IAdminProfileAppearanceStore store,
            HttpContext context, CancellationToken ct) =>
        {
            var option = await store.GetOptionAsync(id, ct);
            return option is null
                ? new List<ErrorOr.Error> { ProfileAppearanceErrors.UnknownOption() }.ToProblem()
                : Preconditions.ConditionalRead(context, option, option.Revision.ToString());
        }).WithName("GetProfileAppearanceOption").Produces<AdminProfileOption>().ConditionalRead().ProducesProblems(400, 404);

        group.MapPost("options", async (CreateProfileOptionRequest request, HttpContext context,
            ICommandHandler<CreateProfileOptionCommand, AdminProfileOption> handler, CancellationToken ct) =>
        {
            var result = await handler.HandleAsync(new(request), ct);
            return result.Match(option => Results.Created($"/api/server/profile-appearance/options/{option.Option.Id}",
                option).WithETag(context, option.Revision.ToString()), errors => errors.ToProblem());
        }).WithName("CreateProfileAppearanceOption").ProducesCreated<AdminProfileOption>()
            .ProducesProblems(400, 409).ConditionalCreate();

        group.MapPatch("options/{id}", async (Sqid id, UpdateProfileOptionRequest request, HttpContext context,
            ICommandHandler<UpdateProfileOptionCommand, AdminProfileOption> handler, CancellationToken ct) =>
        {
            var precondition = Preconditions.IfMatch(context, "ProfileAppearance");
            if (precondition.IsError)
                return precondition.Errors.ToProblem();

            var result = await handler.HandleAsync(new(id, request.State, precondition.Value), ct);
            return result.Match(option => Results.Ok(option).WithETag(context, option.Revision.ToString()),
                errors => errors.ToProblem());
        }).WithName("UpdateProfileAppearanceOption").Produces<AdminProfileOption>()
            .ProducesProblems(404, 409).ConditionalWrite();

        group.MapGet("defaults", async (IAdminProfileAppearanceStore store, HttpContext context, CancellationToken ct) =>
        {
            var settings = await store.GetDefaultsAsync(ct);
            return Preconditions.ConditionalRead(context, settings, settings.Revision.ToString());
        }).WithName("GetProfileAppearanceDefaults").Produces<ProfileAppearanceDefaults>().ConditionalRead();

        group.MapPut("defaults", async (ProfileAppearanceSelection request, HttpContext context,
            ICommandHandler<ReplaceProfileDefaultsCommand, ProfileAppearanceDefaults> handler, CancellationToken ct) =>
        {
            var precondition = Preconditions.IfMatch(context, "ProfileAppearance");
            if (precondition.IsError)
                return precondition.Errors.ToProblem();

            var result = await handler.HandleAsync(new(request, precondition.Value), ct);
            return result.Match(settings => Results.Ok(settings).WithETag(context, settings.Revision.ToString()),
                errors => errors.ToProblem());
        }).WithName("ReplaceProfileAppearanceDefaults").Produces<ProfileAppearanceDefaults>().ConditionalWrite();
    }
}
