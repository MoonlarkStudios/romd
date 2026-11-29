using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using NSubstitute;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Source.Dat;
using Romd.Admin.Application.Source.Dat.Commands.IngestDat;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Dat;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed partial class UploadCapacityRecoveryTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DatPhase_RoutedDats_RebuildsEachPlatformOnceBeforeRomIngestion(bool resumedAfterFirstDat)
    {
        var job = await SeedAsync();
        var platformByDat = new Dictionary<string, int> { ["a.dat"] = 9, ["b.dat"] = 8, ["c.dat"] = 7 };
        foreach (string datName in platformByDat.Keys)
            await File.WriteAllBytesAsync(Path.Combine(Workspace(job), datName), [3]);
        if (resumedAfterFirstDat)
        {
            // A prior delivery committed a.dat and stopped before the DAT phase finished.
            job.Start("interrupted", startedAt: _clock.GetUtcNow());
            job.BeginClassification();
            job.SetDiscoveredFiles(3, 2);
            job.BeginDatIngestion();
            await using var db = _database.CreateContext();
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
            await JournalRoutedDatAsync(job, "a.dat", platformByDat["a.dat"]);
        }
        var deferred = new List<bool>();
        _datHandler.HandleAsync(Arg.Any<IngestDatCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var command = call.Arg<IngestDatCommand>();
            deferred.Add(command.DeferCatalogRebuild);
            int platformId = platformByDat[command.OriginalFilename];
            await JournalRoutedDatAsync(job, command.UploadItem!.RelativePath, platformId);
            return (ErrorOr<DatIngestResult>)new DatIngestResult
            {
                DatFile = DatFile.CreateNew("Fixture", "Fixture", DatType.NoIntro, command.OriginalFilename, 1,
                    _clock.GetUtcNow(), platformId),
                Warnings = []
            };
        });
        var projection = Substitute.For<ICatalogProjectionService>();
        var romAttemptsAtRebuild = new List<int>();
        projection.RebuildPlatformAsync(Arg.Any<int>(), Arg.Any<CancellationToken>())
            .Returns(_ =>
            {
                romAttemptsAtRebuild.Add(_attempts.Count);
                return true;
            });

        await using (var host = Host(configure: services => services.AddSingleton(projection)))
            await Runner(host).RunAsync(job.Id, "dats", default);

        deferred.ShouldBe(resumedAfterFirstDat ? [true, true] : [true, true, true]);
        foreach (int platformId in platformByDat.Values)
            await projection.Received(1).RebuildPlatformAsync(platformId, Arg.Any<CancellationToken>());
        romAttemptsAtRebuild.ShouldBe([0, 0, 0]);
        await using var assertDb = _database.CreateContext();
        (await assertDb.Set<UploadJobEntity>().SingleAsync()).DatsSucceeded.ShouldBe(3);
    }

    private async Task JournalRoutedDatAsync(UploadJob job, string relativePath, int platformId)
    {
        await using var db = _database.CreateContext();
        db.JobItems.Add(JobItemEntity.FromDomain(JobItem.ForDat(job.Id, relativePath, 1, success: true, routed: true,
            platformId, datFileId: null, gameCount: 0, error: null, createdAt: _clock.GetUtcNow()).WithUploadIdentity()));
        await db.SaveChangesAsync();
    }
}
