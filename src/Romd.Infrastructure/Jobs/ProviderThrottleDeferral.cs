using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.MetadataProviders;

namespace Romd.Infrastructure.Jobs;

internal static class ProviderThrottleDeferral
{
    internal static string Reason(ProviderThrottle throttle) =>
        $"Provider '{throttle.ProviderId}' is rate limited.";

    internal static void DeferForThrottle(this JobContext context, ProviderThrottle throttle)
    {
        if (throttle.RequestRejected)
            context.RequestDeferral(throttle.RetryAt, Reason(throttle));
        else
            context.RequestCapacityDeferral(throttle.RetryAt, Reason(throttle));
    }
}
