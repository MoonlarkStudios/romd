using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;
using Romd.Application.Common.Validation;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.Libraries;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class LibraryExperienceRepositoryTests
{
    [Fact]
    public async Task GetPreviewPageAsync_HealthAndChangeViews_ReturnExactTitleSetsAndHiddenReasons()
    {
        await SeedAudienceAsync();
        await using var context = CreateContext();
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context), batchSize: 2);
        var stats = (await AudienceStats(context, evaluator).HandleAsync(new(1))).Value;
        var pages = AudiencePages(context, evaluator);

        await CheckAsync(LibraryPreviewView.Live, [1, 2, 5, 8]);
        await CheckAsync(LibraryPreviewView.Selected, [1, 2, 3, 4, 6, 7, 9, 10]);
        await CheckAsync(LibraryPreviewView.Draft, [2, 3, 7]);
        await CheckAsync(LibraryPreviewView.Playable, [2, 7]);
        await CheckAsync(LibraryPreviewView.Incomplete, [3]);
        await CheckAsync(LibraryPreviewView.Overlap, [2, 3]);
        await CheckAsync(LibraryPreviewView.Uncovered, [7]);
        await CheckAsync(LibraryPreviewView.Untracked, [4]);
        await CheckAsync(LibraryPreviewView.Added, [3, 7]);
        await CheckAsync(LibraryPreviewView.Removed, [1, 5, 8]);
        var hidden = await CheckAsync(LibraryPreviewView.Hidden, [1, 4, 6, 9, 10]);
        hidden.Select(row => row.Reason).ShouldBe(["ContentRating", "Untracked", "MissingRom", "ContentRating", "NoLinkedRelease"]);
        hidden[2].IsEligible.ShouldBeTrue();
        hidden[2].IsOwned.ShouldBeFalse();

        async Task<IReadOnlyList<LibraryPreviewTitle>> CheckAsync(LibraryPreviewView view, int[] expected)
        {
            var result = await pages.HandleAsync(new(1, null, View: view, ObservationId: stats.ObservationId));
            result.IsError.ShouldBeFalse(view.ToString());
            result.Value.Items.Select(row => DecodeEvaluationId(row.Id)).ShouldBe(expected, view.ToString());
            result.Value.NextCursor.ShouldBeNull();
            return result.Value.Items;
        }
    }

    [Fact]
    public async Task GetPreviewPageAsync_ShelfOrder_PagesAcrossFilteredGapsAndIncludesUnselectedHiddenMembers()
    {
        await SeedAudienceAsync();
        await using var context = CreateContext();
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context), batchSize: 2);
        var stats = (await AudienceStats(context, evaluator).HandleAsync(new(1))).Value;
        var pages = AudiencePages(context, evaluator);
        var query = new GetLibraryPreviewQuery(1, 40, Limit: 1, View: LibraryPreviewView.Draft, ObservationId: stats.ObservationId);

        var first = (await pages.HandleAsync(query)).Value;
        var second = (await pages.HandleAsync(query with { Cursor = first.NextCursor.ShouldNotBeNull() })).Value;

        first.HasNextPage.ShouldBeTrue();
        var partial = first.Items.ShouldHaveSingleItem();
        partial.Name.ShouldBe("Game 0003");
        partial.AttachedCollectionCount.ShouldBe(2);
        partial.IsOwned.ShouldBeTrue();
        partial.IsPlayable.ShouldBeFalse();
        second.Items.ShouldHaveSingleItem().Name.ShouldBe("Game 0002");
        second.HasNextPage.ShouldBeFalse();
        second.NextCursor.ShouldBeNull();
        var wholeShelf = query with { Limit = 10, View = LibraryPreviewView.HiddenOnShelf };
        var hidden = (await pages.HandleAsync(wholeShelf)).Value.Items;
        hidden.Select(row => DecodeEvaluationId(row.Id)).ShouldBe([5, 8, 4]);
        hidden.Select(row => row.Reason).ShouldBe(["ManualExclude", "NotInIncludeList", "Untracked"]);
        (await pages.HandleAsync(wholeShelf with { View = LibraryPreviewView.Live })).Value.Items
            .Select(row => DecodeEvaluationId(row.Id)).ShouldBe([5, 2, 8]);
        (await pages.HandleAsync(wholeShelf with { CollectionId = 50 })).FirstError.Code.ShouldBe("Collections.NotFound");
    }

    [Fact]
    public async Task GetPreviewPageAsync_FilteredCursor_BindsObservationScopeAndFiltersButAllowsPageSizeChanges()
    {
        await SeedAudienceAsync();
        await using var context = CreateContext();
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context), batchSize: 2);
        var stats = (await AudienceStats(context, evaluator).HandleAsync(new(1))).Value;
        var pages = AudiencePages(context, evaluator);
        var query = new GetLibraryPreviewQuery(1, null, Limit: 1, View: LibraryPreviewView.Hidden,
            ObservationId: stats.ObservationId, Query: " game ", Reason: "ContentRating");
        var first = (await pages.HandleAsync(query)).Value;
        var next = query with { Cursor = first.NextCursor.ShouldNotBeNull(), Limit = 10, Query = "game" };

        var last = (await pages.HandleAsync(next)).Value;

        first.Items.ShouldHaveSingleItem().Name.ShouldBe("Game 0001");
        last.Items.ShouldHaveSingleItem().Name.ShouldBe("Game 0009");
        last.HasNextPage.ShouldBeFalse();
        foreach (var invalid in new[]
        {
            next with { Cursor = "bad" },
            next with { Reason = "Untracked" },
            next with { Query = "0001" },
            next with { View = LibraryPreviewView.Removed },
            next with { CollectionId = 30 }
        })
            (await pages.HandleAsync(invalid)).FirstError.Code.ShouldBe("Libraries.InvalidCursor");
        var narrow = (await pages.HandleAsync(query with { Query = "0009" })).Value;
        narrow.Items.ShouldHaveSingleItem().Name.ShouldBe("Game 0009");
        narrow.NextCursor.ShouldBeNull();
    }

    [Fact]
    public async Task GetPreviewPageAsync_InvalidObservationOrViewFilters_ReturnsFieldValidationErrors()
    {
        await SeedEvaluationTitlesAsync(1);
        await using var context = CreateContext();
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var stats = AudienceStats(context, evaluator);
        var pages = AudiencePages(context, evaluator);
        var draft = (await stats.HandleAsync(new(1))).Value;
        var live = (await stats.HandleAsync(new(1, LibraryPreviewStatsView.Live))).Value;
        var query = new GetLibraryPreviewQuery(1, null, View: LibraryPreviewView.Draft, ObservationId: draft.ObservationId);

        foreach (string? token in new[] { null, "", "malformed", live.ObservationId })
            await RejectAsync(query with { ObservationId = token }, "Libraries.InvalidObservation", "observationId");
        await RejectAsync(query with { View = (LibraryPreviewView)999 }, "Libraries.InvalidView", "view");
        await RejectAsync(query with { View = LibraryPreviewView.HiddenOnShelf }, "Libraries.CollectionRequired", "collectionId");
        await RejectAsync(query with { Reason = "Untracked" }, "Libraries.InvalidReason", "reason");
        await RejectAsync(query with { View = LibraryPreviewView.Hidden, Reason = "Unknown" }, "Libraries.InvalidReason", "reason");

        async Task RejectAsync(GetLibraryPreviewQuery invalid, string code, string field)
        {
            var result = await pages.HandleAsync(invalid);
            result.FirstError.Type.ShouldBe(ErrorOr.ErrorType.Validation);
            result.FirstError.Code.ShouldBe(code);
            FieldErrors.FieldOf(result.FirstError).ShouldBe(field);
        }
    }

    [Fact]
    public async Task GetPreviewPageAsync_UnshelvedTitleDeleted_ExpiresLiveReadsWithoutPublication()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1 });
        await using var context = CreateContext();
        var tracking = new TrackedTitleRepository(context, TimeProvider.System);
        (await tracking.UntrackByTitleIdsAsync([6])).ShouldBe(1);
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var stats = AudienceStats(context, evaluator);
        var pages = AudiencePages(context, evaluator);
        var before = (await stats.HandleAsync(new(1, LibraryPreviewStatsView.Live))).Value;
        before.LiveCount.ShouldBe(3);
        before.Collections.ShouldBeEmpty();
        var generation = (await context.Libraries.SingleAsync(library => library.Id == 1)).MaterializationGeneration;
        var cursor = (await pages.HandleAsync(new(1, null, Limit: 1))).Value.NextCursor.ShouldNotBeNull();

        (await context.Titles.Where(title => title.Id == 6).ExecuteDeleteAsync()).ShouldBe(1);

        (await context.MaterializedLibraryTitles.AnyAsync(row => row.LibraryId == 1 && row.TitleId == 6)).ShouldBeFalse();
        (await context.Libraries.SingleAsync(library => library.Id == 1)).MaterializationGeneration.ShouldBe(generation);
        (await pages.HandleAsync(new(1, null, ObservationId: before.ObservationId))).FirstError.Code.ShouldBe("Libraries.PreviewExpired");
        (await pages.HandleAsync(new(1, null, Cursor: cursor))).FirstError.Code.ShouldBe("Libraries.PreviewExpired");
        var after = (await stats.HandleAsync(new(1, LibraryPreviewStatsView.Live))).Value;
        after.LiveCount.ShouldBe(2);
        after.ObservationId.ShouldNotBe(before.ObservationId);
    }

    [Fact]
    public async Task GetPreviewPageAsync_ChangedInputs_ExpiresDraftWithoutClaimingUpdatesOrBreakingLive()
    {
        await SeedAudienceAsync();
        await using var context = CreateContext();
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var stats = AudienceStats(context, evaluator);
        var pages = AudiencePages(context, evaluator);
        var observation = (await stats.HandleAsync(new(1))).Value.ObservationId;
        var draft = new GetLibraryPreviewQuery(1, null, Limit: 1, View: LibraryPreviewView.Draft, ObservationId: observation);
        var draftCursor = (await pages.HandleAsync(draft)).Value.NextCursor.ShouldNotBeNull();
        var live = new GetLibraryPreviewQuery(1, null, Limit: 1);
        var liveCursor = (await pages.HandleAsync(live)).Value.NextCursor.ShouldNotBeNull();

        await new LibraryRepository(context).MarkUpdatesAvailableByPlatformAsync(1);

        (await pages.HandleAsync(draft)).FirstError.Code.ShouldBe("Libraries.PreviewExpired");
        (await pages.HandleAsync(draft with { Cursor = draftCursor })).FirstError.Code.ShouldBe("Libraries.PreviewExpired");
        (await pages.HandleAsync(live with { Cursor = liveCursor })).Value.Items.ShouldHaveSingleItem().Name.ShouldBe("Game 0002");
        (await stats.HandleAsync(new(1, LibraryPreviewStatsView.Live))).Value.Draft.ShouldBeNull();
        (await context.Libraries.SingleAsync()).HasUnclaimedMaterializationUpdates.ShouldBeTrue();
        var refreshed = (await stats.HandleAsync(new(1))).Value;
        refreshed.ObservationId.ShouldNotBe(observation);
        (await context.Libraries.SingleAsync()).HasUnclaimedMaterializationUpdates.ShouldBeFalse();
        (await pages.HandleAsync(draft with { Cursor = draftCursor, ObservationId = refreshed.ObservationId }))
            .FirstError.Code.ShouldBe("Libraries.InvalidCursor");
    }

    [Fact]
    public async Task GetPreviewPageAsync_ShelfReorder_ExpiresDraftImmediatelyAndLiveOnlyAfterPublication()
    {
        await SeedAudienceAsync();
        await using var context = CreateContext();
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var stats = AudienceStats(context, evaluator);
        var pages = AudiencePages(context, evaluator);
        var draft = (await stats.HandleAsync(new(1))).Value;
        var live = (await stats.HandleAsync(new(1, LibraryPreviewStatsView.Live))).Value;
        var query = new GetLibraryPreviewQuery(1, 40, Limit: 1);
        var cursor = (await pages.HandleAsync(query)).Value.NextCursor.ShouldNotBeNull();
        var before = await context.Libraries.SingleAsync();

        await context.CollectionItems.Where(item => item.CollectionId == 40 && item.TitleId == 5)
            .ExecuteUpdateAsync(update => update.SetProperty(item => item.SortOrder, 10));

        var after = await context.Libraries.SingleAsync();
        after.MaterializationRevision.ShouldNotBe(before.MaterializationRevision);
        after.UpdatedAt.ShouldNotBeNull().ShouldBeGreaterThan(after.LastMaterializedAt.ShouldNotBeNull());
        (await pages.HandleAsync(query with { Cursor = cursor })).Value.Items.ShouldHaveSingleItem().Name.ShouldBe("Game 0002");
        (await pages.HandleAsync(query with { ObservationId = live.ObservationId })).Value.Items
            .ShouldHaveSingleItem().Name.ShouldBe("Game 0005");
        (await pages.HandleAsync(query with { View = LibraryPreviewView.Draft, ObservationId = draft.ObservationId }))
            .FirstError.Code.ShouldBe("Libraries.PreviewExpired");
        var fresh = (await pages.HandleAsync(query)).Value;
        fresh.Items.ShouldHaveSingleItem().Name.ShouldBe("Game 0005");
        await PublishSeedAsync(context, 1);
        (await pages.HandleAsync(query)).Value.Items.ShouldHaveSingleItem().Name.ShouldBe("Game 0002");
        (await pages.HandleAsync(query with { Cursor = fresh.NextCursor.ShouldNotBeNull() }))
            .FirstError.Code.ShouldBe("Libraries.PreviewExpired");
    }
}
