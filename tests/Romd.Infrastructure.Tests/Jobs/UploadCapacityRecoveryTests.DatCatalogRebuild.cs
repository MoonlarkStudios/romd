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
    public async Task DatPhase_RoutedDatsSharingAPlatform_RebuildsEachPlatformOnceBeforeRomIngestion(bool resumedAfterFirstDat)
    {
        const int sharedPlatformId = 9;
        const int otherPlatformId = 7;
        var job = await SeedAsync();
        var platformByDat = new Dictionary<string, int>
        {
            ["a.dat"] = sharedPlatformId,
            ["b.dat"] = sharedPlatformId,
            ["c.dat"] = otherPlatformId
        };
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
        var rebuilds = new List<(int PlatformId, int DatsHandled, int RomAttempts)>();
        projection.RebuildPlatformAsync(Arg.Any<int>(), Arg.Any<CancellationToken>())
            .Returns(call =>
            {
                rebuilds.Add((call.Arg<int>(), deferred.Count, _attempts.Count));
                return true;
            });

        await using (var host = Host(configure: services => services.AddSingleton(projection)))
            await Runner(host).RunAsync(job.Id, "dats", default);

        bool[] expectedDeferred = resumedAfterFirstDat ? [true, true] : [true, true, true];
        deferred.ShouldBe(expectedDeferred);
        // The shared platform is rebuilt once, every handled DAT precedes each rebuild, and no ROM has started.
        rebuilds.ShouldBe([
            (otherPlatformId, expectedDeferred.Length, 0),
            (sharedPlatformId, expectedDeferred.Length, 0)
        ]);
        _attempts.Count.ShouldBe(2);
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
