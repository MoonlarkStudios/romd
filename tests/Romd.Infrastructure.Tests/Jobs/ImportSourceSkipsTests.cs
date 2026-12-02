using Microsoft.Extensions.DependencyInjection;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs.Executors;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed class ImportSourceSkipsTests : IDisposable
{
    private readonly string _directory = Directory.CreateTempSubdirectory("romd-skipped-recovery-").FullName;

    public void Dispose() => Directory.Delete(_directory, recursive: true);

    [Theory]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task TryRecoverAsync_CopyingWithAStagedCachePlan_ReusesItOnlyAfterOutcomesCommit(bool committed, bool hasArchiveProof)
    {
        string source = Path.Combine(_directory, "originals");
        string workspace = Path.Combine(_directory, "workspace");
        var job = UploadJob.Create("source/", DateTimeOffset.UnixEpoch);
        job.SetImportSource(source, move: false);
        var previous = hasArchiveProof ? Guid.NewGuid() : (Guid?)null;
        var issue = new JobError("missing.rom", "A source could not be read.", DateTimeOffset.UnixEpoch);
        var manifest = new ImportManifest(ImportManifest.CurrentVersion, _directory, "originals", false,
        [
            new("originals/game.zip", "game.zip", 200, DateTime.UnixEpoch)
            {
                Kind = ImportManifestEntryKind.Unchanged,
                ArchiveRoot = "game.extracted",
                UnchangedMembers = [new("game.rom", 12)],
                UnchangedArchiveJobId = previous
            }
        ])
        {
            StagingIssues = [issue]
        };
        await ImportManifest.WriteCheckpointAsync(ImportManifest.PathForWorkspace(workspace), manifest, default);
        var journal = Substitute.For<IJobItemRepository>();
        IReadOnlyList<JobItem> outcomes = committed
            ? [JobItem.ForRom(job.Id, Path.Combine("game.extracted", "game.rom"), 50, RomIngestOutcome.Deduplicated,
                12, null, null, null, DateTimeOffset.UnixEpoch, reason: JobItemReason.UnchangedSource).WithUploadIdentity()]
            : [];
        journal.GetOutcomesAsync(job.Id, default).Returns(outcomes);
        using var services = new ServiceCollection().AddSingleton(journal).BuildServiceProvider();
        var skips = new ImportSourceSkips(services.GetRequiredService<IServiceScopeFactory>(), TimeProvider.System);

        var recovered = await skips.TryRecoverAsync(job, workspace, default);

        if (committed)
        {
            recovered.ShouldNotBeNull().Issues.ShouldBe([issue]);
            var member = ImportSourceSkips.Members(recovered.Manifest).ShouldHaveSingleItem();
            member.RomId.ShouldBe(12);
            (member.ArchiveOutcome?.JobId).ShouldBe(previous);
        }
        else
            recovered.ShouldBeNull();
    }
}
