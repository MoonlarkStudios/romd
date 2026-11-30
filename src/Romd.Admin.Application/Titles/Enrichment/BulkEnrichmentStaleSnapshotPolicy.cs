namespace Romd.Admin.Application.Titles.Enrichment;

public enum BulkEnrichmentStaleSnapshotResolution
{
    /// <summary>A newer enrichment result already committed; the bulk result is dropped and the item skipped.</summary>
    Superseded,

    /// <summary>
    ///     A single-title job may still produce the outcome, or its newer attempt failed; the item stays retryable.
    /// </summary>
    Unresolved,

    /// <summary>Another writer changed the title; the item fails as a persistence conflict.</summary>
    Conflict
}

/// <summary>
///     Decides what a bulk enrichment item whose title snapshot went stale before its commit means. Skipping only on a
///     committed result keeps the item when a single-title job fails, drops its connection before committing, or
///     commits a failed attempt.
/// </summary>
public static class BulkEnrichmentStaleSnapshotPolicy
{
    public static BulkEnrichmentStaleSnapshotResolution Resolve(DateTimeOffset? snapshotOutcomeAt,
        DateTimeOffset? currentOutcomeAt, bool currentOutcomeFailed, bool singleTitleJobActive) =>
        ResolveNewerOutcome(snapshotOutcomeAt, currentOutcomeAt, currentOutcomeFailed)
        ?? (singleTitleJobActive
            ? BulkEnrichmentStaleSnapshotResolution.Unresolved
            : BulkEnrichmentStaleSnapshotResolution.Conflict);

    /// <summary>Classifies a committed outcome newer than the one used to compute the bulk result.</summary>
    public static BulkEnrichmentStaleSnapshotResolution? ResolveNewerOutcome(DateTimeOffset? snapshotOutcomeAt,
        DateTimeOffset? currentOutcomeAt, bool currentOutcomeFailed) =>
        currentOutcomeAt is { } current && (snapshotOutcomeAt is not { } snapshot || current > snapshot)
            ? currentOutcomeFailed
                ? BulkEnrichmentStaleSnapshotResolution.Unresolved
                : BulkEnrichmentStaleSnapshotResolution.Superseded
            : null;
}
