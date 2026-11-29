namespace Romd.Admin.Application.Titles.Enrichment;

public enum BulkEnrichmentStaleSnapshotResolution
{
    /// <summary>A newer enrichment outcome already committed; the bulk result is dropped and the item skipped.</summary>
    Superseded,

    /// <summary>A single-title job may still produce the outcome; the item stays retryable.</summary>
    Unresolved,

    /// <summary>Another writer changed the title; the item fails as a persistence conflict.</summary>
    Conflict
}

/// <summary>
///     Decides what a bulk enrichment item whose title snapshot went stale before its commit means. Skipping only on a
///     committed outcome keeps the item when a single-title job fails or drops its connection before committing.
/// </summary>
public static class BulkEnrichmentStaleSnapshotPolicy
{
    public static BulkEnrichmentStaleSnapshotResolution Resolve(DateTimeOffset? snapshotOutcomeAt,
        DateTimeOffset? currentOutcomeAt, bool singleTitleJobActive) =>
        currentOutcomeAt is { } current && (snapshotOutcomeAt is not { } snapshot || current > snapshot)
            ? BulkEnrichmentStaleSnapshotResolution.Superseded
            : singleTitleJobActive
                ? BulkEnrichmentStaleSnapshotResolution.Unresolved
                : BulkEnrichmentStaleSnapshotResolution.Conflict;
}
