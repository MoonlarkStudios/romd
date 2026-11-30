using Romd.Application.Common.Configuration;
using Romd.Contracts.Consumer.Server;

namespace Romd.Host.Endpoints;

public static class ConsumerServerEndpoints
{
    public static IEndpointRouteBuilder MapConsumerServerEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("server/identity", GetIdentity)
            .WithTags("Consumer Server")
            .WithName("GetConsumerServerIdentity")
            .AllowAnonymous()
            .Produces<ConsumerServerIdentity>();

        return app;
    }

    [StableApi]
    private static IResult GetIdentity(IServerInstanceIdentity identity) =>
        Results.Ok(new ConsumerServerIdentity
        {
            InstanceId = identity.InstanceId.ToString("D")
        });
}
