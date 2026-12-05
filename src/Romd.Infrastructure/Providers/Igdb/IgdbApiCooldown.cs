using System.Net.Http.Headers;
using Romd.Admin.Application.MetadataProviders;

namespace Romd.Infrastructure.Providers.Igdb;

/// <summary>Tracks the latest provider deadline across scopes and named client handler rotations.</summary>
public sealed class IgdbApiCooldown(TimeProvider clock)
{
    internal const string ProviderId = "igdb";
    private long _retryAtUtcTicks;

    internal void ThrowIfWaiting(CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var retryAt = new DateTimeOffset(Interlocked.Read(ref _retryAtUtcTicks), TimeSpan.Zero);
        if (retryAt > clock.GetUtcNow())
            throw new IgdbApiThrottledException(new(ProviderId, retryAt, RequestRejected: false));
    }

    internal ProviderThrottle GetAdmissionRetry() =>
        new(ProviderId, clock.GetUtcNow().AddSeconds(1), RequestRejected: false);

    internal ProviderThrottle RecordRejection(RetryConditionHeaderValue? retryAfter)
    {
        var now = clock.GetUtcNow();
        var reported = retryAfter?.Date;
        if (retryAfter?.Delta is { } delay)
            reported = now.Add(delay > TimeSpan.FromHours(1) ? TimeSpan.FromHours(1) : delay);
        var due = ProviderThrottle.BoundRetryAt(reported, now).UtcTicks;
        long prior;
        do
        {
            prior = Interlocked.Read(ref _retryAtUtcTicks);
        }
        while (due > prior && Interlocked.CompareExchange(ref _retryAtUtcTicks, due, prior) != prior);

        return new(ProviderId, new DateTimeOffset(Math.Max(due, prior), TimeSpan.Zero), RequestRejected: true);
    }
}

internal sealed class IgdbApiThrottledException(ProviderThrottle throttle) : Exception("IGDB API rate limited.")
{
    public ProviderThrottle Throttle { get; } = throttle;
}
