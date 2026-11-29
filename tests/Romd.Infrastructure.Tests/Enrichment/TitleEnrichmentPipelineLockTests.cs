using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using NSubstitute;
using Romd.Admin.Application.Artwork;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Configuration;
using Romd.Admin.Application.Dashboard;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Source.Platform;
using Romd.Admin.Application.Storage.Files;
using Romd.Admin.Application.Titles;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Infrastructure.Jobs.Executors;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Enrichment;

public sealed class TitleEnrichmentPipelineLockTests
{
    [Fact]
    public async Task EnrichAsync_SessionTitleStillHeld_DefersWithoutSpendingRetryBudgetOrLoading()
    {
        var titles = Substitute.For<ITitleAggregateReader>();
        var enrichmentLock = Substitute.For<ITitleEnrichmentLock>();
        enrichmentLock.TryAcquireSessionAsync(7, Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>())
            .Returns((IAsyncDisposable?)null);
        string? capacityReason = null;
        bool budgetSpent = false;
        var context = new JobContext(null, _ => Task.CompletedTask, CancellationToken.None,
            onDeferral: (_, _) => budgetSpent = true, onCapacityDeferral: reason => capacityReason = reason);

        await Pipeline(titles, enrichmentLock).EnrichAsync(7, 3, context, TitleEnrichmentLockMode.Session);

        context.DeferredUntil.ShouldNotBeNull();
        capacityReason.ShouldNotBeNull();
        budgetSpent.ShouldBeFalse();
        await titles.DidNotReceiveWithAnyArgs().GetAggregateAsync(default);
    }

    private static TitleEnrichmentPipeline Pipeline(ITitleAggregateReader titles, ITitleEnrichmentLock enrichmentLock) =>
        new(titles, Substitute.For<ITitleMetadataStore>(), Substitute.For<ITitleRowLock>(),
            Substitute.For<IPlatformRepository>(), Substitute.For<IEnrichmentOrchestrator>(),
            Substitute.For<IFileStorageService>(), Substitute.For<IUnitOfWork>(), Substitute.For<IStatsNotifier>(),
            Substitute.For<ILibraryMaterializationService>(), Options.Create(new EnrichmentOptions()),
            NullLogger<TitleEnrichmentPipeline>.Instance, Substitute.For<IAutomaticArtworkService>(),
            Substitute.For<IArtworkCompletionStore>(), TimeProvider.System, enrichmentLock);
}
