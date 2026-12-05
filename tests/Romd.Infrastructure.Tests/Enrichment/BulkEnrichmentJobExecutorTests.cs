using System.Runtime.CompilerServices;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using NSubstitute;
using Romd.Admin.Application.Artwork;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Configuration;
using Romd.Admin.Application.Dashboard;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.MetadataProviders;
using Romd.Admin.Application.Source.Platform;
using Romd.Admin.Application.Storage.Files;
using Romd.Admin.Application.Titles;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Admin.Application.Titles.ReadModels;
using Romd.Domain.Catalog;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Platform;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Tests.Enrichment.Helpers;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Enrichment;

public class BulkEnrichmentJobExecutorTests : IDisposable
{
    private readonly List<ServiceProvider> _services = [];

    public void Dispose()
    {
        foreach (var services in _services)
            services.Dispose();
    }

    private readonly IFileStorageService _fileStorage = Substitute.For<IFileStorageService>();
    private readonly IJobNotifier _notifier = Substitute.For<IJobNotifier>();
    private readonly IStatsNotifier _statsNotifier = Substitute.For<IStatsNotifier>();

    private readonly EnrichmentOptions _options = new()
    {
        PersistenceBatchSize = 3,
        MinimumAutoEnrichConfidence = 0.6f
    };

    private readonly ILibraryMaterializationService _materializationService = Substitute.For<ILibraryMaterializationService>();
    private readonly IEnrichmentOrchestrator _orchestrator = Substitute.For<IEnrichmentOrchestrator>();
    private readonly IPlatformRepository _platformRepo = Substitute.For<IPlatformRepository>();
    private readonly ITitleMetadataStore _titleRepo = Substitute.For<ITitleMetadataStore>();
    private readonly ITitleAggregateReader _titleRepoAggregates = Substitute.For<ITitleAggregateReader>();
    private readonly ITitleRowLock _titleLock = Substitute.For<ITitleRowLock>();
    private readonly ITitleEnrichmentStatusReader _enrichmentStatus = Substitute.For<ITitleEnrichmentStatusReader>();

    /// <summary>Selection read models for the given titles; owned IDs carry local payload.</summary>
    private static IReadOnlyList<EnrichmentCandidate> Candidates(IEnumerable<Title> titles, params int[] ownedIds) =>
        titles.Select(title => new EnrichmentCandidate(title.Id, title.Name, ownedIds.Contains(title.Id))).ToList();

    /// <summary>Selects regular candidates and the held titles, whatever their status, from the titles' live state.</summary>
    private void SelectCandidatesLikeTheDatabase(IReadOnlyList<Title> titles) =>
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(),
                Arg.Any<CancellationToken>())
            .Returns(call => titles
                .Where(title => title.EnrichmentStatus is EnrichmentStatus.None or EnrichmentStatus.Pending or EnrichmentStatus.LowConfidence
                    || call.ArgAt<IReadOnlyCollection<int>>(2).Contains(title.Id))
                .Select(title => new EnrichmentCandidate(title.Id, title.Name, false, title.LastEnrichedAt,
                    title.EnrichmentStatus == EnrichmentStatus.Failed))
                .ToList());

    private readonly IAutomaticArtworkService _artwork = Substitute.For<IAutomaticArtworkService>();

    private BulkEnrichmentJobExecutor CreateExecutor(
        ITitleAggregateReader? aggregates = null, ITitleMetadataStore? metadata = null,
        IAutomaticArtworkService? artwork = null, ITitleEnrichmentLock? enrichmentLock = null)
    {
        var services = new ServiceCollection()
            .AddScoped(_ => new BulkEnrichmentTitleProcessor(
                aggregates ?? _titleRepoAggregates, metadata ?? _titleRepo, _titleLock,
                enrichmentLock ?? new UncontendedTitleEnrichmentLock(),
                Substitute.For<IEnrichmentJobRepository>(), _platformRepo,
                _fileStorage, Substitute.For<IUnitOfWork>(), _notifier, _materializationService, Options.Create(_options),
                NullLogger<BulkEnrichmentTitleProcessor>.Instance, artwork ?? _artwork, clock: TimeProvider.System))
            .BuildServiceProvider();
        _services.Add(services);
        return new BulkEnrichmentJobExecutor(
            aggregates ?? _titleRepoAggregates, _enrichmentStatus, _platformRepo, _orchestrator,
            _statsNotifier, Options.Create(_options), NullLogger<BulkEnrichmentJobExecutor>.Instance,
            services.GetRequiredService<IServiceScopeFactory>(), clock: TimeProvider.System);
    }

    private static Platform CreatePlatform(int id = 10) =>
        Platform.Rehydrate(id, "Super Nintendo", "snes", "Nintendo", DateTimeOffset.UtcNow);

    private static Title CreateTitle(int id, string name, EnrichmentStatus status = EnrichmentStatus.None)
    {
        return Title.Rehydrate(
            id, 10, name,
            name.ToLowerInvariant(),
            null, null, null, null,
            null, null, null,
            status, null,
            DateTimeOffset.UtcNow);
    }

    private static BulkEnrichmentJob CreateJob(int platformId = 10)
    {
        var job = BulkEnrichmentJob.Create(platformId, "SNES", createdAt: DateTimeOffset.UtcNow);
        job.Start("hangfire-123", startedAt: DateTimeOffset.UtcNow);
        return job;
    }

    private static JobContext CreateJobContext(CancellationToken ct = default) =>
        new(null, _ => Task.CompletedTask, ct);

    private void SetupStreamOrchestrator(
        Func<List<(Title, Platform)>, Dictionary<int, OrchestrationResult>> resultFactory)
    {
        _orchestrator.EnrichStreamAsync(
                Arg.Any<IAsyncEnumerable<(Title, Platform)>>(),
                Arg.Any<CancellationToken>())
            .Returns(callInfo =>
            {
                var stream = callInfo.ArgAt<IAsyncEnumerable<(Title, Platform)>>(0);
                return ConsumeAndReturn(stream, resultFactory);
            });
    }

    private void SetupStreamOrchestratorDefault(OrchestrationResult defaultResult)
    {
        SetupStreamOrchestrator(items =>
            items.ToDictionary(b => b.Item1.Id, _ => defaultResult));
    }

    private static async IAsyncEnumerable<(int TitleId, OrchestrationResult Result)> ConsumeAndReturn(
        IAsyncEnumerable<(Title, Platform)> stream,
        Func<List<(Title, Platform)>, Dictionary<int, OrchestrationResult>> resultFactory)
    {
        var items = new List<(Title, Platform)>();
        await foreach (var pair in stream)
        {
            items.Add(pair);
        }

        var results = resultFactory(items);
        foreach ((int titleId, var result) in results)
        {
            yield return (titleId, result);
        }
    }

    [Fact]
    public async Task ExecuteAsync_OwnedTitlesProcessedFirst()
    {
        var platform = CreatePlatform();
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(platform);

        var titleA = CreateTitle(1, "Alpha");
        var titleB = CreateTitle(2, "Beta");
        var titleC = CreateTitle(3, "Charlie");

        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns(Candidates([titleA, titleB, titleC], 2, 3));

        // Return full aggregates on GetAggregateAsync
        _titleRepoAggregates.GetAggregateAsync(1, Arg.Any<CancellationToken>()).Returns(CreateTitle(1, "Alpha"));
        _titleRepoAggregates.GetAggregateAsync(2, Arg.Any<CancellationToken>()).Returns(CreateTitle(2, "Beta"));
        _titleRepoAggregates.GetAggregateAsync(3, Arg.Any<CancellationToken>()).Returns(CreateTitle(3, "Charlie"));

        SetupStreamOrchestratorDefault(OrchestrationResult.NotFound);

        var job = CreateJob();
        var executor = CreateExecutor();
        await executor.ExecuteAsync(job, CreateJobContext());

        // Verify owned titles (B, C) were processed before non-owned (A)
        // by checking the call order
        var calls = _titleRepoAggregates.ReceivedCalls()
            .Where(c => c.GetMethodInfo().Name == nameof(ITitleAggregateReader.GetAggregateAsync))
            .Select(c => (int)c.GetArguments()[0]!)
            .ToList();

        // Owned titles (2, 3) should come before non-owned (1)
        int indexOfTitle1 = calls.IndexOf(1);
        int indexOfTitle2 = calls.IndexOf(2);
        int indexOfTitle3 = calls.IndexOf(3);

        indexOfTitle2.ShouldBeLessThan(indexOfTitle1);
        indexOfTitle3.ShouldBeLessThan(indexOfTitle1);

        // Nothing enriched (all NotFound) → no storage broadcast.
        await _statsNotifier.DidNotReceive().NotifyStorageChangedAsync(Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task ExecuteAsync_SkipsAlreadyEnrichedTitles()
    {
        var platform = CreatePlatform();
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(platform);

        var titleA = CreateTitle(1, "Alpha");
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns(Candidates([titleA]));

        // Simulate race condition: title already completed by another job
        var completedTitle = CreateTitle(1, "Alpha", EnrichmentStatus.Completed);
        _titleRepoAggregates.GetAggregateAsync(1, Arg.Any<CancellationToken>()).Returns(completedTitle);

        // Orchestrator should not be called since the title is skipped
        SetupStreamOrchestratorDefault(OrchestrationResult.NotFound);

        var job = CreateJob();
        var executor = CreateExecutor();
        await executor.ExecuteAsync(job, CreateJobContext());

        // Orchestrator was called but the stream yielded no titles (all filtered out)
        // Verify no titles were actually enriched
        await _orchestrator.DidNotReceive()
            .EnrichTitleAsync(Arg.Any<Title>(), Arg.Any<Platform>(), Arg.Any<CancellationToken>());

        job.SkippedCount.ShouldBe(1);
        job.ProcessedCount.ShouldBe(1);
    }

    [Fact]
    public async Task ExecuteAsync_CheckpointsAtConfiguredFrequency()
    {
        var platform = CreatePlatform();
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(platform);

        // Create 5 titles, batch size = 3
        var titles = Enumerable.Range(1, 5)
            .Select(i => CreateTitle(i, $"Title{i}"))
            .ToList();
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns(Candidates(titles));

        foreach (var t in titles)
        {
            _titleRepoAggregates.GetAggregateAsync(t.Id, Arg.Any<CancellationToken>())
                .Returns(CreateTitle(t.Id, t.Name));
        }

        SetupStreamOrchestratorDefault(OrchestrationResult.NotFound);

        int checkpointCount = 0;
        var context = new JobContext(null, _ =>
        {
            checkpointCount++;
            return Task.CompletedTask;
        }, CancellationToken.None);

        var job = CreateJob();
        var executor = CreateExecutor();
        await executor.ExecuteAsync(job, context);

        // Initial checkpoint (SetTotalTitles) + final checkpoint
        // With BatchSize=10 and PersistenceBatchSize=3, all 5 titles fit in 1 batch (chunk of 5)
        // After processing 5 titles: 5 >= 3 → checkpoint, then final checkpoint for remaining 0
        // Actually: processedSinceCheckpoint = 5 >= 3 → checkpoint, then processedSinceCheckpoint=0 → no final
        // Total: initial + after-chunk = 2
        checkpointCount.ShouldBeGreaterThanOrEqualTo(2);
    }

    [Fact]
    public async Task ExecuteAsync_NotifiesForEnrichedTitles()
    {
        bool insideOwnedMutation = false;
        _titleRepo.ApplyEnrichmentStagedAsync(Arg.Any<Title>(), Arg.Any<CancellationToken>())
            .Returns(_ =>
            {
                insideOwnedMutation.ShouldBeTrue();
                return Task.CompletedTask;
            });
        _materializationService.FlagAffectedLibrariesAsync(Arg.Any<int?>(), Arg.Any<CancellationToken>())
            .Returns(_ =>
            {
                insideOwnedMutation.ShouldBeTrue();
                return Task.CompletedTask;
            });
        var platform = CreatePlatform();
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(platform);

        var titleA = CreateTitle(1, "Alpha");
        var titleB = CreateTitle(2, "Beta");
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns(Candidates([titleA, titleB]));

        _titleRepoAggregates.GetAggregateAsync(1, Arg.Any<CancellationToken>()).Returns(CreateTitle(1, "Alpha"));
        _titleRepoAggregates.GetAggregateAsync(2, Arg.Any<CancellationToken>()).Returns(CreateTitle(2, "Beta"));

        // Title A enriched, Title B not found
        SetupStreamOrchestrator(items =>
        {
            var results = new Dictionary<int, OrchestrationResult>();
            foreach (var (title, _) in items)
            {
                results[title.Id] = title.Id == 1
                    ? OrchestrationResult.Found(0.9f)
                    : OrchestrationResult.NotFound;
            }

            return results;
        });

        var job = CreateJob();
        var executor = CreateExecutor();
        var context = new JobContext(
            null,
            _ => Task.CompletedTask,
            CancellationToken.None,
            ownedMutationDelegate: async (mutation, mutationCt) =>
            {
                insideOwnedMutation = true;
                try
                {
                    await mutation(mutationCt);
                }
                finally
                {
                    insideOwnedMutation = false;
                }
            });
        await executor.ExecuteAsync(job, context);

        // Notified for enriched title only
        await _notifier.Received(1).NotifyTitleEnrichedAsync(
            1, 10, Arg.Any<int?>(), Arg.Any<CancellationToken>());
        await _notifier.DidNotReceive().NotifyTitleEnrichedAsync(
            2, Arg.Any<int>(), Arg.Any<int?>(), Arg.Any<CancellationToken>());

        // Storage stats refreshed once for the whole job since media may have changed.
        await _statsNotifier.Received(1).NotifyStorageChangedAsync(Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task ExecuteAsync_SetsLowConfidenceWhenBelowThreshold()
    {
        var platform = CreatePlatform();
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(platform);

        var titleA = CreateTitle(1, "Alpha");
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns(Candidates([titleA]));

        _titleRepoAggregates.GetAggregateAsync(1, Arg.Any<CancellationToken>()).Returns(CreateTitle(1, "Alpha"));

        // Confidence 0.3 is below MinimumAutoEnrichConfidence of 0.6
        SetupStreamOrchestratorDefault(OrchestrationResult.Found(0.3f));

        var job = CreateJob();
        var executor = CreateExecutor();
        await executor.ExecuteAsync(job, CreateJobContext());

        // Title should be saved with LowConfidence status
        await _titleRepo.Received(1).UpdateMaterializedMetadataStagedAsync(
            Arg.Is<Title>(t => t.EnrichmentStatus == EnrichmentStatus.LowConfidence),
            Arg.Any<CancellationToken>());

        job.EnrichedCount.ShouldBe(1);
    }

    [Fact]
    public async Task ExecuteAsync_AllProvidersErrored_RecordsFailed()
    {
        var platform = CreatePlatform();
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(platform);

        var titleA = CreateTitle(1, "Alpha");
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns(Candidates([titleA]));

        _titleRepoAggregates.GetAggregateAsync(1, Arg.Any<CancellationToken>()).Returns(CreateTitle(1, "Alpha"));

        SetupStreamOrchestratorDefault(OrchestrationResult.Failed);

        var job = CreateJob();
        var executor = CreateExecutor();
        await executor.ExecuteAsync(job, CreateJobContext());

        // Title should be saved with Failed status
        await _titleRepo.Received(1).ApplyEnrichmentStagedAsync(
            Arg.Is<Title>(t => t.EnrichmentStatus == EnrichmentStatus.Failed),
            Arg.Any<CancellationToken>());

        job.FailedCount.ShouldBe(1);
    }

    [Fact]
    public async Task ExecuteAsync_UsesStreamOrchestration()
    {
        var platform = CreatePlatform();
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(platform);

        var titles = Enumerable.Range(1, 3)
            .Select(i => CreateTitle(i, $"Title{i}"))
            .ToList();
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns(Candidates(titles));

        foreach (var t in titles)
        {
            _titleRepoAggregates.GetAggregateAsync(t.Id, Arg.Any<CancellationToken>())
                .Returns(CreateTitle(t.Id, t.Name));
        }

        SetupStreamOrchestratorDefault(OrchestrationResult.Found(0.9f));

        var job = CreateJob();
        var executor = CreateExecutor();
        await executor.ExecuteAsync(job, CreateJobContext());

        // Verify EnrichStreamAsync was called (not EnrichTitleAsync)
        _orchestrator.Received(1).EnrichStreamAsync(
            Arg.Any<IAsyncEnumerable<(Title, Platform)>>(),
            Arg.Any<CancellationToken>());

        // EnrichTitleAsync should NOT have been called
        await _orchestrator.DidNotReceive()
            .EnrichTitleAsync(Arg.Any<Title>(), Arg.Any<Platform>(), Arg.Any<CancellationToken>());

        job.EnrichedCount.ShouldBe(3);
    }

    [Fact]
    public async Task ExecuteAsync_CrashBeforeCheckpoint_RedeliverySkipsTitleWithLibraryAlreadyInvalidated()
    {
        var platform = CreatePlatform();
        var title = CreateTitle(1, "Alpha");
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(platform);
        _enrichmentStatus.GetCandidatesAsync(
                10,
                Arg.Any<EnrichmentScope>(),
                Arg.Any<IReadOnlyCollection<int>>(),
                Arg.Any<CancellationToken>())
            .Returns(Candidates([title]));
        _titleRepoAggregates.GetAggregateAsync(1, Arg.Any<CancellationToken>()).Returns(title);
        _orchestrator.EnrichStreamAsync(
                Arg.Any<IAsyncEnumerable<(Title, Platform)>>(),
                Arg.Any<CancellationToken>())
            .Returns(call => EnrichEveryYieldedTitle(
                call.ArgAt<IAsyncEnumerable<(Title, Platform)>>(0)));
        var executor = CreateExecutor();
        var job = CreateJob();
        int checkpoint = 0;
        var crashingContext = new JobContext(
            null,
            _ => ++checkpoint == 1
                ? Task.CompletedTask
                : Task.FromException(new InvalidOperationException("crash before checkpoint")),
            CancellationToken.None,
            ownedMutationDelegate: (mutation, mutationCt) => mutation(mutationCt));

        await Should.ThrowAsync<InvalidOperationException>(() =>
            executor.ExecuteAsync(job, crashingContext));

        title.EnrichmentStatus.ShouldBe(EnrichmentStatus.Completed);
        await _materializationService.Received(1)
            .FlagAffectedLibrariesAsync(10, Arg.Any<CancellationToken>());

        var redelivery = CreateJob();
        await executor.ExecuteAsync(redelivery, CreateJobContext());

        redelivery.SkippedCount.ShouldBe(1);
        await _materializationService.Received(1)
            .FlagAffectedLibrariesAsync(10, Arg.Any<CancellationToken>());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExecuteAsync_ProcessedWindows_ReleaseAggregatesIncludingPersistenceFailures(bool failPersistence)
    {
        const int windowSize = EnrichmentOrchestrator.StreamWindowSize;
        const int titleCount = windowSize * 3 + 1;
        var references = new Dictionary<int, WeakReference<Title>>();
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(CreatePlatform());
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns(Enumerable.Range(1, titleCount)
                .Select(id => new EnrichmentCandidate(id, $"Title{id:D4}", false)).ToList());
        int checkedWindows = 0;
        _orchestrator.EnrichStreamAsync(Arg.Any<IAsyncEnumerable<(Title, Platform)>>(), Arg.Any<CancellationToken>())
            .Returns(call => WindowedResults(call.ArgAt<IAsyncEnumerable<(Title, Platform)>>(0),
                _ => OrchestrationResult.NotFound, window =>
                {
                    if (window == 0)
                        return;
                    AssertPreviousWindowsCollected(references, window * windowSize);
                    checkedWindows++;
                }));

        var job = CreateJob();
        // These fakes do not retain returned or received aggregates in mock call history.
        await CreateExecutor(new TransientTitleReader(references), new TransientMetadataStore(failPersistence),
            new TransientArtwork()).ExecuteAsync(job, CreateJobContext());

        checkedWindows.ShouldBe(3);
        job.FailedCount.ShouldBe(failPersistence ? titleCount / 2 : 0);
        job.ProcessedCount.ShouldBe(titleCount);
        job.NotFoundCount.ShouldBe(failPersistence ? titleCount - titleCount / 2 : titleCount);
        job.EnrichedCount.ShouldBe(0);
    }

    [Fact]
    public async Task ExecuteAsync_StaleSnapshotFollowUpReadFails_RecordsTheOriginalConflict()
    {
        var title = CreateTitle(1, "Alpha");
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(CreatePlatform());
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns(Candidates([title]));
        _titleRepoAggregates.GetAggregateAsync(1, Arg.Any<CancellationToken>())
            .Returns(_ => title, _ => throw new IOException("Follow-up read failed"));
        var conflict = new PersistenceConflictException(new InvalidOperationException("Revision changed"));
        _titleRepo.ApplyEnrichmentStagedAsync(Arg.Any<Title>(), Arg.Any<CancellationToken>())
            .Returns(Task.FromException(conflict));
        SetupStreamOrchestratorDefault(OrchestrationResult.NotFound);
        var job = CreateJob();

        await CreateExecutor().ExecuteAsync(job, CreateJobContext());

        job.FailedCount.ShouldBe(1);
        job.Errors.ShouldHaveSingleItem().Message.ShouldBe(conflict.Message);
    }

    [Fact]
    public async Task ExecuteAsync_HeldItemDefersTheRun_NextAttemptSendsOnlyUnresolvedTitlesWithinTheTotal()
    {
        var resolvedFirst = CreateTitle(1, "Alpha");
        var held = CreateTitle(2, "Beta");
        Title[] titles = [resolvedFirst, held];
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(CreatePlatform());
        // Selection still returns a title this run marked LowConfidence, as the database does.
        SelectCandidatesLikeTheDatabase(titles);
        _titleRepoAggregates.GetAggregateAsync(Arg.Any<int>(), Arg.Any<CancellationToken>())
            .Returns(call => titles.Single(title => title.Id == call.ArgAt<int>(0)));
        var sent = new List<int>();
        SetupStreamOrchestrator(items =>
        {
            sent.AddRange(items.Select(item => item.Item1.Id));
            return items.ToDictionary(item => item.Item1.Id, _ => OrchestrationResult.Found(0.3f));
        });
        var enrichmentLock = new SingleHeldTitleEnrichmentLock(held.Id);
        var executor = CreateExecutor(enrichmentLock: enrichmentLock);
        var job = CreateJob();

        var firstAttempt = CreateJobContext();
        await executor.ExecuteAsync(job, firstAttempt);
        firstAttempt.DeferredUntil.ShouldNotBeNull();
        resolvedFirst.EnrichmentStatus.ShouldBe(EnrichmentStatus.LowConfidence);
        job.ProcessedCount.ShouldBe(1);
        job.UnresolvedTitleIds.ShouldBe([held.Id]);

        enrichmentLock.Release();
        var secondAttempt = CreateJobContext();
        await executor.ExecuteAsync(job, secondAttempt);

        secondAttempt.DeferredUntil.ShouldBeNull();
        sent.ShouldBe([1, 2, 2, 2]);
        job.UnresolvedTitleIds.ShouldBeEmpty();
        job.TotalTitles.ShouldBe(2);
        job.ProcessedCount.ShouldBe(2);
        job.EnrichedCount.ShouldBe(2);
    }

    [Fact]
    public async Task ExecuteAsync_HeldItemThenArtworkDeferral_NextAttemptSendsBothAfterInteractiveFailures()
    {
        var held = CreateTitle(1, "Alpha");
        var deferring = CreateTitle(2, "Beta");
        Title[] titles = [held, deferring];
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(CreatePlatform());
        SelectCandidatesLikeTheDatabase(titles);
        _titleRepoAggregates.GetAggregateAsync(Arg.Any<int>(), Arg.Any<CancellationToken>())
            .Returns(call => titles.Single(title => title.Id == call.ArgAt<int>(0)));
        var sent = new List<int>();
        SetupStreamOrchestrator(items =>
        {
            sent.AddRange(items.Select(item => item.Item1.Id));
            return items.ToDictionary(item => item.Item1.Id, _ => OrchestrationResult.Found(0.3f));
        });
        bool deferArtwork = true;
        _artwork.FillAsync(Arg.Any<Title>(), Arg.Any<Platform>(), Arg.Any<JobContext>(),
                Arg.Any<CancellationToken>(), Arg.Any<IReadOnlyList<ProviderArtworkResult>?>())
            .Returns(call =>
            {
                if (deferArtwork && call.ArgAt<Title>(0).Id == deferring.Id)
                    call.ArgAt<JobContext>(2).RequestDeferral(DateTimeOffset.UtcNow.AddMinutes(1));
                return Task.CompletedTask;
            });
        var enrichmentLock = new SingleHeldTitleEnrichmentLock(held.Id);
        var executor = CreateExecutor(enrichmentLock: enrichmentLock);
        var job = CreateJob();

        var firstAttempt = CreateJobContext();
        await executor.ExecuteAsync(job, firstAttempt);
        firstAttempt.DeferredUntil.ShouldNotBeNull();
        job.UnresolvedTitleIds.ShouldBe([held.Id, deferring.Id]);

        var interactiveAt = job.StartedAt.ShouldNotBeNull().AddSeconds(1);
        held.MarkEnrichmentFailed(interactiveAt);
        deferring.MarkEnrichmentFailed(interactiveAt);
        enrichmentLock.Release();
        deferArtwork = false;
        sent.Clear();
        var secondAttempt = CreateJobContext();
        await executor.ExecuteAsync(job, secondAttempt);

        secondAttempt.DeferredUntil.ShouldBeNull();
        sent.ShouldBe([1, 2]);
        held.EnrichmentStatus.ShouldBe(EnrichmentStatus.LowConfidence);
        job.UnresolvedTitleIds.ShouldBeEmpty();
        job.TotalTitles.ShouldBe(2);
        job.ProcessedCount.ShouldBe(2);
        job.EnrichedCount.ShouldBe(2);
        job.FailedCount.ShouldBe(0);
    }

    [Fact]
    public async Task ExecuteAsync_HeldTitleGetsNewerResultFromSingleTitleJob_NextAttemptReleasesItWithoutSending()
    {
        var held = CreateTitle(1, "Alpha");
        Title[] titles = [held];
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(CreatePlatform());
        SelectCandidatesLikeTheDatabase(titles);
        _titleRepoAggregates.GetAggregateAsync(Arg.Any<int>(), Arg.Any<CancellationToken>())
            .Returns(call => titles.Single(title => title.Id == call.ArgAt<int>(0)));
        var sent = new List<int>();
        SetupStreamOrchestrator(items =>
        {
            sent.AddRange(items.Select(item => item.Item1.Id));
            return items.ToDictionary(item => item.Item1.Id, _ => OrchestrationResult.Found(0.3f));
        });
        var enrichmentLock = new SingleHeldTitleEnrichmentLock(held.Id);
        var executor = CreateExecutor(enrichmentLock: enrichmentLock);
        var job = CreateJob();

        var firstAttempt = CreateJobContext();
        await executor.ExecuteAsync(job, firstAttempt);
        firstAttempt.DeferredUntil.ShouldNotBeNull();
        job.UnresolvedTitleIds.ShouldBe([held.Id]);

        // The single-title job holding the title commits a LowConfidence result after the run started.
        held.MarkEnrichmentLowConfidence(DateTimeOffset.UtcNow);
        enrichmentLock.Release();
        sent.Clear();
        var secondAttempt = CreateJobContext();
        await executor.ExecuteAsync(job, secondAttempt);

        secondAttempt.DeferredUntil.ShouldBeNull();
        sent.ShouldBeEmpty();
        job.UnresolvedTitleIds.ShouldBeEmpty();
        job.TotalTitles.ShouldBe(0);
        job.ProcessedCount.ShouldBe(0);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExecuteAsync_HeldTitleChangesAfterCandidateRead_RetriesOnlyTheFailedAttempt(bool interactiveFailed)
    {
        var held = CreateTitle(1, "Alpha");
        var job = CreateJob();
        job.HoldUnresolved([held.Id]);
        var committedAt = job.StartedAt.ShouldNotBeNull().AddTicks(1);
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(CreatePlatform());
        SelectCandidatesLikeTheDatabase([held]);
        _titleRepoAggregates.GetAggregateAsync(held.Id, Arg.Any<CancellationToken>()).Returns(_ =>
        {
            if (interactiveFailed)
                held.MarkEnrichmentFailed(committedAt);
            else
                held.MarkEnrichmentLowConfidence(committedAt);
            return held;
        });
        SetupStreamOrchestratorDefault(OrchestrationResult.NotFound);

        await CreateExecutor().ExecuteAsync(job, CreateJobContext());

        held.EnrichmentStatus.ShouldBe(interactiveFailed ? EnrichmentStatus.NotFound : EnrichmentStatus.LowConfidence);
        job.NotFoundCount.ShouldBe(interactiveFailed ? 1 : 0);
        job.SkippedCount.ShouldBe(interactiveFailed ? 0 : 1);
        job.UnresolvedTitleIds.ShouldBeEmpty();
    }

    [Fact]
    public async Task ExecuteAsync_ReplacementMedia_UsesOriginalSnapshotAfterReload()
    {
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(CreatePlatform());
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns([new EnrichmentCandidate(1, "Alpha", false)]);
        var original = CreateTitle(1, "Alpha");
        original.AddMedia(TitleMedia.CreateNew(1, MediaType.Cover, 11, "provider", "image/png", createdAt: DateTimeOffset.UnixEpoch));
        original.AddMedia(TitleMedia.CreateNew(1, MediaType.Logo, 12, "provider", "image/png", createdAt: DateTimeOffset.UnixEpoch));
        var reloaded = CreateTitle(1, "Alpha");
        reloaded.AddMedia(TitleMedia.CreateNew(1, MediaType.Cover, 13, "provider", "image/png", createdAt: DateTimeOffset.UnixEpoch));
        reloaded.AddMedia(TitleMedia.CreateNew(1, MediaType.Logo, 12, "provider", "image/png", createdAt: DateTimeOffset.UnixEpoch));
        _titleRepoAggregates.GetAggregateAsync(1, Arg.Any<CancellationToken>()).Returns(original, reloaded);
        SetupStreamOrchestratorDefault(OrchestrationResult.Found(0.9f));

        await CreateExecutor().ExecuteAsync(CreateJob(), CreateJobContext());

        await _fileStorage.Received(1).DeleteIfUnreferencedAsync(11, Arg.Any<CancellationToken>());
        await _fileStorage.DidNotReceive().DeleteIfUnreferencedAsync(12, Arg.Any<CancellationToken>());
        await _fileStorage.DidNotReceive().DeleteIfUnreferencedAsync(13, Arg.Any<CancellationToken>());
    }

    [Theory]
    [InlineData("failure")]
    [InlineData("cancellation")]
    [InlineData("ownership")]
    [InlineData("deferral")]
    public async Task ExecuteAsync_ResultProcessingStopsOrFails_DisposesMediaAndInputStream(string outcome)
    {
        using var cancellation = new CancellationTokenSource();
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(CreatePlatform());
        _enrichmentStatus.GetCandidatesAsync(10, Arg.Any<EnrichmentScope>(), Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>())
            .Returns([new EnrichmentCandidate(1, "Alpha", false), new EnrichmentCandidate(2, "Beta", false)]);
        _titleRepoAggregates.GetAggregateAsync(Arg.Any<int>(), Arg.Any<CancellationToken>())
            .Returns(call => CreateTitle(call.ArgAt<int>(0), $"Title{call.ArgAt<int>(0)}"));
        var staged = Substitute.For<IStagedFile>();
        var download = Substitute.For<IAsyncDisposable>();
        var result = OrchestrationResult.NotFound with
        {
            StagedMedia = [new StagedTitleMedia(MediaType.Cover, "provider", "image/png", "https://images/cover",
                staged, download)]
        };
        Exception? expected = outcome switch
        {
            "failure" => new IOException("artwork failed"),
            "cancellation" => new OperationCanceledException(cancellation.Token),
            "ownership" => new JobExecutionOwnershipLostException(),
            _ => null
        };
        _artwork.FillAsync(Arg.Any<Title>(), Arg.Any<Platform>(), Arg.Any<JobContext>(),
                Arg.Any<CancellationToken>(), Arg.Any<IReadOnlyList<ProviderArtworkResult>?>())
            .Returns(call =>
            {
                if (call.ArgAt<Title>(0).Id != 1)
                    return Task.CompletedTask;
                if (outcome == "deferral")
                    call.ArgAt<JobContext>(2).RequestDeferral(DateTimeOffset.UtcNow.AddMinutes(1));
                if (outcome == "cancellation")
                    cancellation.Cancel();
                return expected is null ? Task.CompletedTask : Task.FromException(expected);
            });
        bool streamDisposed = false;
        int yieldedResults = 0;
        _orchestrator.EnrichStreamAsync(Arg.Any<IAsyncEnumerable<(Title, Platform)>>(), Arg.Any<CancellationToken>())
            .Returns(call => WindowedResults(call.ArgAt<IAsyncEnumerable<(Title, Platform)>>(0), id =>
            {
                yieldedResults++;
                return id == 1 ? result : OrchestrationResult.NotFound;
            }, _ => { }, () => streamDisposed = true));
        var job = CreateJob();
        var context = CreateJobContext(cancellation.Token);

        Exception? actual = null;
        try
        {
            await CreateExecutor().ExecuteAsync(job, context);
        }
        catch (Exception ex)
        {
            actual = ex;
        }

        if (outcome is "cancellation" or "ownership")
            actual.ShouldBeSameAs(expected);
        else
            actual.ShouldBeNull();
        streamDisposed.ShouldBeTrue();
        _ = staged.Received(1).DisposeAsync();
        _ = download.Received(1).DisposeAsync();
        yieldedResults.ShouldBe(outcome is "failure" or "deferral" ? 2 : 1);
        job.FailedCount.ShouldBe(outcome == "failure" ? 1 : 0);
        job.NotFoundCount.ShouldBe(outcome is "failure" or "deferral" ? 1 : 0);
        (context.DeferredUntil is not null).ShouldBe(outcome == "deferral");
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(false, false)]
    public async Task ExecuteAsync_ProviderWait_CommitsCurrentWindowBeforeDeferringWithoutOpeningNext(
        bool metadataWait, bool rejected)
    {
        var due = DateTimeOffset.UtcNow.AddMinutes(2);
        var later = due.AddSeconds(30);
        var titles = Enumerable.Range(1, EnrichmentOrchestrator.StreamWindowSize + 1)
            .Select(id => CreateTitle(id, $"Title{id:D3}")).ToArray();
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(CreatePlatform());
        SelectCandidatesLikeTheDatabase(titles);
        _titleRepoAggregates.GetAggregateAsync(Arg.Any<int>(), Arg.Any<CancellationToken>())
            .Returns(call => titles[call.ArgAt<int>(0) - 1]);
        var throttled = OrchestrationResult.NotFound with { Throttle = new ProviderThrottle("igdb", due, rejected) };
        var stillCooling = OrchestrationResult.NotFound with { Throttle = new ProviderThrottle("igdb", later, false) };
        var loaded = new List<int>();
        var resumed = false;
        _orchestrator.EnrichStreamAsync(Arg.Any<IAsyncEnumerable<(Title, Platform)>>(), Arg.Any<CancellationToken>())
            .Returns(call => WindowedResults(call.ArgAt<IAsyncEnumerable<(Title, Platform)>>(0),
                id => id switch
                {
                    1 when metadataWait && !resumed => throttled,
                    2 => OrchestrationResult.Found(1),
                    3 when !resumed => stillCooling,
                    _ => OrchestrationResult.NotFound
                }, loaded.Add));
        if (!metadataWait)
        {
            _artwork.FillAsync(Arg.Is<Title>(x => x.Id == 1), Arg.Any<Platform>(), Arg.Any<JobContext>(),
                    Arg.Any<CancellationToken>(), Arg.Any<IReadOnlyList<ProviderArtworkResult>?>())
                .Returns(call =>
                {
                    if (resumed)
                        return Task.CompletedTask;
                    var context = call.Arg<JobContext>();
                    if (rejected)
                        context.RequestDeferral(due, "Provider rejected the request.");
                    else
                        context.RequestCapacityDeferral(due, "Provider cooldown is still active.");
                    return Task.CompletedTask;
                });
        }

        var job = CreateJob();
        int checkpointed = 0;
        var accounted = new List<bool>();
        var context = new JobContext(null, _ =>
        {
            checkpointed = job.ProcessedCount;
            return Task.CompletedTask;
        }, CancellationToken.None, onDeferral: (_, _) => accounted.Add(true),
            onCapacityDeferral: _ => accounted.Add(false));

        var executor = CreateExecutor();
        await executor.ExecuteAsync(job, context);

        context.DeferredUntil.ShouldBe(later);
        accounted.ShouldBe([rejected]);
        loaded.ShouldBe([0]);
        await _titleRepoAggregates.DidNotReceive().GetAggregateAsync(titles[^1].Id, Arg.Any<CancellationToken>());
        await _titleRepo.DidNotReceive().ApplyEnrichmentStagedAsync(Arg.Is<Title>(x => x.Id == 1), Arg.Any<CancellationToken>());
        titles[0].EnrichmentStatus.ShouldBe(EnrichmentStatus.None);
        titles[0].LastEnrichedAt.ShouldBeNull();
        titles[1].EnrichmentStatus.ShouldBe(EnrichmentStatus.Completed);
        job.EnrichedCount.ShouldBe(1);
        job.FailedCount.ShouldBe(0);
        checkpointed.ShouldBe(EnrichmentOrchestrator.StreamWindowSize - 2);
        job.ProcessedCount.ShouldBe(checkpointed);
        job.UnresolvedTitleIds.ShouldBe([1, 3]);

        // An interactive failure during cooldown must not drop the held title from the resume.
        titles[0].MarkEnrichmentFailed(job.StartedAt.ShouldNotBeNull().AddSeconds(1));
        resumed = true;
        var retry = CreateJobContext();
        await executor.ExecuteAsync(job, retry);

        retry.DeferredUntil.ShouldBeNull();
        titles[0].EnrichmentStatus.ShouldBe(EnrichmentStatus.NotFound);
        job.ProcessedCount.ShouldBe(titles.Length);
        job.UnresolvedTitleIds.ShouldBeEmpty();
    }

    [Fact]
    public async Task ExecuteAsync_ArtworkOnlyWait_StopsBeforeNextTitleAndPreservesCapacityDeferral()
    {
        var now = DateTimeOffset.UtcNow;
        var due = now.AddMinutes(2);
        _platformRepo.GetByIdAsync(10, Arg.Any<CancellationToken>()).Returns(CreatePlatform());
        _titleRepoAggregates.GetAggregateAsync(1, Arg.Any<CancellationToken>()).Returns(CreateTitle(1, "Alpha"));
        _artwork.FillAsync(Arg.Any<Title>(), Arg.Any<Platform>(), Arg.Any<JobContext>(),
                Arg.Any<CancellationToken>(), Arg.Any<IReadOnlyList<ProviderArtworkResult>?>())
            .Returns(call =>
            {
                call.Arg<JobContext>().RequestCapacityDeferral(due, "Provider cooldown is still active.");
                return Task.CompletedTask;
            });
        var job = BulkEnrichmentJob.CreateArtwork(Guid.NewGuid(), [1, 2], Guid.NewGuid(), now);
        job.Start("artwork", now);
        var accounted = new List<bool>();
        var context = new JobContext(null, _ => Task.CompletedTask, CancellationToken.None,
            onDeferral: (_, _) => accounted.Add(true), onCapacityDeferral: _ => accounted.Add(false));

        await CreateExecutor().ExecuteAsync(job, context);

        context.DeferredUntil.ShouldBe(due);
        accounted.ShouldBe([false]);
        job.ProcessedCount.ShouldBe(0);
        await _titleRepoAggregates.DidNotReceive().GetAggregateAsync(2, Arg.Any<CancellationToken>());
    }

    private static async IAsyncEnumerable<(int TitleId, OrchestrationResult Result)> WindowedResults(
        IAsyncEnumerable<(Title, Platform)> stream,
        Func<int, OrchestrationResult> result,
        Action<int> onWindowLoaded,
        Action? onDispose = null)
    {
        await using var input = stream.GetAsyncEnumerator();
        try
        {
            for (int window = 0; ; window++)
            {
                // Store IDs only so this fake does not itself extend aggregate lifetime.
                var ids = await ReadWindowIdsAsync(input);
                if (ids.Count == 0)
                    yield break;
                onWindowLoaded(window);
                foreach (int id in ids)
                    yield return (id, result(id));
            }
        }
        finally
        {
            onDispose?.Invoke();
        }
    }

    private static async Task<List<int>> ReadWindowIdsAsync(IAsyncEnumerator<(Title Title, Platform Platform)> input)
    {
        var ids = new List<int>();
        while (ids.Count < EnrichmentOrchestrator.StreamWindowSize && await input.MoveNextAsync())
            ids.Add(input.Current.Title.Id);
        return ids;
    }

    /// <summary>Holds one title for another enrichment writer until released.</summary>
    private sealed class SingleHeldTitleEnrichmentLock(int heldTitleId) : ITitleEnrichmentLock
    {
        private bool _released;

        public void Release() => _released = true;

        public Task<IAsyncDisposable?> TryAcquireSessionAsync(int titleId, TimeSpan wait,
            CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public Task<bool> TryLockInTransactionAsync(int titleId, CancellationToken cancellationToken = default) =>
            Task.FromResult(_released || titleId != heldTitleId);
    }

    private sealed class TransientTitleReader(Dictionary<int, WeakReference<Title>> references) : ITitleAggregateReader
    {
        public Task<Title?> GetAggregateAsync(int titleId, CancellationToken cancellationToken = default)
        {
            var title = CreateTitle(titleId, $"Title{titleId:D4}");
            references[titleId] = new WeakReference<Title>(title);
            return Task.FromResult<Title?>(title);
        }
    }

    private sealed class TransientMetadataStore(bool failPersistence) : ITitleMetadataStore
    {
        public Task ApplyEnrichmentStagedAsync(Title title, CancellationToken cancellationToken = default) =>
            failPersistence && title.Id % 2 == 0
                ? Task.FromException(new IOException("metadata write failed"))
                : Task.CompletedTask;

        public Task ApplyProvisionalMetadataStagedAsync(Title title, IReadOnlyList<ProvisionalMetadataResult> results,
            CancellationToken cancellationToken = default) => throw new NotSupportedException();

        public Task UpdateMaterializedMetadataStagedAsync(Title title, CancellationToken cancellationToken = default) =>
            Task.CompletedTask;
        public Task UpdateUserMetadataStagedAsync(Title title, CancellationToken cancellationToken = default) =>
            Task.CompletedTask;
    }

    private sealed class TransientArtwork : IAutomaticArtworkService
    {
        public Task FillAsync(Title title, Platform platform, JobContext context, CancellationToken ct,
            IReadOnlyList<ProviderArtworkResult>? results = null) => Task.CompletedTask;
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void AssertPreviousWindowsCollected(IReadOnlyDictionary<int, WeakReference<Title>> references,
        int previousTitleCount)
    {
        GC.Collect(GC.MaxGeneration, GCCollectionMode.Forced, blocking: true, compacting: true);
        // The most recent loop value may remain in an async state machine. All earlier
        // aggregates must be collectible while the job is still processing later windows.
        foreach (var (id, reference) in references.Where(pair => pair.Key < previousTitleCount))
            reference.TryGetTarget(out _).ShouldBeFalse($"completed title {id} remained alive across windows");
    }

    private static async IAsyncEnumerable<(int TitleId, OrchestrationResult Result)> EnrichEveryYieldedTitle(
        IAsyncEnumerable<(Title, Platform)> stream)
    {
        await foreach ((var title, _) in stream)
        {
            yield return (title.Id, OrchestrationResult.Found(0.9f));
        }
    }
}
