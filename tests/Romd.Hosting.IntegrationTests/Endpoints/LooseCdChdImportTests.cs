using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Models;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure.Import;
using Romd.Media.TestSupport;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Shouldly;
using Xunit;
using Xunit.Abstractions;

namespace Romd.Hosting.IntegrationTests.Endpoints;

[Collection(LooseCdChdImportCollection.Name)]
public sealed class LooseCdChdImportTests(LooseCdChdImportFixture fixture, ITestOutputHelper output)
{
    [Fact]
    public async Task ImportFromPath_UnchangedLooseCdChd_PreservesUntrackUntilRescan()
    {
        string directory = Directory.CreateDirectory(Path.Combine(fixture.ImportRootPath, "cd")).FullName;
        string path = Path.Combine(directory, "disc.chd");
        File.Copy(NativeTestBuilds.LibchdrFixture("cd-edge-multi.chd"), path);
        await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        var identity = PathImportFiles.ReadCacheIdentity(path, TimeProvider.System);
        if (new DriveInfo(directory).DriveFormat is "apfs" or "ext4")
            identity.ShouldNotBeNull();
        using var client = fixture.CreateAuthenticatedClient();
        string[] names = ["cd-edge-track1.bin", "cd-edge-track2.bin", "cd-edge-track3.bin", "cd-edge-multi.cue"];
        var roms = names.Select(name =>
        {
            byte[] bytes = File.ReadAllBytes(NativeTestBuilds.LibchdrFixture(name));
            return $"""
                <rom name="{name}" size="{bytes.LongLength}" crc="{System.IO.Hashing.Crc32.HashToUInt32(bytes):x8}"
                     md5="{Convert.ToHexStringLower(MD5.HashData(bytes))}" sha1="{Convert.ToHexStringLower(SHA1.HashData(bytes))}"/>
                """;
        });
        string dat = $"""
            <datafile><header><name>Native CD path fixture</name><description>Native CD path fixture</description></header>
            <game name="Native CD path fixture (USA)">{string.Concat(roms)}</game></datafile>
            """;
        await TestHelpers.UploadDatWithPlatformAsync(client, dat, "fixture.dat", "psx");

        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var first = await ImportAsync(rescan: false, archiveOnly: true);
        first.Outcome.ShouldBe((int)JobItemOutcome.Ingested);
        first.RomFileId.ShouldBeNull("CD CHD intake retains several logical ROMs as one compound source");
        int titleId = first.ToDomain().MatchedTitleIds.ShouldHaveSingleItem();
        (await db.TrackedTitles.AnyAsync(row => row.TitleId == titleId)).ShouldBeFalse();
        var ordinary = await ImportAsync(rescan: false);
        ordinary.Outcome.ShouldBe((int)JobItemOutcome.Deduplicated);
        ordinary.Reason.ShouldBeNull("an archive-only receipt cannot prove prior tracking");
        (await db.TrackedTitles.AnyAsync(row => row.TitleId == titleId)).ShouldBeTrue();
        using var untrack = await client.PutAsJsonAsync($"/api/titles/{IdCoder.Encode(titleId)}/tracking", new { tracked = false });
        untrack.IsSuccessStatusCode.ShouldBeTrue(await untrack.Content.ReadAsStringAsync());
        (await db.TrackedTitles.AnyAsync(row => row.TitleId == titleId)).ShouldBeFalse();

        long priorDemand = await ReadDemandAsync();
        Guid rerunId;
        if (identity is not null)
        {
            // A busy cache proof must defer without publishing tracking or an ordinary outcome.
            await using var blockingScope = fixture.Services.CreateAsyncScope();
            var blocker = blockingScope.ServiceProvider.GetRequiredService<RomdDbContext>();
            await using var transaction = await blocker.Database.BeginTransactionAsync();
            await CatalogTopologyFence.AcquireAsync(blocker, default);
            rerunId = await AcceptAsync(rescan: false);
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            while (!await db.Set<UploadJobEntity>().AnyAsync(row => row.Id == rerunId && row.DeferralCount > 0, deadline.Token))
                await Task.Delay(50, deadline.Token);
            (await db.TrackedTitles.AnyAsync(row => row.TitleId == titleId)).ShouldBeFalse();
            (await db.JobItems.AnyAsync(row => row.JobId == rerunId)).ShouldBeFalse();
            await transaction.CommitAsync();
        }
        else
            rerunId = await AcceptAsync(rescan: false);
        var rerun = await ReadCompletedAsync(rerunId);
        bool trackedAfterRerun = await db.TrackedTitles.AnyAsync(row => row.TitleId == titleId);
        long rerunDemand = await ReadDemandAsync();
        var rescan = await ImportAsync(rescan: true);
        bool trackedAfterRescan = await db.TrackedTitles.AnyAsync(row => row.TitleId == titleId);
        output.WriteLine($"rerun reason={rerun.Reason} tracked={trackedAfterRerun}; rescan reason={rescan.Reason} tracked={trackedAfterRescan}");

        rerun.Outcome.ShouldBe((int)JobItemOutcome.Deduplicated);
        rerun.RomFileId.ShouldBeNull();
        if (identity is not null)
        {
            rerun.Reason.ShouldBe(JobItemReason.UnchangedSource);
            trackedAfterRerun.ShouldBeFalse();
            rerunDemand.ShouldBe(priorDemand);
        }
        rescan.Outcome.ShouldBe((int)JobItemOutcome.Deduplicated);
        rescan.Reason.ShouldBeNull();
        trackedAfterRescan.ShouldBeTrue();
        (await ReadDemandAsync()).ShouldBe(rerunDemand + 1);

        Task<long> ReadDemandAsync() => db.Set<MediaReconciliationSubjectEntity>()
            .Where(row => row.SubjectKind == "CatalogCdLayout").Select(row => row.RequestedVersion).SingleAsync();

        async Task<JobItemEntity> ImportAsync(bool rescan, bool archiveOnly = false)
            => await ReadCompletedAsync(await AcceptAsync(rescan, archiveOnly));

        async Task<Guid> AcceptAsync(bool rescan, bool archiveOnly = false)
        {
            using var response = await client.PostAsJsonAsync("/api/upload/from-path", new
            {
                path = directory, systemKey = "psx", allowUnidentified = false, rescan, archiveOnly
            });
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
            var accepted = (await response.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
            return accepted.JobId;
        }

        async Task<JobItemEntity> ReadCompletedAsync(Guid jobId)
        {
            await TestHelpers.WaitForJobCompletionAsync(client, jobId.ToString());
            var job = await db.Set<UploadJobEntity>().SingleAsync(row => row.Id == jobId);
            job.Phase.ShouldBe("Completed", string.Join(", ", job.GetErrors()));
            return await db.JobItems.SingleAsync(row => row.JobId == jobId);
        }
    }
}

[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class LooseCdChdImportCollection : ICollectionFixture<LooseCdChdImportFixture>
{
    public const string Name = "Native CD path import";
}

public sealed class LooseCdChdImportFixture : IntegrationTestFixture
{
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting("Romd:Native:LibchdrDirectory", NativeTestBuilds.LibchdrDirectory);
        builder.UseSetting("Romd:Native:ChdmanDirectory", NativeTestBuilds.ChdmanDirectory);
    }
}
