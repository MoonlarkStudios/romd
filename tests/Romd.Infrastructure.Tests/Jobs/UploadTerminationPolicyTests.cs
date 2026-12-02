using NSubstitute;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Jobs.Lifecycle;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed class UploadTerminationPolicyTests
{
    [Theory]
    [InlineData(true, true)]
    [InlineData(true, false)]
    [InlineData(false, false)]
    public async Task ReconcileAsync_Classifying_PathImportRecoversOnlyDurableUnchangedOutcomes(bool copyPath, bool hasJournal)
    {
        var now = DateTimeOffset.UnixEpoch;
        var job = UploadJob.Create("source/", now);
        if (copyPath)
            job.SetImportSource("/source/mixed", move: false);
        job.Start("delivery", now);
        if (copyPath)
            job.BeginExtraction([]);
        job.BeginClassification();
        job.SetDiscoveredFiles(dats: 1, roms: 3);
        var ledger = Substitute.For<IJobItemRepository>();
        IReadOnlyList<JobItem> outcomes = hasJournal
            ? [JobItem.ForRom(job.Id, "archive/track.bin", 4, RomIngestOutcome.Deduplicated,
                3, null, null, null, now, reason: JobItemReason.UnchangedSource).WithUploadIdentity()]
            : [];
        ledger.GetOutcomesAsync(job.Id, default).Returns(outcomes);

        var decision = await new UploadTerminationPolicy(ledger).ReconcileAsync(job, JobTerminationCause.PermanentFailure);

        decision.ShouldBe(JobTermination.Transition);
        job.RomsDiscovered.ShouldBe(3);
        job.RomsProcessed.ShouldBe(hasJournal ? 1 : 0);
        job.RomsDeduplicated.ShouldBe(hasJournal ? 1 : 0);
        await ledger.Received(copyPath ? 1 : 0).GetOutcomesAsync(job.Id, default);
    }
}
