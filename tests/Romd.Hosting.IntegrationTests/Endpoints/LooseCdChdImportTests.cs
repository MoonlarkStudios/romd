using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Models;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs;
using Romd.Media.TestSupport;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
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
        string path = Path.Combine(directory, "disc.bin");
        File.Copy(NativeTestBuilds.LibchdrFixture("cd-edge-multi.chd"), path);
        await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        var identity = PathImportFiles.ReadCacheIdentity(path, TimeProvider.System);
        if (new DriveInfo(directory).DriveFormat is "apfs" or "ext4")
            identity.ShouldNotBeNull();
        using var client = fixture.CreateAuthenticatedClient();
        string[] names = ["cd-edge-track1.bin", "cd-edge-track2.bin", "cd-edge-track3.bin", "cd-edge-multi.cue"];
        var roms = names.Select(name => Rom(name, File.ReadAllBytes(NativeTestBuilds.LibchdrFixture(name))));
        const string siblingName = "unrelated.rom";
        byte[] siblingBytes = "Independent path import fixture ROM"u8.ToArray();
        string dat = $"""
            <datafile><header><name>Native CD path fixture</name><description>Native CD path fixture</description></header>
            <game name="Native CD path fixture (USA)">{string.Concat(roms)}</game>
            <game name="Independent path import fixture (USA)">{Rom(siblingName, siblingBytes)}</game></datafile>
            """;
        await TestHelpers.UploadDatWithPlatformAsync(client, dat, "fixture.dat", "psx");

        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var first = await ImportAsync(rescan: false, archiveOnly: true);
        first.Outcome.ShouldBe((int)JobItemOutcome.Ingested);
        first.RomFileId.ShouldBeNull("CD CHD intake retains several logical ROMs as one compound source");
        int titleId = first.ToDomain().MatchedTitleIds.ShouldHaveSingleItem();
        (await db.TrackedTitles.AnyAsync(row => row.TitleId == titleId)).ShouldBeFalse();
        if (identity is not null)
        {
            var archived = await ReadIndexAsync(path);
            archived.JobId.ShouldBe(first.JobId);
            archived.TrackingApplied.ShouldBeFalse();
            archived.CdRecovery.ShouldBeNull();
        }
        Guid ordinaryJobId = Guid.NewGuid();
        fixture.LoseCommitAcknowledgement(ordinaryJobId);
        (await AcceptAsync(rescan: false, requestId: ordinaryJobId)).ShouldBe(ordinaryJobId);
        var originalRetryAt = await ReadDeferralAsync(ordinaryJobId);
        fixture.LostAcknowledgements.ShouldBe(1);
        fixture.LostRecoveryReads.ShouldBe(1);
        fixture.AllowCdReceiptReads();
        (await db.JobItems.AnyAsync(row => row.JobId == ordinaryJobId && row.RomFileId == null)).ShouldBeTrue();
        if (identity is not null)
        {
            var reader = scope.ServiceProvider.GetRequiredService<IImportSourceCdReader>();
            (await reader.ReadReceiptsAsync(ordinaryJobId, default)).ShouldHaveSingleItem();
            // A sibling or an uncertain acknowledgement can keep the upload active after its CD
            // has settled. Another import can already use the committed result as a candidate.
            (await db.Set<UploadJobEntity>().SingleAsync(row => row.Id == ordinaryJobId)).CompletedAt.ShouldBeNull();
            var recoverable = await ReadIndexAsync(path);
            recoverable.JobId.ShouldBe(first.JobId);
            recoverable.TrackingApplied.ShouldBeFalse();
            var candidate = recoverable.CdRecovery.ShouldNotBeNull();
            candidate.JobId.ShouldBe(ordinaryJobId);
            candidate.TrackingApplied.ShouldBeTrue();
        }
        JobItemEntity ordinary;
        if (identity is not null)
        {
            // Redeliver the settled intake while the media worker blocks cache promotion.
            await using var blockingScope = fixture.Services.CreateAsyncScope();
            var blocker = blockingScope.ServiceProvider.GetRequiredService<RomdDbContext>();
            await using var transaction = await blocker.Database.BeginTransactionAsync();
            await LockCurrentGraphAsync(blocker);
            await fixture.RedispatchAsync(ordinaryJobId, originalRetryAt);
            ordinary = await ReadCompletedAsync(ordinaryJobId);

            (await db.Database.SqlQueryRaw<Guid>("""
                SELECT "JobId" AS "Value" FROM romd."ImportSourceEntries" WHERE "CdProof" IS NOT NULL
                """).SingleAsync()).ShouldBe(first.JobId);
            var recovered = await ReadIndexAsync(path);
            recovered.JobId.ShouldBe(first.JobId);
            recovered.TrackingApplied.ShouldBeFalse();
            recovered.CdRecovery.ShouldNotBeNull().JobId.ShouldBe(ordinaryJobId);
        }
        else
        {
            await fixture.RedispatchAsync(ordinaryJobId, originalRetryAt);
            ordinary = await ReadCompletedAsync(ordinaryJobId);
        }
        ordinary.Outcome.ShouldBe((int)JobItemOutcome.Deduplicated);
        ordinary.Reason.ShouldBeNull("an archive-only receipt cannot prove prior tracking");
        (await db.TrackedTitles.AnyAsync(row => row.TitleId == titleId)).ShouldBeTrue();
        using var untrack = await client.PutAsJsonAsync($"/api/titles/{IdCoder.Encode(titleId)}/tracking", new { tracked = false });
        untrack.IsSuccessStatusCode.ShouldBeTrue(await untrack.Content.ReadAsStringAsync());
        (await db.TrackedTitles.AnyAsync(row => row.TitleId == titleId)).ShouldBeFalse();
        if (identity is not null)
        {
            var archivedAt = TimeProvider.System.GetUtcNow().AddDays(-31);
            (await db.Jobs.Where(row => row.Id == ordinaryJobId).ExecuteUpdateAsync(setters => setters
                .SetProperty(row => row.IsArchived, true).SetProperty(row => row.ArchivedAt, archivedAt))).ShouldBe(1);
            (await new JobRepository(db, TimeProvider.System).PurgeArchivedAsync(TimeSpan.FromDays(30))).ShouldBe(1);
            (await db.JobItems.AnyAsync(row => row.JobId == ordinaryJobId)).ShouldBeFalse();
            var receipts = scope.ServiceProvider.GetRequiredService<IImportSourceCdReader>();
            (await receipts.ReadReceiptsAsync(ordinaryJobId, default)).ShouldBeEmpty();
            (await ReadIndexAsync(path)).CdRecovery.ShouldNotBeNull().JobId.ShouldBe(ordinaryJobId);
        }

        long priorDemand = await ReadDemandAsync();
        string siblingPath = Path.Combine(directory, siblingName);
        const string delayedName = "delayed.rom";
        string delayedPath = Path.Combine(directory, delayedName);
        JobItemEntity? siblingAtDeferral = null;
        Guid rerunId;
        if (identity is not null)
        {
            // The busy CD and the interrupted loose ROM leave no outcomes while the matched ROM completes.
            await File.WriteAllBytesAsync(siblingPath, siblingBytes);
            await File.WriteAllBytesAsync(delayedPath, "Unidentified fixture ROM"u8.ToArray());
            await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
            await using var blockingScope = fixture.Services.CreateAsyncScope();
            var blocker = blockingScope.ServiceProvider.GetRequiredService<RomdDbContext>();
            await using var transaction = await blocker.Database.BeginTransactionAsync();
            await LockCurrentGraphAsync(blocker);
            rerunId = Guid.NewGuid();
            fixture.LoseItemOutcomeRead(rerunId, delayedName);
            (await AcceptAsync(rescan: false, requestId: rerunId)).ShouldBe(rerunId);
            var retryAt = await ReadDeferralAsync(rerunId);
            var deferred = await db.Set<UploadJobEntity>().SingleAsync(row => row.Id == rerunId);
            deferred.DeferralCount.ShouldBe(0);
            deferred.LastDeferralError.ShouldBe("The upload outcome could not be read.");
            (await db.TrackedTitles.AnyAsync(row => row.TitleId == titleId)).ShouldBeFalse();
            siblingAtDeferral = (await db.JobItems.Where(row => row.JobId == rerunId).ToListAsync()).ShouldHaveSingleItem();
            siblingAtDeferral.FileName.ShouldBe(siblingName);
            siblingAtDeferral.Outcome.ShouldBe((int)JobItemOutcome.Ingested);
            int siblingRomId = siblingAtDeferral.RomFileId.ShouldNotBeNull();
            var siblingProof = await ReadIndexAsync(siblingPath);
            siblingProof.Members.ShouldBe([ImportSourceMember.LooseFile(siblingRomId)]);
            siblingProof.TrackingApplied.ShouldBeTrue();
            siblingProof.JobId.ShouldBe(rerunId);
            await transaction.CommitAsync();
            await fixture.RedispatchAsync(rerunId, retryAt);
        }
        else
            rerunId = await AcceptAsync(rescan: false);
        var rerun = await ReadCompletedAsync(rerunId);
        if (identity is not null)
        {
            var promoted = await ReadIndexAsync(path);
            promoted.JobId.ShouldBe(ordinaryJobId);
            promoted.CdRecovery.ShouldBeNull();
        }
        if (siblingAtDeferral is not null)
        {
            var sibling = await db.JobItems.SingleAsync(row => row.JobId == rerunId && row.FileName == siblingName);
            sibling.Id.ShouldBe(siblingAtDeferral.Id);
            var delayed = await db.JobItems.SingleAsync(row => row.JobId == rerunId && row.FileName == delayedName);
            delayed.Outcome.ShouldBe((int)JobItemOutcome.Rejected);
            delayed.Reason.ShouldBe(JobItemReason.NoCatalogMatch);
            File.Delete(delayedPath);
            int siblingTitle = sibling.ToDomain().MatchedTitleIds.ShouldHaveSingleItem();
            (await db.TrackedTitles.AnyAsync(row => row.TitleId == siblingTitle)).ShouldBeTrue();
            using var untrackSibling = await client.PutAsJsonAsync($"/api/titles/{IdCoder.Encode(siblingTitle)}/tracking",
                new { tracked = false });
            untrackSibling.IsSuccessStatusCode.ShouldBeTrue(await untrackSibling.Content.ReadAsStringAsync());

            var unchanged = await ImportAsync(rescan: false);
            var unchangedSibling = await db.JobItems.SingleAsync(row => row.JobId == unchanged.JobId && row.FileName == siblingName);
            unchangedSibling.Reason.ShouldBe(JobItemReason.UnchangedSource);
            (await db.TrackedTitles.AnyAsync(row => row.TitleId == siblingTitle)).ShouldBeFalse();
            File.Delete(siblingPath);
        }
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

        async Task LockCurrentGraphAsync(RomdDbContext blocker)
        {
            int representationId = await db.Database.SqlQueryRaw<int>("""
                SELECT "RepresentationId" AS "Value" FROM romd."CurrentCatalogCdLayoutBindings"
                """).SingleAsync();
            await blocker.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(9415, {representationId})");
        }

        Task<long> ReadDemandAsync() => db.Set<MediaReconciliationSubjectEntity>()
            .Where(row => row.SubjectKind == "CatalogCdLayout").Select(row => row.RequestedVersion).SingleAsync();

        static string Rom(string name, byte[] bytes) => $"""
            <rom name="{name}" size="{bytes.LongLength}" crc="{System.IO.Hashing.Crc32.HashToUInt32(bytes):x8}"
                 md5="{Convert.ToHexStringLower(MD5.HashData(bytes))}" sha1="{Convert.ToHexStringLower(SHA1.HashData(bytes))}"/>
            """;

        async Task<ImportSourceMatch> ReadIndexAsync(string sourcePath)
        {
            var stamped = PathImportFiles.ReadCacheIdentity(sourcePath, TimeProvider.System).ShouldNotBeNull();
            var fingerprint = ImportSourceFingerprint.From(stamped.SizeBytes, stamped.LastWriteTimeUtc,
                stamped.Device, stamped.Inode, stamped.ChangeTimeNanoseconds, inodesAreStable: true).ShouldNotBeNull();
            var index = scope.ServiceProvider.GetRequiredService<IImportSourceIndex>();
            var matches = await index.FindUnchangedAsync([new(sourcePath, fingerprint) { RequiresTracking = true }], default);
            matches.ShouldContainKey(sourcePath);
            return matches[sourcePath];
        }

        async Task<DateTimeOffset> ReadDeferralAsync(Guid jobId)
        {
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            while (true)
            {
                var retryAt = await db.Set<UploadJobEntity>()
                    .Where(row => row.Id == jobId && row.Phase == "IngestingRoms" && row.LastDeferralAt != null)
                    .Select(row => row.NextAttemptAtUtc).SingleOrDefaultAsync(deadline.Token);
                if (retryAt is { } requested)
                    return requested;
                await Task.Delay(50, deadline.Token);
            }
        }

        async Task<JobItemEntity> ImportAsync(bool rescan, bool archiveOnly = false, Guid? requestId = null)
            => await ReadCompletedAsync(await AcceptAsync(rescan, archiveOnly, requestId));

        async Task<Guid> AcceptAsync(bool rescan, bool archiveOnly = false, Guid? requestId = null)
        {
            using var response = await client.PostAsJsonAsync("/api/upload/from-path", new
            {
                path = directory,
                systemKey = "psx",
                allowUnidentified = false,
                rescan,
                archiveOnly,
                requestId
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
            return await db.JobItems.SingleAsync(row => row.JobId == jobId && row.FileName == "disc.bin");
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
    private readonly CdCommitAcknowledgementLoss _acknowledgementLoss = new();
    private readonly ItemOutcomeReadFailure _itemOutcomeRead = new();
    private readonly FixtureClock _clock = new();

    public int LostAcknowledgements => _acknowledgementLoss.Observed;
    public int LostRecoveryReads => _acknowledgementLoss.RecoveryReads;
    public void LoseCommitAcknowledgement(Guid jobId) => _acknowledgementLoss.Arm(jobId);
    public void AllowCdReceiptReads() => _acknowledgementLoss.AllowReceiptReads();
    public void LoseItemOutcomeRead(Guid jobId, string fileName) => _itemOutcomeRead.Arm(jobId, fileName);
    // The test holds the graph on behalf of the media worker. Give uploads the dedicated
    // lane they have in production so unrelated queue work cannot block the redelivery.
    protected override string[] WorkerQueues => [JobQueues.Upload];

    public async Task RedispatchAsync(Guid jobId, DateTimeOffset retryAt)
    {
        await using var scope = Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var dispatch = await db.JobDispatches.SingleAsync(row => row.JobId == jobId);
        dispatch.AvailableAtUtc.ShouldBe(retryAt);
        dispatch.DeliveredAtUtc.ShouldBeNull();
        dispatch.ClaimToken.ShouldBeNull();

        _clock.AdvancePast(retryAt);
        await scope.ServiceProvider.GetRequiredService<JobDispatchService>().DispatchAsync(jobId);
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting("Romd:Native:LibchdrDirectory", NativeHostTestBuilds.LibchdrDirectory);
        builder.UseSetting("Romd:Native:ChdmanDirectory", NativeTestBuilds.ChdmanDirectory);
        builder.ConfigureTestServices(services =>
        {
            services.AddSingleton<TimeProvider>(_clock);
            services.ConfigureDbContext<RomdDbContext>(options => options.AddInterceptors(
                _acknowledgementLoss, new CdRecoveryReadFailure(_acknowledgementLoss), _itemOutcomeRead));
        });
    }

    private sealed class FixtureClock : TimeProvider
    {
        private long _offsetTicks;
        public override DateTimeOffset GetUtcNow() => System.GetUtcNow().AddTicks(Interlocked.Read(ref _offsetTicks));
        internal void AdvancePast(DateTimeOffset retryAt) =>
            Interlocked.Exchange(ref _offsetTicks, (retryAt.AddSeconds(1) - System.GetUtcNow()).Ticks);
    }

    private sealed class CdCommitAcknowledgementLoss : DbTransactionInterceptor
    {
        private sealed record Target(Guid JobId);
        private Target? _target;
        private Target? _recovery;
        private Target? _blockedReceiptRead;
        private int _observed;
        private int _recoveryReads;

        internal int Observed => Volatile.Read(ref _observed);
        internal int RecoveryReads => Volatile.Read(ref _recoveryReads);
        internal void Arm(Guid jobId) => Interlocked.Exchange(ref _target, new Target(jobId));
        internal void AllowReceiptReads() => Interlocked.Exchange(ref _blockedReceiptRead, null);

        internal bool BlockReceiptRead(DbCommand command) => Volatile.Read(ref _blockedReceiptRead) is { } target &&
            command.CommandText.Contains("\"ImportSourceCdReceipts\"", StringComparison.Ordinal) &&
            command.Parameters.Cast<DbParameter>().Any(parameter => parameter.Value is Guid id && id == target.JobId);

        internal bool LoseRecoveryRead(DbCommand command)
        {
            var target = Volatile.Read(ref _recovery);
            if (target is null || !command.CommandText.Contains("\"JobItems\"", StringComparison.Ordinal) ||
                !command.Parameters.Cast<DbParameter>().Any(parameter => parameter.Value is Guid id && id == target.JobId) ||
                !ReferenceEquals(Interlocked.CompareExchange(ref _recovery, null, target), target))
                return false;
            Interlocked.Increment(ref _recoveryReads);
            // Keep the cache read unavailable on the original delivery, so redelivery must use its durable proof.
            Interlocked.Exchange(ref _blockedReceiptRead, target);
            return true;
        }

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
        {
            var target = Volatile.Read(ref _target);
            if (target is not null && eventData.Context is { } db &&
                db.ChangeTracker.Entries<JobItemEntity>().Any(entry => entry.Entity.JobId == target.JobId &&
                    entry.Entity.FileName == "disc.bin" && entry.Entity.RomFileId is null) &&
                ReferenceEquals(Interlocked.CompareExchange(ref _target, null, target), target))
            {
                Interlocked.Increment(ref _observed);
                Interlocked.Exchange(ref _recovery, target);
                throw new IOException("Synthetic loss of the successful CD commit acknowledgement.");
            }
            return Task.CompletedTask;
        }
    }

    private sealed class CdRecoveryReadFailure(CdCommitAcknowledgementLoss acknowledgements) : DbCommandInterceptor
    {
        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command, CommandEventData eventData,
            InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (acknowledgements.LoseRecoveryRead(command))
                throw new IOException("Synthetic loss of the same delivery's CD outcome recovery read.");
            if (acknowledgements.BlockReceiptRead(command))
                throw new IOException("Synthetic loss of the same delivery's CD index recovery read.");
            return ValueTask.FromResult(result);
        }
    }

    private sealed class ItemOutcomeReadFailure : DbCommandInterceptor
    {
        private sealed record Target(Guid JobId, string FileName);
        private Target? _target;

        internal void Arm(Guid jobId, string fileName) => Interlocked.Exchange(ref _target, new Target(jobId, fileName));

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command, CommandEventData eventData,
            InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            var target = Volatile.Read(ref _target);
            if (target is not null && command.CommandText.Contains("\"JobItems\"", StringComparison.Ordinal) &&
                command.Parameters.Cast<DbParameter>().Any(parameter => parameter.Value is Guid id && id == target.JobId) &&
                command.Parameters.Cast<DbParameter>().Any(parameter => parameter.Value is string name && name == target.FileName) &&
                ReferenceEquals(Interlocked.CompareExchange(ref _target, null, target), target))
                throw new IOException("Synthetic loss of a loose ROM outcome read.");
            return ValueTask.FromResult(result);
        }
    }
}
