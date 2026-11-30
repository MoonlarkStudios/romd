using Romd.Admin.Application.Titles.Enrichment;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.Titles.Enrichment;

public class BulkEnrichmentStaleSnapshotPolicyTests
{
    private static readonly DateTimeOffset Earlier = new(2026, 11, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Later = Earlier.AddMinutes(1);

    public static TheoryData<DateTimeOffset?, DateTimeOffset?, bool, bool, BulkEnrichmentStaleSnapshotResolution> Cases => new()
    {
        // A committed result newer than the snapshot supersedes the bulk result, active job or not.
        { null, Later, false, false, BulkEnrichmentStaleSnapshotResolution.Superseded },
        { Earlier, Later, false, true, BulkEnrichmentStaleSnapshotResolution.Superseded },
        // A newer failed attempt is not a result; the bulk item stays retryable, active job or not.
        { null, Later, true, false, BulkEnrichmentStaleSnapshotResolution.Unresolved },
        { Earlier, Later, true, false, BulkEnrichmentStaleSnapshotResolution.Unresolved },
        { Earlier, Later, true, true, BulkEnrichmentStaleSnapshotResolution.Unresolved },
        // A requeue rotates the revision without an outcome; the single-title job may still fail.
        { Earlier, Earlier, false, true, BulkEnrichmentStaleSnapshotResolution.Unresolved },
        { null, null, false, true, BulkEnrichmentStaleSnapshotResolution.Unresolved },
        // Another writer changed the title and nothing will settle the item.
        { Earlier, Earlier, false, false, BulkEnrichmentStaleSnapshotResolution.Conflict },
        { Earlier, Earlier, true, false, BulkEnrichmentStaleSnapshotResolution.Conflict },
        { null, null, false, false, BulkEnrichmentStaleSnapshotResolution.Conflict },
        { Later, Earlier, false, false, BulkEnrichmentStaleSnapshotResolution.Conflict },
        { Earlier, null, false, true, BulkEnrichmentStaleSnapshotResolution.Unresolved }
    };

    [Theory]
    [MemberData(nameof(Cases))]
    public void Resolve_StaleSnapshot_SkipsOnlyAfterNewerCommittedResult(DateTimeOffset? snapshotOutcomeAt,
        DateTimeOffset? currentOutcomeAt, bool currentOutcomeFailed, bool singleTitleJobActive,
        BulkEnrichmentStaleSnapshotResolution expected) =>
        BulkEnrichmentStaleSnapshotPolicy.Resolve(snapshotOutcomeAt, currentOutcomeAt, currentOutcomeFailed,
                singleTitleJobActive)
            .ShouldBe(expected);
}
