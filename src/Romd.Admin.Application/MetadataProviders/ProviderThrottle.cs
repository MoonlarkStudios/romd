namespace Romd.Admin.Application.MetadataProviders;

/// <summary>A provider wait observed either in a response or before sending a request.</summary>
public sealed record ProviderThrottle(string ProviderId, DateTimeOffset RetryAt, bool RequestRejected)
{
    public static DateTimeOffset BoundRetryAt(DateTimeOffset? retryAt, DateTimeOffset now)
    {
        var due = retryAt ?? now.AddMinutes(1);
        return due < now.AddSeconds(1) ? now.AddSeconds(1) :
            due > now.AddHours(1) ? now.AddHours(1) : due;
    }

    /// <summary>Wait for both required operations while retaining any actual provider rejection.</summary>
    public ProviderThrottle Merge(ProviderThrottle other)
    {
        var latest = RetryAt >= other.RetryAt ? this : other;
        return latest with { RequestRejected = RequestRejected || other.RequestRejected };
    }
}
