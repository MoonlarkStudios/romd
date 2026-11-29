using Romd.Application.Common.Cqrs;
using Romd.Consumer.Application.Profiles;
using Romd.Consumer.Application.Profiles.Commands.ReplaceConsumerProfile;
using Romd.Consumer.Application.Profiles.Queries.GetConsumerProfile;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Consumer.Account;
using Romd.Host.Authorization;

namespace Romd.Host.Endpoints;

public static class ConsumerProfileEndpoints
{
    public static void MapConsumerProfileEndpoints(this IEndpointRouteBuilder api)
    {
        var group = api.MapGroup("").WithTags("Consumer Profiles")
            .RequireAuthorization(AuthorizationPolicies.RequireUser);

        group.MapGet("profile-appearance", (IConsumerProfileStore store, CancellationToken ct) =>
            store.GetCatalogAsync(ct))
            .WithName("GetConsumerProfileAppearance").Produces<ProfileAppearanceCatalog>();

        group.MapGet("me/profile", async (IQueryHandler<GetConsumerProfileQuery, ConsumerProfile> handler,
            HttpContext context, CancellationToken ct) =>
        {
            var result = await handler.HandleAsync(new GetConsumerProfileQuery(), ct);
            return result.Match(profile => Preconditions.ConditionalRead(context, profile, profile.Revision.ToString()),
                errors => errors.ToProblem());
        }).WithName("GetConsumerProfile").Produces<ConsumerProfile>().ConditionalRead();

        group.MapPut("me/profile", async (ProfileAppearanceSelection request, HttpContext context,
            ICommandHandler<ReplaceConsumerProfileCommand, ConsumerProfile> handler, CancellationToken ct) =>
        {
            var precondition = Preconditions.IfMatch(context, "ProfileAppearance");
            if (precondition.IsError)
                return precondition.Errors.ToProblem();

            var result = await handler.HandleAsync(new(request, precondition.Value), ct);
            return result.Match(profile => Results.Ok(profile).WithETag(context, profile.Revision.ToString()),
                errors => errors.ToProblem());
        }).WithName("ReplaceConsumerProfile").Produces<ConsumerProfile>().ConditionalWrite();
    }
}
