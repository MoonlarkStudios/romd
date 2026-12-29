using Microsoft.EntityFrameworkCore;
using NSubstitute;
using Romd.Admin.Application.Catalog;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.Libraries;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class LibraryExperienceRepositoryTests
{
    [Fact]
    public async Task GetPreviewStatsAsync_EmptyAudience_DistinguishesFirstPublicationFromPublishedZero()
    {
        await SeedEvaluationTitlesAsync(1);
        await using var context = CreateContext();
        context.Collections.Add(new() { Id = 10, Name = "Empty", CreatedAt = DateTimeOffset.UnixEpoch });
        context.LibraryCollections.Add(new() { LibraryId = 1, CollectionId = 10, IsFeatured = true });
        await context.SaveChangesAsync();
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var stats = AudienceStats(context, evaluator);

        var unpublished = (await stats.HandleAsync(new(1))).Value;

        unpublished.LiveCount.ShouldBeNull();
        unpublished.PublishedAt.ShouldBeNull();
        unpublished.Collections.ShouldHaveSingleItem().LiveCount.ShouldBeNull();
        unpublished.Collections.Single().DraftCount.ShouldBe(0);
        unpublished.Draft.ShouldNotBeNull().VisibleCount.ShouldBe(0);
        (await AudiencePages(context, evaluator).HandleAsync(new(1, null))).Value.Items.ShouldBeEmpty();
        (await context.Libraries.SingleAsync()).MaterializationGeneration.ShouldBe(0);
        await context.Libraries.ExecuteUpdateAsync(update => update
            .SetProperty(library => library.MaterializationGeneration, 1)
            .SetProperty(library => library.LastMaterializedAt, DateTimeOffset.UnixEpoch));

        var published = (await stats.HandleAsync(new(1))).Value;

        published.LiveCount.ShouldBe(0);
        published.PublishedAt.ShouldNotBeNull();
        published.Collections.ShouldHaveSingleItem().LiveCount.ShouldBe(0);
        published.Draft.ShouldNotBeNull().RemovedCount.ShouldBe(0);
        published.ObservationId.ShouldNotBe(unpublished.ObservationId);
    }

    [Fact]
    public async Task GetPreviewStatsAsync_DirtySystem_BlocksOnlyDependentDraftAndPreservesLive()
    {
        await SeedAudienceAsync();
        await using var context = CreateContext();
        var catalog = Substitute.For<ICatalogProjectionService>();
        catalog.GetPlatformIdsNeedingRebuildAsync(Arg.Any<CancellationToken>()).Returns(new[] { 2 });
        var evaluator = new LibraryDraftEvaluator(context, new LibraryRepository(context), new MaterializationDataProvider(context), catalog);
        var stats = AudienceStats(context, evaluator);
        var pages = AudiencePages(context, evaluator);
        var draft = (await stats.HandleAsync(new(1))).Value;
        draft.Draft.ShouldNotBeNull().VisibleCount.ShouldBe(3);

        catalog.GetPlatformIdsNeedingRebuildAsync(Arg.Any<CancellationToken>()).Returns(new[] { 1 });

        (await stats.HandleAsync(new(1))).FirstError.Code.ShouldBe("Libraries.CatalogUpdating");
        (await pages.HandleAsync(new(1, null, View: LibraryPreviewView.Draft, ObservationId: draft.ObservationId)))
            .FirstError.Code.ShouldBe("Libraries.CatalogUpdating");
        var live = (await stats.HandleAsync(new(1, LibraryPreviewStatsView.Live))).Value;
        live.Draft.ShouldBeNull();
        live.LiveCount.ShouldBe(4);
        live.Collections.ShouldAllBe(shelf => shelf.DraftCount == null);
        (await pages.HandleAsync(new(1, null, ObservationId: live.ObservationId))).Value.Items.Count.ShouldBe(4);
        context.Database.CurrentTransaction.ShouldBeNull();
    }

    [Theory]
    [InlineData("Invalid", "{}")]
    [InlineData("Valid", """{"TitleSelectionMode":1,"IncludeTitleIds":[999]}""")]
    public async Task GetPreviewStatsAsync_InvalidOrMissingSelection_RequiresRepairInsteadOfReturningEmptyDraft(
        string state, string configuration)
    {
        await SeedEvaluationTitlesAsync(1);
        await using var context = CreateContext();
        await context.Libraries.ExecuteUpdateAsync(update => update
            .SetProperty(library => library.ConfigurationState, state)
            .SetProperty(library => library.ConfigurationJson, configuration));
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));

        var result = await AudienceStats(context, evaluator).HandleAsync(new(1));

        result.FirstError.Code.ShouldBe("Libraries.InvalidBaseline");
        context.Database.CurrentTransaction.ShouldBeNull();
    }

    [Fact]
    public async Task GetPreviewStatsAsync_TrackingSwapWhenUntrackedAllowed_ExpiresDraftGroupWithoutRevisionChange()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1 });
        await using var context = CreateContext();
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var stats = AudienceStats(context, evaluator);
        var pages = AudiencePages(context, evaluator);
        var before = (await stats.HandleAsync(new(1))).Value;
        var revision = (await context.Libraries.SingleAsync(library => library.Id == 1)).MaterializationRevision;
        var tracking = new TrackedTitleRepository(context, TimeProvider.System);
        var first = await pages.HandleAsync(new(1, null, View: LibraryPreviewView.Untracked, ObservationId: before.ObservationId));
        first.Value.Items.Select(row => DecodeEvaluationId(row.Id)).ShouldBe([4, 8]);

        // Both games stay eligible and the untracked count stays the same. Only the identities change.
        (await tracking.TrackByTitleIdsAsync([4])).ShouldBe(1);
        (await tracking.UntrackByTitleIdsAsync([3])).ShouldBe(1);

        (await context.Libraries.SingleAsync(library => library.Id == 1)).MaterializationRevision.ShouldBe(revision);
        foreach (var view in new[] { LibraryPreviewView.Draft, LibraryPreviewView.Live })
            (await pages.HandleAsync(new(1, null, View: view, ObservationId: before.ObservationId)))
                .FirstError.Code.ShouldBe("Libraries.PreviewExpired");
        var after = (await stats.HandleAsync(new(1))).Value;
        after.ObservationId.ShouldNotBe(before.ObservationId);
        after.Draft.ShouldNotBeNull().UntrackedCount.ShouldBe(2);
        var refreshed = await pages.HandleAsync(new(1, null, View: LibraryPreviewView.Untracked, ObservationId: after.ObservationId));
        refreshed.Value.Items.Select(row => DecodeEvaluationId(row.Id)).ShouldBe([3, 8]);
    }

    [Fact]
    public async Task GetPreviewStatsAsync_NewSourceGeneration_ExpiresChildDraftGroupWithoutChildRevisionChange()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1 });
        await using var context = CreateContext();
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var stats = AudienceStats(context, evaluator);
        var pages = AudiencePages(context, evaluator);
        var draft = (await stats.HandleAsync(new(2))).Value;
        var live = (await stats.HandleAsync(new(2, LibraryPreviewStatsView.Live))).Value;
        var revision = (await context.Libraries.SingleAsync(library => library.Id == 2)).MaterializationRevision;
        (await pages.HandleAsync(new(2, null, ObservationId: draft.ObservationId))).Value.Items
            .ShouldHaveSingleItem().Name.ShouldBe("Game 0002");

        await context.Libraries.Where(library => library.Id == 1).ExecuteUpdateAsync(update => update
            .SetProperty(library => library.MaterializationGeneration, library => library.MaterializationGeneration + 1));

        (await context.Libraries.SingleAsync(library => library.Id == 2)).MaterializationRevision.ShouldBe(revision);
        foreach (var view in new[] { LibraryPreviewView.Draft, LibraryPreviewView.Live })
            (await pages.HandleAsync(new(2, null, View: view, ObservationId: draft.ObservationId)))
                .FirstError.Code.ShouldBe("Libraries.PreviewExpired");
        (await stats.HandleAsync(new(2))).Value.ObservationId.ShouldNotBe(draft.ObservationId);
        (await pages.HandleAsync(new(2, null, ObservationId: live.ObservationId))).Value.Items
            .ShouldHaveSingleItem().Name.ShouldBe("Game 0002");
    }

    [Fact]
    public async Task GetPreviewStatsAsync_RatingsChangeDuringEvaluation_UsesOneSnapshotAndExpiresTheObservation()
    {
        await SeedEvaluationTitlesAsync(16);
        await using var context = CreateContext();
        var candidates = new BoundedEvaluationCandidates(async ids =>
        {
            if (!ids.Contains(2))
                return;

            await using var writer = CreateContext();
            await writer.TitleContentRatings.Where(rating => rating.TitleId == 16).ExecuteUpdateAsync(update => update
                .SetProperty(rating => rating.MinimumAge, 13)
                .SetProperty(rating => rating.Code, "T"));
            await new LibraryRepository(writer).FlagForRematerializationByPlatformAsync(1);
        }, maximumBatchSize: 2);
        var evaluator = EvaluationService(context, candidates, batchSize: 2);
        var stats = AudienceStats(context, evaluator);

        var first = (await stats.HandleAsync(new(1))).Value;

        first.Draft.ShouldNotBeNull().VisibleCount.ShouldBe(8);
        var stale = await AudiencePages(context, evaluator).HandleAsync(
            new(1, null, View: LibraryPreviewView.Draft, ObservationId: first.ObservationId));
        stale.FirstError.Code.ShouldBe("Libraries.PreviewExpired");
        var fresh = EvaluationService(context, new BoundedEvaluationCandidates(), batchSize: 2);
        (await AudienceStats(context, fresh).HandleAsync(new(1))).Value.Draft.ShouldNotBeNull().VisibleCount.ShouldBe(7);
    }

    [Fact]
    public async Task GetPreviewStatsAsync_CancelledInsideSnapshot_StopsAtFirstBatchAndReleasesTransaction()
    {
        await SeedEvaluationTitlesAsync(10);
        using var cancellation = new CancellationTokenSource();
        await using var context = CreateContext();
        var candidates = new BoundedEvaluationCandidates(_ =>
        {
            context.Database.CurrentTransaction.ShouldNotBeNull();
            cancellation.Cancel();
            return Task.CompletedTask;
        });
        var evaluator = EvaluationService(context, candidates, batchSize: 2);

        await Should.ThrowAsync<OperationCanceledException>(() =>
            AudienceStats(context, evaluator).HandleAsync(new(1), cancellation.Token));

        candidates.Batches.ShouldHaveSingleItem();
        context.Database.CurrentTransaction.ShouldBeNull();
        context.ChangeTracker.Entries().ShouldBeEmpty();
        (await context.Libraries.SingleAsync()).LastMaterializedAt.ShouldBeNull();
    }
}
