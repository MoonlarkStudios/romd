namespace Romd.Application.Common.Concurrency;

/// <summary>
///     A request's wait for the catalog topology fence outlasted its limit because a replacement ingest, rebuild,
///     publication or merge still holds it. The request's transaction is aborted, so nothing it staged commits.
///     Interactive use cases answer a retryable 503 that says to try again after <see cref="RetryDelay" />.
/// </summary>
public sealed class CatalogTopologyBusyException : Exception
{
    public CatalogTopologyBusyException(Exception innerException)
        : base("The catalog is being updated. Try again shortly.", innerException)
    {
    }

    /// <summary>How long a refused client waits before sending the request again; a fence holder can run for minutes.</summary>
    public static TimeSpan RetryDelay { get; } = TimeSpan.FromSeconds(30);
}
