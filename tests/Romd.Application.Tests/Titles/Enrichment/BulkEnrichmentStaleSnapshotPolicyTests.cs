using Romd.Admin.Application.Titles.Enrichment;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.Titles.Enrichment;

public class BulkEnrichmentStaleSnapshotPolicyTests
{
    private static readonly DateTimeOffset Earlier = new(2026, 11, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Later = Earlier.AddMinutes(1);

    public static TheoryData<DateTimeOffset?, DateTimeOffset?, bool, BulkEnrichmentStaleSnapshotResolution> Cases => new()
    {
        // A committed outcome newer than the snapshot supersedes the bulk result, active job or not.
        { null, Later, false, BulkEnrichmentStaleSnapshotResolution.Superseded },
        { Earlier, Later, true, BulkEnrichmentStaleSnapshotResolution.Superseded },
        // A requeue rotates the revision without an outcome; the single-title job may still fail.
        { Earlier, Earlier, true, BulkEnrichmentStaleSnapshotResolution.Unresolved },
        { null, null, true, BulkEnrichmentStaleSnapshotResolution.Unresolved },
        // Another writer changed the title and nothing will settle the item.
        { Earlier, Earlier, false, BulkEnrichmentStaleSnapshotResolution.Conflict },
        { null, null, false, BulkEnrichmentStaleSnapshotResolution.Conflict },
        { Later, Earlier, false, BulkEnrichmentStaleSnapshotResolution.Conflict },
        { Earlier, null, true, BulkEnrichmentStaleSnapshotResolution.Unresolved }
    };

    [Theory]
    [MemberData(nameof(Cases))]
    public void Resolve_StaleSnapshot_SkipsOnlyAfterNewerCommittedOutcome(DateTimeOffset? snapshotOutcomeAt,
        DateTimeOffset? currentOutcomeAt, bool singleTitleJobActive, BulkEnrichmentStaleSnapshotResolution expected) =>
        BulkEnrichmentStaleSnapshotPolicy.Resolve(snapshotOutcomeAt, currentOutcomeAt, singleTitleJobActive)
            .ShouldBe(expected);
}
