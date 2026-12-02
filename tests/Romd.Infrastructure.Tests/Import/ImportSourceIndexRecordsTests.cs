using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Import;

public sealed class ImportSourceIndexRecordsTests
{
    private static readonly string AllowedRoot = Path.GetFullPath(Path.Combine(Path.GetTempPath(), "romd-import-allow"));
    private static readonly SourceFileIdentity SourceIdentity = new(16, DateTime.UnixEpoch, 17, 18, 19);

    [Fact]
    public void Create_CopyMode_SettledSourcesUseOnlyTheirOwnCompleteProof()
    {
        var job = CreateJob(move: false);
        var manifest = new ImportManifest(3, AllowedRoot, "incoming", false,
        [
            Loose("loose.rom"),
            Loose("recovered.rom"),
            Loose("descriptor.cue"),
            Loose("missing-device.rom") with { Identity = SourceIdentity with { Device = null } },
            Loose("old-v3.rom") with { StableSourceIdentity = false },
            Archive("complete.zip", "complete.extracted-2", "folder/a.rom", "nested/b.rom"),
            Archive("pending.zip", "pending", "a.rom", "missing.rom"),
            Archive("failed.zip", "failed", "a.rom", "rejected.rom"),
            Archive("recovered.zip", "recovered", "a.rom")
        ]);
        JobItem[] outcomes =
        [
            Rom(job, "loose.rom", 1),
            Rom(job, "recovered.rom", 2),
            Rom(job, "descriptor.cue", null),
            Rom(job, "missing-device.rom", 1),
            Rom(job, "old-v3.rom", 1),
            Rom(job, "complete.extracted-2/folder/a.rom", 3),
            Rom(job, "complete.extracted-2/nested/b.rom", 3, RomIngestOutcome.Deduplicated),
            Rom(job, "pending/a.rom", 4),
            Rom(job, "failed/a.rom", 4),
            Rom(job, "failed/rejected.rom", 5, RomIngestOutcome.Rejected),
            Rom(job, "recovered/a.rom", 6)
        ];
        var freshRoots = new Dictionary<string, string>
        {
            ["complete.zip"] = "complete.extracted-2",
            ["pending.zip"] = "pending",
            ["failed.zip"] = "failed"
        };

        var records = ImportSourceIndexRecords.Create(job, manifest, outcomes, new HashSet<string>
        {
            "loose.rom", "descriptor.cue", "missing-device.rom", "old-v3.rom"
        }, freshRoots, default);

        records.Select(record => record.RelativePath).ShouldBe(["incoming/loose.rom", "incoming/complete.zip"]);
        records[0].AbsolutePath.ShouldBe(Path.Combine(AllowedRoot, "incoming", "loose.rom"));
        records[0].Members.ShouldBe([ImportSourceMember.LooseFile(1)]);
        records[1].Members.ShouldBe([new("folder/a.rom", 3), new("nested/b.rom", 3)]);
        records.ShouldAllBe(record => record.TrackingApplied);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public void Create_MoveOrServerFolder_RecordsNothing(bool move, bool serverFolder)
    {
        var job = CreateJob(move);
        var manifest = new ImportManifest(3, AllowedRoot, "incoming", move, [Loose("a.rom")]) { ServerFolder = serverFolder };

        ImportSourceIndexRecords.Create(job, manifest, [Rom(job, "a.rom", 1)],
            new HashSet<string> { "a.rom" }, null, default).ShouldBeEmpty();
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public void Create_ArchiveOnlyOrTrackedOnly_RecordsWithoutApplyingTracking(bool archiveOnly, bool trackedOnly)
    {
        var job = CreateJob(move: false);
        job.SetArchiveOnly(archiveOnly);
        job.SetTrackedOnly(trackedOnly);
        var manifest = new ImportManifest(3, AllowedRoot, "incoming", false, [Loose("a.rom")]);

        ImportSourceIndexRecords.Create(job, manifest, [Rom(job, "a.rom", 1)],
                new HashSet<string> { "a.rom" }, null, default)
            .ShouldHaveSingleItem().TrackingApplied.ShouldBeFalse();
    }

    private static UploadJob CreateJob(bool move)
    {
        var job = UploadJob.Create("incoming/", createdAt: DateTimeOffset.UnixEpoch);
        job.SetImportSource(Path.Combine(AllowedRoot, "incoming"), move);
        return job;
    }

    private static ImportManifestEntry Loose(string path) => new("incoming/" + path, path, 16, DateTime.UnixEpoch)
    {
        Kind = ImportManifestEntryKind.Source,
        Identity = SourceIdentity,
        StableSourceIdentity = true
    };

    private static ImportManifestEntry Archive(string path, string root, params string[] members) =>
        new("incoming/" + path, path, 16, DateTime.UnixEpoch)
        {
            ArchiveRoot = root,
            ArchiveMembers = members.Select(member => root + "/" + member).ToArray(),
            Identity = SourceIdentity,
            StableSourceIdentity = true
        };

    private static JobItem Rom(UploadJob job, string path, int? romId, RomIngestOutcome outcome = RomIngestOutcome.Ingested) =>
        JobItem.ForRom(job.Id, path, 16, outcome, romId, null, null, null, DateTimeOffset.UnixEpoch);
}
