using System.Net;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Infrastructure.Enrichment;

namespace Romd.Infrastructure.Providers.Igdb;

/// <summary>Applies admission to each IGDB API wire attempt, inside the HTTP resilience pipeline.</summary>
internal sealed class IgdbApiAdmissionHandler(IProviderRateLimiter rateLimiter, IgdbApiCooldown cooldown) : DelegatingHandler
{
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        // The same named client also carries Twitch authentication, with its own retry behavior.
        if (request.RequestUri is not { IsAbsoluteUri: true, Scheme: "https", Host: "api.igdb.com", IsDefaultPort: true } uri ||
            !uri.AbsolutePath.StartsWith("/v4/", StringComparison.Ordinal))
            return await base.SendAsync(request, cancellationToken);

        cooldown.ThrowIfWaiting(cancellationToken);
        try
        {
            await rateLimiter.AcquireAsync(IgdbApiCooldown.ProviderId, cancellationToken);
        }
        catch (ProviderRateLimitQueueFullException)
        {
            cooldown.ThrowIfWaiting(cancellationToken);
            throw new IgdbApiThrottledException(cooldown.GetAdmissionRetry());
        }
        // An already-admitted request can receive a 429 while another request waits for a permit.
        cooldown.ThrowIfWaiting(cancellationToken);
        var response = await base.SendAsync(request, cancellationToken);
        if (response.StatusCode != HttpStatusCode.TooManyRequests)
            return response;

        using (response)
        {
            var throttle = cooldown.RecordRejection(response.Headers.RetryAfter);
            cancellationToken.ThrowIfCancellationRequested();
            throw new IgdbApiThrottledException(throttle);
        }
    }
}
