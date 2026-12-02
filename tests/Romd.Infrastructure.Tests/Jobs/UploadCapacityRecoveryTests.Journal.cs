using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Commands.IngestRom;
using Romd.Domain.Hashing;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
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
    public async Task JournalBatch_FinalFlushFailsAfterWriting_DoesNotReportProgressCompleteOrCleanSources(bool cancelled)
    {
        var job = await SeedAsync();
        string source = Directory.CreateDirectory(Path.Combine(_root, "move-sources")).FullName;
        _options.AllowedImportPaths.Returns([source]);
        var entries = new List<ImportManifestEntry>();
        foreach (string name in new[] { "a.rom", "z.rom" })
        {
            string path = Path.Combine(source, name);
            File.Copy(Path.Combine(Workspace(job), name), path);
            var file = new FileInfo(path);
            entries.Add(new(name, name, file.Length, file.LastWriteTimeUtc));
        }
        job.SetImportSource(source, move: true);
        CompleteWorkerCopy(job);
        for (int count = 0; count < 3; count++)
            job.RecordDeferral("Earlier pressure", _clock.GetUtcNow());
        await using (var db = _database.CreateContext())
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
        string manifestPath = ImportManifest.PathFor(_root, job.Id);
        await ImportManifest.WriteAsync(manifestPath,
            new ImportManifest(ImportManifest.CurrentVersion, source, ".", true, entries), default);
        var cleanup = Substitute.For<IJobCompletionCleanup<UploadJob>>();
        cleanup.RunAfterCompletionPersistedAsync(Arg.Any<UploadJob>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            await using var read = _database.CreateContext();
            (await read.Jobs.SingleAsync()).Phase.ShouldBe("Completed");
            (await read.JobItems.CountAsync()).ShouldBe(2);
            await new ImportSourceCleanup(_options, new PathValidator(_options), new JobItemRepository(read),
                NullLogger<ImportSourceCleanup>.Instance).RunCompletedAsync(call.Arg<UploadJob>(), call.Arg<CancellationToken>());
        });
        using var shutdown = new CancellationTokenSource();
        var failure = cancelled ? (Exception)new OperationCanceledException("Injected final journal cancellation.", shutdown.Token)
            : new IOException("Injected final journal failure.");
        await using (var host = Host(configure: services =>
        {
            services.AddSingleton(cleanup);
            services.AddScoped<IUnitOfWork>(provider => new JournalBoundaryProbe(
                new EfUnitOfWork(provider.GetRequiredService<RomdDbContext>()), async () =>
                {
                    var writer = provider.GetRequiredService<RomdDbContext>();
                    (await writer.JobItems.CountAsync()).ShouldBe(2);
                    await using var observer = _database.CreateContext();
                    (await observer.JobItems.CountAsync()).ShouldBe(0);
                    if (cancelled)
                        shutdown.Cancel();
                    throw failure;
                }));
        }))
        {
            if (cancelled)
            {
                OperationCanceledException? observed = null;
                try
                {
                    await Runner(host).RunAsync(job.Id, "failed-journal", shutdown.Token);
                }
                catch (OperationCanceledException error)
                {
                    observed = error;
                }
                observed.ShouldBeSameAs(failure);
                observed.ShouldNotBeNull().CancellationToken.ShouldBe(shutdown.Token);
            }
            else
                (await Should.ThrowAsync<IOException>(() => Runner(host).RunAsync(job.Id, "failed-journal", default)))
                    .ShouldBeSameAs(failure);
        }
        cleanup.ReceivedCalls().ShouldBeEmpty();
        File.Exists(manifestPath).ShouldBeTrue();
        Directory.Exists(Workspace(job)).ShouldBeTrue();
        entries.ShouldAllBe(entry => File.Exists(Path.Combine(source, entry.SourceRelativePath)));
        await using (var verify = _database.CreateContext())
        {
            var saved = await verify.Jobs.SingleAsync();
            saved.Phase.ShouldBe("IngestingRoms");
            saved.CompletedAt.ShouldBeNull();
            saved.DeferralCount.ShouldBe(3);
            (await verify.JobItems.CountAsync()).ShouldBe(0);
        }
        _clock.Advance(new JobExecutionClaimOptions().LeaseDuration + TimeSpan.FromSeconds(1));
        await using (var retry = Host(configure: services => services.AddSingleton(cleanup)))
            await Runner(retry).RunAsync(job.Id, "recovered-journal", default);
        await cleanup.Received(1).RunAfterCompletionPersistedAsync(Arg.Any<UploadJob>(), CancellationToken.None);
        File.Exists(manifestPath).ShouldBeFalse();
        // Rejected files remain at the source even after the successful cleanup pass.
        entries.ShouldAllBe(entry => File.Exists(Path.Combine(source, entry.SourceRelativePath)));
    }

    [Fact]
    public async Task JournalBatch_LostCommitAcknowledgement_RequeuesOriginalIdsAndReportsOnlyDurableProgress()
    {
        var job = await SeedAsync();
        _options.MaxUploadBytes.Returns(1024);
        for (int number = 0; number < 48; number++)
            await File.WriteAllBytesAsync(Path.Combine(Workspace(job), $"extra-{number:D2}.rom"), [3]);
        for (int count = 0; count < 3; count++)
            job.RecordDeferral("Earlier pressure", _clock.GetUtcNow());
        await using (var db = _database.CreateContext())
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
        bool interrupted = false;
        Guid[] firstIds = [];
        int commits = 0;
        await using var host = Host(configure: services => services.AddScoped<IUnitOfWork>(provider =>
            new JournalBoundaryProbe(new EfUnitOfWork(provider.GetRequiredService<RomdDbContext>()), null, async () =>
            {
                commits++;
                if (interrupted)
                    return;
                interrupted = true;
                await using var observer = _database.CreateContext();
                firstIds = await observer.JobItems.OrderBy(item => item.Id).Select(item => item.Id).ToArrayAsync();
                firstIds.Length.ShouldBeGreaterThan(0);
                (await observer.Jobs.SingleAsync()).DeferralCount.ShouldBe(3);
                throw new IOException("Injected lost journal commit acknowledgement.");
            })));

        await Runner(host).RunAsync(job.Id, "lost-journal-ack", default);

        interrupted.ShouldBeTrue();
        commits.ShouldBeGreaterThan(1);
        await using var verify = _database.CreateContext();
        var allIds = await verify.JobItems.OrderBy(item => item.Id).Select(item => item.Id).ToArrayAsync();
        allIds.Length.ShouldBe(50);
        firstIds.ShouldAllBe(id => allIds.Contains(id));
        (await verify.JobItems.Select(item => item.FileName).Distinct().CountAsync()).ShouldBe(50);
        var saved = await verify.Jobs.SingleAsync();
        saved.Phase.ShouldBe("IngestingRoms");
        saved.NextAttemptAtUtc.ShouldNotBeNull();
        saved.DeferralCount.ShouldBe(0);
        Directory.Exists(Workspace(job)).ShouldBeTrue();
    }

    [Fact]
    public async Task DeferredLooseImport_SourceChangesDuringReceiptFlush_ReusesOnlyUnchangedSiblingOnRedelivery()
    {
        var job = await SeedAsync();
        string root = Directory.CreateDirectory(Path.Combine(_root, "deferred-cache-race")).FullName;
        string changed = Path.Combine(root, "a.rom");
        File.Move(Path.Combine(Workspace(job), "a.rom"), changed);
        string unchanged = Path.Combine(root, "b.rom");
        await File.WriteAllBytesAsync(unchanged, [3]);
        _clock.SetUtcNow(TimeProvider.System.GetUtcNow() + SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromSeconds(1));
        var changedIdentity = PathImportFiles.ReadCacheIdentity(changed, _clock);
        var unchangedIdentity = PathImportFiles.ReadCacheIdentity(unchanged, _clock);
        if (new DriveInfo(root).DriveFormat is "apfs" or "ext4")
        {
            changedIdentity.ShouldNotBeNull();
            unchangedIdentity.ShouldNotBeNull();
        }
        if (changedIdentity is null || unchangedIdentity is null)
            return;

        job.SetImportSource(root, move: false);
        CompleteWorkerCopy(job);
        job.BeginClassification();
        job.SetDiscoveredFiles(dats: 0, roms: 3);
        job.BeginDatIngestion();
        job.BeginRomIngestion();
        await using (var db = _database.CreateContext())
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
        var manifest = new ImportManifest(ImportManifest.CurrentVersion, root, ".", false,
            [Deferred("a.rom", changedIdentity, 12), Deferred("b.rom", unchangedIdentity, 13)]);
        await ImportManifest.WriteCheckpointAsync(ImportManifest.PathFor(_root, job.Id), manifest, default);

        var sha1 = Sha1.FromBytes(System.Security.Cryptography.SHA1.HashData([1]));
        var index = Substitute.For<IImportSourceIndex>();
        index.LockLiveRomsStagedAsync(Arg.Any<int[]>(), Arg.Any<CancellationToken>())
            .Returns(call => (IReadOnlyList<ImportSourceRom>)call.Arg<int[]>().Select(id => new ImportSourceRom(id, sha1)).ToArray());
        var admission = Substitute.For<IImportSourceCatalogMatchReader>();
        admission.ReadIdentifiedAsync(Arg.Any<IReadOnlyCollection<Sha1>>(), Arg.Any<CancellationToken>())
            .Returns((IReadOnlySet<Sha1>)new HashSet<Sha1> { sha1 });
        void RegisterCache(IServiceCollection services) => services.AddSingleton(index).AddSingleton(admission);

        var rewrite = new RewriteSourceAfterReceiptFlush(() =>
        {
            File.WriteAllBytes(changed, [4]);
            File.SetLastWriteTimeUtc(changed, changedIdentity.LastWriteTimeUtc);
        });
        await using (var initial = Host(rewrite, RegisterCache))
            await Runner(initial).RunAsync(job.Id, "deferred-source-changed", default);

        rewrite.Changed.ShouldBeTrue();
        await using (var db = _database.CreateContext())
        {
            (await db.JobItems.CountAsync()).ShouldBe(0);
            var row = await db.Set<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("IngestingRoms");
            _clock.SetUtcNow(row.NextAttemptAtUtc.ShouldNotBeNull());
        }
        await using (var restart = Host(configure: RegisterCache))
            await Runner(restart).RunAsync(job.Id, "deferred-source-redelivered", default);

        _attempts.ShouldBe(["z.rom"]);
        await using var verified = _database.CreateContext();
        var outcomes = await verified.JobItems.ToDictionaryAsync(item => item.FileName);
        outcomes["a.rom"].Outcome.ShouldBe((int)JobItemOutcome.Failed);
        outcomes["a.rom"].RomFileId.ShouldBeNull();
        outcomes["b.rom"].Reason.ShouldBe(JobItemReason.UnchangedSource);
        outcomes["b.rom"].RomFileId.ShouldBe(13);
        (await verified.Set<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("CompletedWithErrors");

        static ImportManifestEntry Deferred(string file, SourceFileIdentity identity, int romId) =>
            new(file, file, identity.SizeBytes, identity.LastWriteTimeUtc)
            {
                Kind = ImportManifestEntryKind.Source,
                Identity = identity,
                StableSourceIdentity = true,
                Classification = FileType.Rom,
                DeferredRomId = romId
            };
    }

    [Fact]
    public async Task DeferredLooseImport_LostBatchAcknowledgement_ReusesExactOutcomesOnRedelivery()
    {
        var job = await SeedAsync();
        string root = Directory.CreateDirectory(Path.Combine(_root, "originals")).FullName;
        string source = Path.Combine(root, "a.rom");
        File.Move(Path.Combine(Workspace(job), "a.rom"), source);
        _clock.SetUtcNow(TimeProvider.System.GetUtcNow() + SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        var identity = PathImportFiles.ReadCacheIdentity(source, _clock);
        if (new DriveInfo(root).DriveFormat is "apfs" or "ext4")
            identity.ShouldNotBeNull();
        if (identity is null)
            return;
        job.SetImportSource(root, move: false);
        CompleteWorkerCopy(job);
        job.BeginClassification();
        job.SetDiscoveredFiles(dats: 0, roms: 2);
        job.BeginDatIngestion();
        job.BeginRomIngestion();
        await using (var db = _database.CreateContext())
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);

        var manifest = new ImportManifest(ImportManifest.CurrentVersion, root, ".", false,
        [
            new("a.rom", "a.rom", identity.SizeBytes, identity.LastWriteTimeUtc)
            {
                Kind = ImportManifestEntryKind.Source,
                Identity = identity,
                StableSourceIdentity = true,
                Classification = FileType.Rom,
                DeferredRomId = 12
            }
        ]);
        await ImportManifest.WriteCheckpointAsync(ImportManifest.PathFor(_root, job.Id), manifest, default);
        var sha1 = Sha1.FromBytes(System.Security.Cryptography.SHA1.HashData([1]));
        var index = Substitute.For<IImportSourceIndex>();
        index.LockLiveRomsStagedAsync(Arg.Any<int[]>(), Arg.Any<CancellationToken>())
            .Returns((IReadOnlyList<ImportSourceRom>)[new(12, sha1)]);
        var admission = Substitute.For<IImportSourceCatalogMatchReader>();
        admission.ReadIdentifiedAsync(Arg.Any<IReadOnlyCollection<Sha1>>(), Arg.Any<CancellationToken>())
            .Returns((IReadOnlySet<Sha1>)new HashSet<Sha1> { sha1 });

        bool interrupted = false;
        void RegisterProof(IServiceCollection services)
        {
            services.AddSingleton(index);
            services.AddSingleton(admission);
        }
        await using (var host = Host(configure: services =>
        {
            RegisterProof(services);
            services.AddScoped<IUnitOfWork>(provider => new JournalBoundaryProbe(
                new EfUnitOfWork(provider.GetRequiredService<RomdDbContext>()), afterCommit: async () =>
                {
                    if (interrupted)
                        return;
                    await using var observed = _database.CreateContext();
                    var outcome = await observed.JobItems.SingleOrDefaultAsync();
                    outcome.ShouldNotBeNull().Reason.ShouldBe(JobItemReason.UnchangedSource);
                    (await observed.Set<UploadJobEntity>().SingleAsync()).RomsProcessed.ShouldBe(0);
                    interrupted = true;
                    throw new IOException("Lost the deferred batch commit acknowledgement.");
                }));
        }))
            await Runner(host).RunAsync(job.Id, "deferred-proof-interrupted", default);

        interrupted.ShouldBeTrue();
        _attempts.ShouldBeEmpty();
        await using (var verify = _database.CreateContext())
        {
            var row = await verify.Set<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("IngestingRoms");
            row.RomsProcessed.ShouldBe(0);
            _clock.SetUtcNow(row.NextAttemptAtUtc.ShouldNotBeNull());
        }
        await using (var restart = Host(configure: RegisterProof))
            await Runner(restart).RunAsync(job.Id, "deferred-proof-resumed", default);

        _attempts.ShouldBe(["z.rom"]);
        await using var final = _database.CreateContext();
        var completed = await final.Set<UploadJobEntity>().SingleAsync();
        completed.Phase.ShouldBe("Completed");
        completed.RomsProcessed.ShouldBe(2);
        completed.RomsDeduplicated.ShouldBe(1);
        var outcomes = await final.JobItems.OrderBy(item => item.FileName).ToListAsync();
        outcomes.Count.ShouldBe(2);
        outcomes[0].Id.ShouldBe(JobItem.UploadIdentity(job.Id, JobItemKind.Rom, "a.rom"));
        outcomes[0].Reason.ShouldBe(JobItemReason.UnchangedSource);
    }

    [Fact]
    public async Task BusyCdSourceProof_DefersCompletionAndReplaysItsDurableReceiptWithoutIngest()
    {
        var job = await SeedAsync();
        const string name = "disc.chd";
        string root = Directory.CreateDirectory(Path.Combine(_root, "originals")).FullName;
        string source = Path.Combine(root, name);
        File.Move(Path.Combine(Workspace(job), "a.rom"), source);
        File.Delete(Path.Combine(Workspace(job), "z.rom"));
        _clock.SetUtcNow(TimeProvider.System.GetUtcNow() + SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromSeconds(1));
        var identity = PathImportFiles.ReadCacheIdentity(source, _clock);
        if (new DriveInfo(root).DriveFormat is "apfs" or "ext4")
            identity.ShouldNotBeNull();
        if (identity is null)
            return;

        var entry = new ImportManifestEntry(name, name, identity.SizeBytes, identity.LastWriteTimeUtc)
        {
            Kind = ImportManifestEntryKind.Source,
            Identity = identity,
            StableSourceIdentity = true,
            Classification = FileType.Rom
        };
        var manifest = new ImportManifest(ImportManifest.CurrentVersion, root, ".", false, [entry]);
        await ImportManifest.WriteCheckpointAsync(ImportManifest.PathFor(_root, job.Id), manifest, default);
        job.SetImportSource(root, move: false);
        CompleteWorkerCopy(job);
        job.BeginClassification();
        job.SetDiscoveredFiles(dats: 0, roms: 1);
        job.BeginDatIngestion();
        job.BeginRomIngestion();
        var item = JobItem.ForRom(job.Id, name, identity.SizeBytes, RomIngestOutcome.Ingested,
            null, [1], null, null, _clock.GetUtcNow()).WithUploadIdentity();
        await using (var db = _database.CreateContext())
        {
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
            db.JobItems.Add(JobItemEntity.FromDomain(item));
            await db.SaveChangesAsync();
        }

        var proof = new ImportSourceCdProof(new(1, 1, "release", "cue", "disc.cue", 1, "sha1", "md5", "crc32"),
            1, ["fixture"], ["track.bin"], "layout");
        var fingerprint = entry.SourceFingerprint().ShouldNotBeNull();
        var receipts = Substitute.For<IImportSourceCdReader>();
        receipts.ReadReceiptsAsync(job.Id, Arg.Any<CancellationToken>())
            .Returns((IReadOnlyDictionary<Guid, ImportSourceCdReceipt>)new Dictionary<Guid, ImportSourceCdReceipt>
            {
                [item.Id] = new(fingerprint.Witness(source), new(proof, [new("track.bin", 12)]))
            });
        var index = Substitute.For<IImportSourceIndex>();
        var recorded = new List<ImportSourceRecord>();
        index.RecordAsync(job.Id, Arg.Any<IReadOnlyCollection<ImportSourceRecord>>(), Arg.Any<CancellationToken>()).Returns(call =>
        {
            recorded.Add(call.Arg<IReadOnlyCollection<ImportSourceRecord>>().ShouldHaveSingleItem());
            return recorded.Count == 1 ? ImportSourceRecordingResult.CdProofBusy : ImportSourceRecordingResult.Finished;
        });
        var descriptorIntake = Substitute.For<IOriginalDiscDescriptorIntake>();
        void RegisterProof(IServiceCollection services) => services.AddSingleton(index).AddSingleton(receipts).AddSingleton(descriptorIntake);

        await using (var initial = Host(configure: RegisterProof))
            await Runner(initial).RunAsync(job.Id, "cd-proof-busy", default);

        recorded.Count.ShouldBe(1);
        await descriptorIntake.DidNotReceive().ReconcileAsync(job.Id, Arg.Any<CancellationToken>());
        File.Exists(ImportManifest.PathFor(_root, job.Id)).ShouldBeTrue();
        await using (var deferred = _database.CreateContext())
        {
            var row = await deferred.Set<UploadJobEntity>().SingleAsync();
            row.Phase.ShouldBe("IngestingRoms");
            row.RomsProcessed.ShouldBe(1);
            row.LastDeferralError.ShouldBe("The CD source proof is waiting for its current catalog binding.");
            _clock.SetUtcNow(row.NextAttemptAtUtc.ShouldNotBeNull());
        }

        await using (var retry = Host(configure: RegisterProof))
            await Runner(retry).RunAsync(job.Id, "cd-proof-redelivery", default);

        recorded.Count.ShouldBe(2);
        foreach (var record in recorded)
        {
            record.AbsolutePath.ShouldBe(source);
            record.Fingerprint.ShouldBe(fingerprint);
            record.CdProof.ShouldBe(proof);
            record.Members.ShouldBe([new ImportSourceMember("track.bin", 12)]);
        }
        await descriptorIntake.Received(1).ReconcileAsync(job.Id, Arg.Any<CancellationToken>());
        _handler.ReceivedCalls().ShouldBeEmpty();
        await using var final = _database.CreateContext();
        (await final.Set<UploadJobEntity>().SingleAsync()).Phase.ShouldBe("Completed");
        (await final.JobItems.SingleAsync()).Id.ShouldBe(item.Id);
    }

    private sealed class RewriteSourceAfterReceiptFlush(Action rewrite) : SaveChangesInterceptor
    {
        internal bool Changed { get; private set; }

        public override ValueTask<int> SavedChangesAsync(
            SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
        {
            if (!Changed && eventData.Context is { } db && db.ChangeTracker.Entries<JobItemEntity>().Any(entry =>
                    entry.Entity.FileName == "a.rom" && entry.Entity.Reason == JobItemReason.UnchangedSource))
            {
                rewrite();
                Changed = true;
            }
            return ValueTask.FromResult(result);
        }
    }

    private sealed class JournalBoundaryProbe(IUnitOfWork inner, Func<Task>? afterFlush = null, Func<Task>? afterCommit = null) : IUnitOfWork
    {
        public Task FlushAsync(CancellationToken cancellationToken = default) => inner.FlushAsync(cancellationToken);
        public TransactionConflict ConflictOf(Exception error) => inner.ConflictOf(error);
        public async Task<ITransaction> BeginTransactionAsync(CancellationToken cancellationToken = default) =>
            new Transaction(await inner.BeginTransactionAsync(cancellationToken), inner, afterFlush, afterCommit);
        private sealed class Transaction(ITransaction inner, IUnitOfWork work, Func<Task>? afterFlush, Func<Task>? afterCommit) : ITransaction
        {
            public async Task CommitAsync(CancellationToken cancellationToken = default)
            {
                await work.FlushAsync(cancellationToken);
                if (afterFlush is not null)
                    await afterFlush();
                await inner.CommitAsync(cancellationToken);
                if (afterCommit is not null)
                    await afterCommit();
            }
            public Task RollbackAsync(CancellationToken cancellationToken = default) => inner.RollbackAsync(cancellationToken);
            public ValueTask DisposeAsync() => inner.DisposeAsync();
        }
    }
}
