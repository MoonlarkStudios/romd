using Romd.Persistence.Catalog;
using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NSubstitute;
using Npgsql;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Configuration;
using Romd.Admin.Application.Dashboard;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Source.Dat.Commands.ActivateDatVersion;
using Romd.Admin.Application.Source.Dat.Commands.IngestDat;
using Romd.Admin.Application.Storage.Files;
using Romd.Admin.Application.Titles;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Admin.Application.Titles.ReadModels;
using Romd.Domain.Catalog;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Dat;
using Romd.Domain.Source.Platform;
using Romd.Infrastructure.Catalog;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Realtime;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.Persistence;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests;

public sealed partial class AdminMutationOutboxAtomicityTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task QueueSafety_ReplaceJobsSharingSource_OverlapConflictsWhileSerialSucceeds(bool overlap)
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedPlatformFileAndDatAsync(database.Context, 7, 17, 10);
        await SeedGameWithRomAsync(database.Context, 70, 7, Sha1One);
        int sourceId = (await database.Context.DatSources.SingleAsync()).Id;
        await SeedLibraryAsync(database.Context, 3);
        await SeedFileAsync(database.Context, 51, DateTimeOffset.UtcNow);
        await SeedFileAsync(database.Context, 52, DateTimeOffset.UtcNow);
        // Explicit-id fixtures must advance the sequence before the real ingest allocates ids.
        await database.Context.Database.ExecuteSqlRawAsync("SELECT setval('romd.\"DatFiles_Id_seq\"', 7)");
        var jobs = new[] { ReplaceDatJob.Create(7, "a.dat", createdAt: DateTimeOffset.UtcNow, 10), ReplaceDatJob.Create(7, "b.dat", createdAt: DateTimeOffset.UtcNow, 10) };
        foreach (var job in jobs)
        {
            await using (var fixtureAcceptance = await new EfUnitOfWork(database.Context).BeginTransactionAsync())
            {
                await new ReplaceDatJobRepository(database.Context, TimeProvider.System).AddStagedAsync(job);
                await fixtureAcceptance.CommitAsync();
            }
            database.Context.ChangeTracker.Clear();
        }
        var firstIngested = new QueueOperationGate();
        var ingestLog = new QueueExceptionLogger<IngestDatCommandHandler>();
        Task<ReplaceDatJob> Run(int index) => RunQueueOperationAsync(database, jobs[index].Id,
            db => new ReplaceDatJobRepository(db, TimeProvider.System),
            db => new QueueOperationExecutor<ReplaceDatJob>(async (job, context) =>
            {
                var unit = new EfUnitOfWork(db);
                var ingest = NewReplaceIngestHandler(db, unit, 51 + index, ingestLog);
                using var content = new MemoryStream([1]);
                var ingested = await ingest.HandleAsync(IngestDatCommand.Create(content, job.SourceFilename,
                    10, sourceId).Value, context.CancellationToken);
                if (ingested.IsError)
                    throw new InvalidOperationException(ingested.FirstError.Description);
                job.SetNewDatId(ingested.Value.DatFile.Id);
                job.BeginReplacing();
                await context.CheckpointAsync();
                if (overlap && index == 0)
                    await firstIngested.WaitAsync(context.CancellationToken);
                var handler = new ActivateDatVersionCommandHandler(
                    new DatRepository(db, TimeProvider.System), CatalogProjectionTestFactory.Create(db),
                    new LibraryRepository(db), new AdminRealtimeOutbox(db, TimeProvider.System), unit,
                    TimeProvider.System, NullLogger<ActivateDatVersionCommandHandler>.Instance,
                    new SourceLifecycleStore(db));
                var result = await handler.HandleAsync(ActivateDatVersionCommand.Create(job.NewDatId!.Value).Value,
                    context.CancellationToken);
                if (result.IsError)
                    throw new InvalidOperationException(result.FirstError.Description);
            }));
        var first = Run(0);
        ReplaceDatJob second;
        if (overlap)
        {
            await firstIngested.Entered.Task.WaitAsync(TimeSpan.FromSeconds(20));
            second = await Run(1);
            firstIngested.Release.TrySetResult();
        }
        else
        {
            (await first).PhaseEnum.ShouldBe(ReplaceDatPhase.Completed);
            second = await Run(1);
        }
        (await first).PhaseEnum.ShouldBe(ReplaceDatPhase.Completed);
        second.PhaseEnum.ShouldBe(overlap ? ReplaceDatPhase.Ingesting : ReplaceDatPhase.Completed);
        second.Errors.Count.ShouldBe(overlap ? 1 : 0);
        AssertQueueUniqueConflict(ingestLog.Exceptions, overlap, "IX_DatFiles_Pending_SourceId");
        await using var read = database.CreateReadContext();
        var versions = await read.DatFiles.OrderBy(d => d.Id).ToListAsync();
        versions.Count(d => d.Lifecycle == nameof(DatFileLifecycle.Active)).ShouldBe(1);
        versions.Single(d => d.Lifecycle == nameof(DatFileLifecycle.Active)).FileId.ShouldBe(overlap ? 51 : 52);
        versions.ShouldNotContain(d => d.Lifecycle == nameof(DatFileLifecycle.PendingActivation));
        (await read.DatGames.AnyAsync(g => g.DatFileId == 7)).ShouldBeFalse();
        (await read.Platforms.SingleAsync(p => p.Id == 10)).CatalogRebuildState.ShouldBe(CatalogRebuildState.Dirty);
        (await read.Libraries.SingleAsync(l => l.Id == 3)).NeedsMaterialization.ShouldBeTrue();
        (await read.AdminRealtimeOutboxEvents.CountAsync()).ShouldBe(overlap ? 6 : 12);
        (await read.JobDispatches.CountAsync()).ShouldBe(2);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task QueueSafety_SingleAndBulkEnrichmentShareTitle_BothSucceedAndPreserveWinningEvidence(bool overlap)
    {
        await using var database = await TestDatabase.CreateAsync();
        var (single, bulk) = await SeedSharedEnrichmentTitleAsync(database);
        var gates = new[] { new QueueOperationGate(), new QueueOperationGate() };
        var options = Options.Create(new EnrichmentOptions());
        var first = RunSingleEnrichmentAsync(database, single.Id, overlap ? gates[0] : null, options);
        var bulkLog = new QueueExceptionLogger<BulkEnrichmentJobExecutor>();
        await using var bulkServices = CreateBulkTitleServices(database, options);
        Task<BulkEnrichmentJob> second;
        if (overlap)
        {
            second = RunBulkEnrichmentAsync(database, bulk.Id, gates[1], options, bulkServices, bulkLog);
            await Task.WhenAll(gates.Select(g => g.Entered.Task)).WaitAsync(TimeSpan.FromSeconds(20));
            gates[0].Release.TrySetResult();
            (await first).PhaseEnum.ShouldBe(EnrichmentJobPhase.Completed);
            gates[1].Release.TrySetResult();
        }
        else
        {
            (await first).PhaseEnum.ShouldBe(EnrichmentJobPhase.Completed);
            second = RunBulkEnrichmentAsync(database, bulk.Id, null, options, bulkServices, bulkLog);
        }
        var result = await second;
        // The bulk snapshot went stale only because the single-title outcome committed first, so the item is superseded.
        result.FailedCount.ShouldBe(0);
        result.SkippedCount.ShouldBe(overlap ? 1 : 0);
        result.PhaseEnum.ShouldBe(BulkEnrichmentPhase.Completed);
        bulkLog.Exceptions.ShouldBeEmpty();
        await AssertSharedTitleEvidenceAsync(database, "Single provider evidence");
        await using var read = database.CreateReadContext();
        (await read.Jobs.CountAsync()).ShouldBe(2);
        (await read.JobDispatches.CountAsync()).ShouldBe(2);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task QueueSafety_SingleEnrichmentEndsBeforeCommitting_BulkItemStaysRetryableAndIsProcessed(bool dropsConnection)
    {
        await using var database = await TestDatabase.CreateAsync();
        var (single, bulk) = await SeedSharedEnrichmentTitleAsync(database);
        var holding = new QueueOperationGate();
        var options = Options.Create(new EnrichmentOptions());
        var interactive = RunSingleEnrichmentAsync(database, single.Id, holding, options);
        await holding.Entered.Task.WaitAsync(TimeSpan.FromSeconds(20));
        var bulkLog = new QueueExceptionLogger<BulkEnrichmentJobExecutor>();
        await using var bulkServices = CreateBulkTitleServices(database, options);

        var deferred = await RunBulkEnrichmentAsync(database, bulk.Id, null, options, bulkServices, bulkLog);

        AssertHeldItemDeferred(deferred);
        if (dropsConnection)
            await Persistence.TitleEnrichmentLockTests.TerminateHolderAsync(database.ConnectionString, 7);
        else
        {
            holding.Release.TrySetException(new InvalidOperationException("Provider failed"));
            (await interactive).PhaseEnum.ShouldBe(EnrichmentJobPhase.Failed);
        }
        var processed = await RunBulkEnrichmentAsync(database, bulk.Id, null, options, bulkServices, bulkLog);
        processed.PhaseEnum.ShouldBe(BulkEnrichmentPhase.Completed);
        processed.EnrichedCount.ShouldBe(1);
        processed.FailedCount.ShouldBe(0);
        bulkLog.Exceptions.ShouldBeEmpty();
        if (dropsConnection)
        {
            // The interactive job lost its lock, so its stale snapshot cannot write the title a second time.
            holding.Release.TrySetResult();
            (await interactive).PhaseEnum.ShouldBe(EnrichmentJobPhase.Failed);
        }
        await AssertSharedTitleEvidenceAsync(database, "Bulk provider evidence");
    }

    [Fact]
    public async Task QueueSafety_TitleRequeuedForSingleEnrichmentDuringBulk_BulkRetriesTheItemLaterInTheRun()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (_, bulk) = await SeedSharedEnrichmentTitleAsync(database);
        var provider = new QueueOperationGate();
        var options = Options.Create(new EnrichmentOptions());
        var bulkLog = new QueueExceptionLogger<BulkEnrichmentJobExecutor>();
        await using var bulkServices = CreateBulkTitleServices(database, options);
        var running = RunBulkEnrichmentAsync(database, bulk.Id, provider, options, bulkServices, bulkLog);
        await provider.Entered.Task.WaitAsync(TimeSpan.FromSeconds(20));

        // A curator's refresh rotates the revision and leaves the seeded single-title job active, with no outcome yet.
        await database.Context.Titles.Where(title => title.Id == 7)
            .ExecuteUpdateAsync(setters => setters.SetProperty(title => title.Revision, Guid.NewGuid()));
        provider.Release.TrySetResult();
        var result = await running;

        result.PhaseEnum.ShouldBe(BulkEnrichmentPhase.Completed);
        result.EnrichedCount.ShouldBe(1);
        result.FailedCount.ShouldBe(0);
        bulkLog.Exceptions.ShouldBeEmpty();
        await AssertSharedTitleEvidenceAsync(database, "Bulk provider evidence");
    }

    [Fact]
    public async Task QueueSafety_SingleEnrichmentFailureCommitsAfterBulkSnapshot_BulkStillProcessesTheTitle()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (single, bulk) = await SeedSharedEnrichmentTitleAsync(database);
        var provider = new QueueOperationGate();
        var options = Options.Create(new EnrichmentOptions());
        var bulkLog = new QueueExceptionLogger<BulkEnrichmentJobExecutor>();
        await using var bulkServices = CreateBulkTitleServices(database, options);
        var running = RunBulkEnrichmentAsync(database, bulk.Id, provider, options, bulkServices, bulkLog);
        await provider.Entered.Task.WaitAsync(TimeSpan.FromSeconds(20));

        // Every provider errors for the single-title job, which commits Failed after the bulk snapshot loaded.
        await RunSingleEnrichmentAsync(database, single.Id, null, options, providersFail: true);
        await using var read = database.CreateReadContext();
        var singleResult = (await new EnrichmentJobRepository(read, TimeProvider.System)
            .GetByIdAsync(single.Id)).ShouldNotBeNull();
        singleResult.PhaseEnum.ShouldBe(EnrichmentJobPhase.Completed);
        singleResult.Errors.ShouldHaveSingleItem().Message.ShouldBe("All metadata providers failed.");
        await AssertSharedTitleStatusAsync(database, EnrichmentStatus.Failed);
        provider.Release.TrySetResult();
        var result = await running;

        result.PhaseEnum.ShouldBe(BulkEnrichmentPhase.Completed);
        result.EnrichedCount.ShouldBe(1);
        result.SkippedCount.ShouldBe(0);
        result.FailedCount.ShouldBe(0);
        bulkLog.Exceptions.ShouldBeEmpty();
        await AssertSharedTitleEvidenceAsync(database, "Bulk provider evidence");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task QueueSafety_InteractiveOutcomeBeforeBulkContributionReload_BulkPreservesTheNewerResultOrRetriesFailure(
        bool providersFail)
    {
        await using var database = await TestDatabase.CreateAsync();
        var (single, bulk) = await SeedSharedEnrichmentTitleAsync(database);
        var options = Options.Create(new EnrichmentOptions());
        var bulkLog = new QueueExceptionLogger<BulkEnrichmentJobExecutor>();
        bool interactiveCommitted = false;
        int providerCalls = 0;
        await using var bulkServices = CreateBulkTitleServices(database, options, processorTitleReader: reader =>
            new BeforeTitleRead(reader, async () =>
            {
                if (interactiveCommitted)
                    return;

                interactiveCommitted = true;
                await AssertSharedTitleEvidenceAsync(database, "Bulk provider evidence", EnrichmentStatus.Pending);
                (await RunSingleEnrichmentAsync(database, single.Id, null, options, providersFail: providersFail))
                    .PhaseEnum.ShouldBe(EnrichmentJobPhase.Completed);
                await AssertSharedTitleStatusAsync(database, providersFail ? EnrichmentStatus.Failed : EnrichmentStatus.Completed);
            }));

        var result = await RunBulkEnrichmentAsync(database, bulk.Id, null, options, bulkServices, bulkLog,
            orchestrator: _ => new QueueEvidenceOrchestrator(null, "Bulk provider evidence", confidence: 0.3f,
                onEnrich: () => providerCalls++));

        interactiveCommitted.ShouldBeTrue();
        bulkLog.Exceptions.ShouldBeEmpty();
        providerCalls.ShouldBe(providersFail ? 2 : 1);
        result.PhaseEnum.ShouldBe(BulkEnrichmentPhase.Completed);
        result.ProcessedCount.ShouldBe(1);
        result.SkippedCount.ShouldBe(providersFail ? 0 : 1);
        result.EnrichedCount.ShouldBe(providersFail ? 1 : 0);
        result.FailedCount.ShouldBe(0);
        result.UnresolvedTitleIds.ShouldBeEmpty();
        await AssertSharedTitleEvidenceAsync(database, providersFail ? "Bulk provider evidence" : "Single provider evidence",
            providersFail ? EnrichmentStatus.LowConfidence : EnrichmentStatus.Completed);
    }

    [Theory]
    [InlineData(EnrichmentStatus.Pending)]
    [InlineData(EnrichmentStatus.None)]
    public async Task QueueSafety_HeldTitleFailedBySingleEnrichmentDuringRedeliverySelection_BulkProcessesTheTitle(
        EnrichmentStatus statusAtSelection)
    {
        await using var database = await TestDatabase.CreateAsync();
        var (single, bulk) = await SeedSharedEnrichmentTitleAsync(database);
        var holding = new QueueOperationGate();
        var options = Options.Create(new EnrichmentOptions());
        var interactive = RunSingleEnrichmentAsync(database, single.Id, holding, options, providersFail: true);
        await holding.Entered.Task.WaitAsync(TimeSpan.FromSeconds(20));
        var bulkLog = new QueueExceptionLogger<BulkEnrichmentJobExecutor>();
        await using var bulkServices = CreateBulkTitleServices(database, options);
        AssertHeldItemDeferred(await RunBulkEnrichmentAsync(database, bulk.Id, null, options, bulkServices, bulkLog));
        await database.Context.Titles.Where(title => title.Id == 7)
            .ExecuteUpdateAsync(setters => setters.SetProperty(title => title.EnrichmentStatus, statusAtSelection.ToString()));

        // The interactive failure commits as soon as the redelivered run has read its candidates.
        var processed = await RunBulkEnrichmentAsync(database, bulk.Id, null, options, bulkServices, bulkLog,
            reader => new CommitAfterFirstCandidateRead(reader, async () =>
            {
                holding.Release.TrySetResult();
                (await interactive).PhaseEnum.ShouldBe(EnrichmentJobPhase.Completed);
                await AssertSharedTitleStatusAsync(database, EnrichmentStatus.Failed);
            }));

        processed.PhaseEnum.ShouldBe(BulkEnrichmentPhase.Completed);
        processed.TotalTitles.ShouldBe(1);
        processed.ProcessedCount.ShouldBe(1);
        processed.EnrichedCount.ShouldBe(1);
        processed.FailedCount.ShouldBe(0);
        bulkLog.Exceptions.ShouldBeEmpty();
        await AssertSharedTitleEvidenceAsync(database, "Bulk provider evidence");
    }

    [Fact]
    public async Task QueueSafety_HeldTitleFailedBySingleEnrichmentBeforeRedelivery_BulkProcessesTheTitle()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (single, bulk) = await SeedSharedEnrichmentTitleAsync(database);
        var holding = new QueueOperationGate();
        var options = Options.Create(new EnrichmentOptions());
        var interactive = RunSingleEnrichmentAsync(database, single.Id, holding, options, providersFail: true);
        await holding.Entered.Task.WaitAsync(TimeSpan.FromSeconds(20));
        var bulkLog = new QueueExceptionLogger<BulkEnrichmentJobExecutor>();
        await using var bulkServices = CreateBulkTitleServices(database, options);
        AssertHeldItemDeferred(await RunBulkEnrichmentAsync(database, bulk.Id, null, options, bulkServices, bulkLog));

        holding.Release.TrySetResult();
        (await interactive).PhaseEnum.ShouldBe(EnrichmentJobPhase.Completed);
        await AssertSharedTitleStatusAsync(database, EnrichmentStatus.Failed);
        var processed = await RunBulkEnrichmentAsync(database, bulk.Id, null, options, bulkServices, bulkLog);

        processed.PhaseEnum.ShouldBe(BulkEnrichmentPhase.Completed);
        processed.TotalTitles.ShouldBe(1);
        processed.ProcessedCount.ShouldBe(1);
        processed.EnrichedCount.ShouldBe(1);
        processed.FailedCount.ShouldBe(0);
        bulkLog.Exceptions.ShouldBeEmpty();
        await AssertSharedTitleEvidenceAsync(database, "Bulk provider evidence");
    }

    [Fact]
    public async Task QueueSafety_BulkWorkerStopsRightAfterHoldingTitle_RedeliveryProcessesTheTitleAfterSingleFailure()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (single, bulk) = await SeedSharedEnrichmentTitleAsync(database);
        var holding = new QueueOperationGate();
        var options = Options.Create(new EnrichmentOptions());
        var interactive = RunSingleEnrichmentAsync(database, single.Id, holding, options, providersFail: true);
        await holding.Entered.Task.WaitAsync(TimeSpan.FromSeconds(20));
        var bulkLog = new QueueExceptionLogger<BulkEnrichmentJobExecutor>();
        await using var bulkServices = CreateBulkTitleServices(database, options);
        using var shutdown = new CancellationTokenSource();

        // The host shuts down as soon as the held item's result is processed, before any batch checkpoint.
        await Should.ThrowAsync<OperationCanceledException>(() => RunBulkEnrichmentAsync(database, bulk.Id, null,
            options, bulkServices, bulkLog, orchestrator: inner => new ShutdownAfterFirstResult(inner, shutdown),
            executionToken: shutdown.Token));
        await database.Context.Jobs.Where(job => job.Id == bulk.Id).ExecuteUpdateAsync(setters =>
            setters.SetProperty(job => job.ExecutionLeaseExpiresAtUtc, DateTimeOffset.UtcNow.AddMinutes(-1)));
        holding.Release.TrySetResult();
        (await interactive).PhaseEnum.ShouldBe(EnrichmentJobPhase.Completed);
        await AssertSharedTitleStatusAsync(database, EnrichmentStatus.Failed);
        var processed = await RunBulkEnrichmentAsync(database, bulk.Id, null, options, bulkServices, bulkLog);

        processed.PhaseEnum.ShouldBe(BulkEnrichmentPhase.Completed);
        processed.TotalTitles.ShouldBe(1);
        processed.ProcessedCount.ShouldBe(1);
        processed.EnrichedCount.ShouldBe(1);
        processed.FailedCount.ShouldBe(0);
        bulkLog.Exceptions.ShouldBeEmpty();
        await AssertSharedTitleEvidenceAsync(database, "Bulk provider evidence");
    }

    [Fact]
    public async Task QueueSafety_SingleEnrichmentDropsConnectionAndWorkerRestarts_BulkItemIsProcessedOnNextAttempt()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (single, bulk) = await SeedSharedEnrichmentTitleAsync(database);
        var holding = new QueueOperationGate();
        var options = Options.Create(new EnrichmentOptions());
        using var shutdown = new CancellationTokenSource();
        var interactive = RunSingleEnrichmentAsync(database, single.Id, holding, options, shutdown.Token);
        await holding.Entered.Task.WaitAsync(TimeSpan.FromSeconds(20));
        var bulkLog = new QueueExceptionLogger<BulkEnrichmentJobExecutor>();
        await using (var beforeRestart = CreateBulkTitleServices(database, options))
            AssertHeldItemDeferred(await RunBulkEnrichmentAsync(database, bulk.Id, null, options, beforeRestart, bulkLog));

        await Persistence.TitleEnrichmentLockTests.TerminateHolderAsync(database.ConnectionString, 7);
        await shutdown.CancelAsync();
        await Should.ThrowAsync<OperationCanceledException>(() => interactive);
        await using var afterRestart = CreateBulkTitleServices(database, options);
        var processed = await RunBulkEnrichmentAsync(database, bulk.Id, null, options, afterRestart, bulkLog);

        processed.PhaseEnum.ShouldBe(BulkEnrichmentPhase.Completed);
        processed.EnrichedCount.ShouldBe(1);
        processed.FailedCount.ShouldBe(0);
        bulkLog.Exceptions.ShouldBeEmpty();
        await AssertSharedTitleEvidenceAsync(database, "Bulk provider evidence");
        await using var read = database.CreateReadContext();
        // The interrupted single-title job keeps its claim for redelivery; it no longer holds the title.
        (await read.Jobs.SingleAsync(job => job.Id == single.Id)).Phase.ShouldBe(nameof(EnrichmentJobPhase.Enriching));
    }

    private static void AssertHeldItemDeferred(BulkEnrichmentJob job)
    {
        job.PhaseEnum.ShouldBe(BulkEnrichmentPhase.Enriching);
        job.NextAttemptAt.ShouldNotBeNull();
        job.ProcessedCount.ShouldBe(0);
        job.FailedCount.ShouldBe(0);
    }

    private static async Task<(EnrichmentJob Single, BulkEnrichmentJob Bulk)> SeedSharedEnrichmentTitleAsync(
        TestDatabase database)
    {
        database.Context.Platforms.Add(new PlatformEntity
        {
            Id = 3,
            Name = "SNES",
            Ownership = Romd.Domain.ReferenceData.ReferenceOwnership.Romd,
            BuiltInVersion = 1,
            BaseName = "SNES",
            BaseCompactLabel = "SNES",
            CanonicalKey = "snes",
            ShortName = "snes",
            CreatedAt = DateTimeOffset.UtcNow
        });
        database.Context.Titles.Add(new TitleEntity
        {
            Id = 7,
            PlatformId = 3,
            Name = "Chrono",
            NormalizedName = "chrono",
            EnrichmentStatus = nameof(EnrichmentStatus.Pending),
            CreatedAt = DateTimeOffset.UtcNow
        });
        await database.Context.SaveChangesAsync();
        database.Context.ChangeTracker.Clear();
        var single = EnrichmentJob.Create("Chrono", 7, 3, TimeProvider.System.GetUtcNow());
        var bulk = BulkEnrichmentJob.Create(3, "snes", createdAt: DateTimeOffset.UtcNow, EnrichmentScope.All);
        await new EnrichmentJobRepository(database.Context, TimeProvider.System).CommitCreationAsync(database.Context, single);
        database.Context.ChangeTracker.Clear();
        await new BulkEnrichmentJobRepository(database.Context, TimeProvider.System).CommitCreationAsync(database.Context, bulk);
        database.Context.ChangeTracker.Clear();
        return (single, bulk);
    }

    private static Task<EnrichmentJob> RunSingleEnrichmentAsync(TestDatabase database, Guid id, QueueOperationGate? gate,
        IOptions<EnrichmentOptions> options, CancellationToken executionToken = default, bool providersFail = false) =>
        RunQueueOperationAsync(database, id,
            db => new EnrichmentJobRepository(db, TimeProvider.System),
            db => new EnrichmentJobExecutor(new TitleEnrichmentPipeline(new TitleRepository(db), new TitleRepository(db), new TitleRepository(db), new PlatformRepository(db),
                new QueueEvidenceOrchestrator(gate, "Single provider evidence", providersFail), Substitute.For<IFileStorageService>(), new EfUnitOfWork(db),
                Substitute.For<IStatsNotifier>(), Substitute.For<ILibraryMaterializationService>(), options,
                NullLogger<TitleEnrichmentPipeline>.Instance, Substitute.For<Romd.Admin.Application.Artwork.IAutomaticArtworkService>(),
                Substitute.For<Romd.Admin.Application.Artwork.IArtworkCompletionStore>(), clock: TimeProvider.System,
                enrichmentLock: new TitleEnrichmentLock(db, TimeProvider.System)), TimeProvider.System), executionToken);

    private static Task<BulkEnrichmentJob> RunBulkEnrichmentAsync(TestDatabase database, Guid id, QueueOperationGate? gate,
        IOptions<EnrichmentOptions> options, ServiceProvider bulkServices, ILogger<BulkEnrichmentJobExecutor> log,
        Func<ITitleEnrichmentStatusReader, ITitleEnrichmentStatusReader>? candidates = null,
        Func<IEnrichmentOrchestrator, IEnrichmentOrchestrator>? orchestrator = null,
        CancellationToken executionToken = default) =>
        RunQueueOperationAsync(database, id,
            db => new BulkEnrichmentJobRepository(db, TimeProvider.System),
            db => new BulkEnrichmentJobExecutor(new TitleRepository(db),
                candidates?.Invoke(new TitleReadRepository(db)) ?? new TitleReadRepository(db), new PlatformRepository(db),
                orchestrator?.Invoke(new QueueEvidenceOrchestrator(gate, "Bulk provider evidence"))
                    ?? new QueueEvidenceOrchestrator(gate, "Bulk provider evidence"),
                Substitute.For<IStatsNotifier>(), options, log,
                bulkServices.GetRequiredService<Microsoft.Extensions.DependencyInjection.IServiceScopeFactory>(), clock: TimeProvider.System),
            executionToken);

    private static async Task AssertSharedTitleStatusAsync(TestDatabase database, EnrichmentStatus status)
    {
        await using var read = database.CreateReadContext();
        (await read.Titles.SingleAsync()).EnrichmentStatus.ShouldBe(status.ToString());
    }

    private static async Task AssertSharedTitleEvidenceAsync(TestDatabase database, string description,
        EnrichmentStatus expectedStatus = EnrichmentStatus.Completed)
    {
        await using var read = database.CreateReadContext();
        var evidence = await read.TitleMetadataLayers.SingleAsync();
        evidence.SourceId.ShouldBe("igdb");
        evidence.ToDomain().GetPayload()!.Description.ShouldBe(description);
        (await read.Titles.SingleAsync()).EnrichmentStatus.ShouldBe(expectedStatus.ToString());
    }

    // Run production executors/operations with separate persisted identities, claim/checkpoint
    // contexts and the production mutation fence. Transport scheduling is intentionally excluded.
    private static async Task<TJob> RunQueueOperationAsync<TJob>(TestDatabase database, Guid id,
        Func<RomdDbContext, IJobRepository<TJob>> repository,
        Func<RomdDbContext, IJobExecutor<TJob>> executor, CancellationToken executionToken = default) where TJob : DirectLifecycleJob
    {
        await using var claimDb = database.CreateReadContext();
        await using var operationDb = database.CreateReadContext();
        var claims = new ClaimedJobRepository<TJob, IJobRepository<TJob>>(
            repository(claimDb), claimDb, TimeProvider.System, new JobExecutionClaimOptions());
        var claim = await claims.TryClaimExecutionAsync(id, $"queue-safety-{id}");
        claim.ShouldNotBeNull();
        var job = claim.Job;
        using var fence = JobExecutionFenceScope.Enter(id, claim.FenceToken, TimeProvider.System);
        var guard = new JobExecutionMutationGuard(operationDb, new EfUnitOfWork(operationDb),
            TimeProvider.System, new JobExecutionClaimOptions());
        var context = new JobContext(null, async ct =>
        {
            (await claims.TryUpdateClaimedAsync(job, claim.FenceToken, ct)).ShouldBeTrue();
        }, executionToken, ownedMutationDelegate: (mutation, ct) =>
            guard.ExecuteAsync(id, claim.FenceToken, mutation, ct));
        var operation = executor(operationDb);
        try
        {
            await operation.ExecuteAsync(job, context);
            if (context.DeferredUntil is not null)
            {
                // Stand in for the scheduler: the deferred job is due again as soon as the test runs it.
                (await claims.TryDeferClaimedAsync(job, claim.FenceToken, DateTimeOffset.UtcNow)).ShouldBeTrue();
                return job;
            }
            if (job is MaterializationJob publication &&
                await repository(claimDb).GetByIdAsync(job.Id) is MaterializationJob settled &&
                publication.AdoptPublication(settled))
                return job;
            job.Complete(completedAt: DateTimeOffset.UtcNow);
        }
        catch (JobExecutionOwnershipLostException) { throw; }
        // Host shutdown preserves the claim for redelivery, as the runner does.
        catch (OperationCanceledException) when (executionToken.IsCancellationRequested) { throw; }
        catch (Exception exception) when (operation is IResumableJobExecutor<TJob>)
        {
            // Match the runner's persisted attempt outcome. Return it for assertions instead
            // of rethrowing to Hangfire; redelivery/resume is outside this operation test.
            job.RecordError("attempt", exception.Message, occurredAt: DateTimeOffset.UtcNow);
        }
        catch (Exception exception) { job.Fail(exception.Message, failedAt: DateTimeOffset.UtcNow); }
        await context.CheckpointAsync();
        return job;
    }

    private sealed class QueueOperationExecutor<TJob>(Func<TJob, JobContext, Task> execute) : IResumableJobExecutor<TJob>
        where TJob : Job
    {
        public Task ExecuteAsync(TJob job, JobContext context) => execute(job, context);
    }

    private sealed class QueueOperationGate
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public async Task WaitAsync(CancellationToken ct)
        {
            Entered.TrySetResult();
            await Release.Task.WaitAsync(TimeSpan.FromSeconds(20), ct);
        }
    }

    private static void AssertQueueUniqueConflict(IEnumerable<Exception> exceptions, bool overlap, string constraint)
    {
        var errors = exceptions.Select(e => e.GetBaseException()).ToArray();
        if (overlap)
            errors.OfType<PostgresException>().ShouldContain(e =>
                e.SqlState == PostgresErrorCodes.UniqueViolation && e.ConstraintName == constraint);
        else
            errors.ShouldBeEmpty();
    }

    private sealed class QueueExceptionLogger<T> : ILogger<T>
    {
        public ConcurrentBag<Exception> Exceptions { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            if (exception is not null)
                Exceptions.Add(exception);
        }
    }

    private sealed class BeforeTitleRead(ITitleAggregateReader inner, Func<Task> beforeRead) : ITitleAggregateReader
    {
        public async Task<Title?> GetAggregateAsync(int titleId, CancellationToken cancellationToken = default)
        {
            await beforeRead();
            return await inner.GetAggregateAsync(titleId, cancellationToken);
        }
    }

    /// <summary>Runs <paramref name="afterRead" /> once, right after the first bulk candidate read returns.</summary>
    private sealed class CommitAfterFirstCandidateRead(ITitleEnrichmentStatusReader inner, Func<Task> afterRead)
        : ITitleEnrichmentStatusReader
    {
        private bool _read;

        public async Task<IReadOnlyList<EnrichmentCandidate>> GetCandidatesAsync(int platformId, EnrichmentScope scope,
            IReadOnlyCollection<int> heldTitleIds, CancellationToken cancellationToken = default) =>
            await AfterReadAsync(await inner.GetCandidatesAsync(platformId, scope, heldTitleIds, cancellationToken));

        public Task<TitleEnrichmentStats> GetStatsAsync(CancellationToken cancellationToken = default) =>
            inner.GetStatsAsync(cancellationToken);

        private async Task<IReadOnlyList<EnrichmentCandidate>> AfterReadAsync(IReadOnlyList<EnrichmentCandidate> read)
        {
            if (!_read)
            {
                _read = true;
                await afterRead();
            }
            return read;
        }
    }

    /// <summary>Shuts the host down when the run asks for the next result after the first one was processed.</summary>
    private sealed class ShutdownAfterFirstResult(IEnrichmentOrchestrator inner, CancellationTokenSource shutdown)
        : IEnrichmentOrchestrator
    {
        public Task<OrchestrationResult> EnrichTitleAsync(Title title, Platform platform,
            CancellationToken cancellationToken = default) => inner.EnrichTitleAsync(title, platform, cancellationToken);

        public async IAsyncEnumerable<(int TitleId, OrchestrationResult Result)> EnrichStreamAsync(
            IAsyncEnumerable<(Title Title, Platform Platform)> titles,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            await foreach (var result in inner.EnrichStreamAsync(titles, cancellationToken))
            {
                yield return result;
                await shutdown.CancelAsync();
                cancellationToken.ThrowIfCancellationRequested();
            }
        }
    }

    private sealed class QueueEvidenceOrchestrator(QueueOperationGate? gate, string description,
        bool providersFail = false, float confidence = 1, Action? onEnrich = null) : IEnrichmentOrchestrator
    {
        public async Task<OrchestrationResult> EnrichTitleAsync(Title title, Platform platform,
            CancellationToken cancellationToken = default)
        {
            onEnrich?.Invoke();
            if (gate is not null)
                await gate.WaitAsync(cancellationToken);
            if (providersFail)
                return OrchestrationResult.Failed;
            title.StoreProviderLayer("igdb", MetadataSourceType.Provider,
                new TitleMetadataPayload { Description = description }, updatedAt: DateTimeOffset.UnixEpoch);
            return OrchestrationResult.Found(confidence);
        }
        public async IAsyncEnumerable<(int TitleId, OrchestrationResult Result)> EnrichStreamAsync(
            IAsyncEnumerable<(Title Title, Platform Platform)> titles,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            await foreach (var (title, platform) in titles.WithCancellation(cancellationToken))
                yield return (title.Id, await EnrichTitleAsync(title, platform, cancellationToken));
        }
    }
}
