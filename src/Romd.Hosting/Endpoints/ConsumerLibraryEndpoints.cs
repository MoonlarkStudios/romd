using Romd.Application.Common.Ids;
using Romd.Consumer.Application.Libraries;

namespace Romd.Host.Endpoints;

internal sealed class ConsumerLibraryHeader
{
    public const string Name = "Romd-Library-Id";
}

internal static class ConsumerLibraryEndpoints
{
    public static RouteGroupBuilder WithConsumerLibrary(this RouteGroupBuilder group)
    {
        group.WithMetadata(new ConsumerLibraryHeader());
        group.AddEndpointFilter(async (invocation, next) =>
        {
            var context = invocation.HttpContext;
            context.Response.Headers.CacheControl = "private, no-store";
            context.Response.Headers.Append("Vary", ConsumerLibraryHeader.Name);
            if (context.Request.Headers.TryGetValue(ConsumerLibraryHeader.Name, out var values))
            {
                if (values.Count != 1 || !Sqid.TryParse(values[0], null, out var id) || id.Value <= 0 || id.ToString() != values[0])
                    return ProblemResults.ValidationProblem(ProblemCodes.RequestInvalidParameter,
                        new Dictionary<string, string[]> { [ConsumerLibraryHeader.Name] = ["Choose one valid library."] });

                context.RequestServices.GetRequiredService<ConsumerLibrarySelection>().Select(id.Value);
            }

            return await next(invocation);
        });
        return group;
    }
}
