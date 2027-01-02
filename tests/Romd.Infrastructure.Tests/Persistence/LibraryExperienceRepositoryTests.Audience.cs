using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;
using Romd.Admin.Application.Libraries.Queries.ReviewLibraryPublication;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Libraries;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;
using LibraryConfiguration = Romd.Domain.Libraries.LibraryConfiguration;
using LibraryTitleSelectionMode = Romd.Domain.Libraries.LibraryTitleSelectionMode;
using UnknownMetadataPolicy = Romd.Domain.Libraries.UnknownMetadataPolicy;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class LibraryExperienceRepositoryTests
{
    [Fact]
    public async Task GetPreviewStatsAsync_Handpicks_CountsDistinctOwnedTitlesAndMatchesPublicationReview()
    {
        await SeedAudienceAsync();
        await using var context = CreateContext();
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context), batchSize: 3);
        var review = new ReviewLibraryPublicationQueryHandler(evaluator, new LibraryRepository(context),
            new EfReadSnapshotTransactionFactory(context), NullLogger<ReviewLibraryPublicationQueryHandler>.Instance);

        var stats = (await AudienceStats(context, evaluator).HandleAsync(new(1))).Value;
        var impact = (await review.HandleAsync(new(1))).Value;

        var draft = stats.Draft.ShouldNotBeNull();
        stats.LiveCount.ShouldBe(4);
        draft.SelectedCount.ShouldBe(8);
        draft.VisibleCount.ShouldBe(3);
        draft.PlayableCount.ShouldBe(2);
        draft.IncompleteCount.ShouldBe(1);
        draft.HiddenCount.ShouldBe(5);
        draft.UntrackedCount.ShouldBe(1);
        draft.UncoveredCount.ShouldBe(1);
        draft.OverlapCount.ShouldBe(2);
        draft.AddedCount.ShouldBe(2);
        draft.RemovedCount.ShouldBe(3);
        draft.HiddenReasons.OrderBy(reason => reason.Reason).Select(reason => (reason.Reason, reason.Count))
            .ShouldBe([("ContentRating", 2), ("MissingRom", 1), ("NoLinkedRelease", 1), ("Untracked", 1)]);
        draft.EmptyCollectionCount.ShouldBe(1);
        draft.VisibleFeaturedCount.ShouldBe(1);
        draft.NewlyVisibleCollectionCount.ShouldBe(1);
        draft.EmptiedCollectionCount.ShouldBe(1);
        stats.Collections.Select(shelf => DecodeEvaluationId(shelf.CollectionId)).ShouldBe([40, 20, 30, 10]);
        stats.Collections.Select(shelf => shelf.IsFeatured).ShouldBe([true, false, true, false]);
        stats.Collections.Select(shelf => shelf.TotalCount).ShouldBe([5, 2, 2, 1]);
        stats.Collections.Select(shelf => shelf.LiveCount).ShouldBe([3, 1, 1, 0]);
        stats.Collections.Select(shelf => shelf.DraftCount).ShouldBe([2, 1, 0, 1]);
        impact.ObservationId.ShouldBe(stats.ObservationId);
        impact.PublishedGames.ShouldBe(stats.LiveCount.ShouldNotBeNull());
        impact.ProjectedGames.ShouldBe(draft.VisibleCount);
        impact.AddedGames.ShouldBe(draft.AddedCount);
        impact.RemovedGames.ShouldBe(draft.RemovedCount);
        impact.AddedExamples.Select(row => DecodeEvaluationId(row.Id)).ShouldBe([3, 7]);
        impact.RemovedExamples.Select(row => DecodeEvaluationId(row.Id)).ShouldBe([1, 5, 8]);
        impact.RemovedExamples.Select(row => row.Reason).ShouldBe(["ContentRating", "ManualExclude", "NotInIncludeList"]);
        impact.ShelvesEmptiedExamples.ShouldBe(["Shelf 30"]);
        context.Database.CurrentTransaction.ShouldBeNull();
        context.ChangeTracker.Entries().ShouldBeEmpty();
    }

    [Fact]
    public async Task GetPreviewStatsAsync_Rules_AppliesGenreOverridesAndExclusionsBeforeTrackingAndRatings()
    {
        await SeedEvaluationTitlesAsync(7);
        await SeedDuplicateEvaluationSourcesAsync(7);
        await using var context = CreateContext();
        var config = new LibraryConfiguration
        {
            AllowedPlatformIds = [1],
            AllowedGenres = ["Puzzle"],
            UnknownGenrePolicy = UnknownMetadataPolicy.Hide,
            IncludeTitleIds = [2, 5],
            ExcludeTitleIds = [3],
            IncludeUntrackedTitles = true,
            ContentRatingPolicy = new() { MaxMinimumAge = 10 }
        };
        await context.Libraries.ExecuteUpdateAsync(update => update
            .SetProperty(library => library.ConfigurationJson, JsonSerializer.Serialize(config)));
        await context.Titles.Where(title => title.Id <= 5).ExecuteUpdateAsync(update => update
            .SetProperty(title => title.Genre, title => title.Id == 2 || title.Id == 5 ? "Racing" : "puzzle"));
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context), batchSize: 2);

        var stats = (await AudienceStats(context, evaluator).HandleAsync(new(1))).Value;
        var pages = AudiencePages(context, evaluator);
        var query = new GetLibraryPreviewQuery(1, null, View: LibraryPreviewView.Selected, ObservationId: stats.ObservationId);

        var draft = stats.Draft.ShouldNotBeNull();
        draft.SelectedCount.ShouldBe(4);
        draft.UntrackedCount.ShouldBe(1);
        draft.VisibleCount.ShouldBe(2);
        draft.UncoveredCount.ShouldBe(2);
        draft.AddedCount.ShouldBe(2);
        draft.RemovedCount.ShouldBe(0);
        (await pages.HandleAsync(query)).Value.Items.Select(row => DecodeEvaluationId(row.Id)).ShouldBe([1, 2, 4, 5]);
        (await pages.HandleAsync(query with { View = LibraryPreviewView.Draft })).Value.Items
            .Select(row => DecodeEvaluationId(row.Id)).ShouldBe([2, 4]);
        (await pages.HandleAsync(query with { View = LibraryPreviewView.Untracked })).Value.Items
            .Select(row => DecodeEvaluationId(row.Id)).ShouldBe([4]);
        (await pages.HandleAsync(query with { View = LibraryPreviewView.Hidden })).Value.Items
            .Select(row => row.Reason).ShouldBe(["ContentRating", "ContentRating"]);
    }

    private static GetLibraryPreviewStatsQueryHandler AudienceStats(RomdDbContext context, LibraryDraftEvaluator evaluator) =>
        new(evaluator, new LibraryRepository(context), new EfReadSnapshotTransactionFactory(context),
            NullLogger<GetLibraryPreviewStatsQueryHandler>.Instance);

    private static GetLibraryPreviewQueryHandler AudiencePages(RomdDbContext context, LibraryDraftEvaluator evaluator) =>
        new(evaluator, new EfReadSnapshotTransactionFactory(context), NullLogger<GetLibraryPreviewQueryHandler>.Instance);

    private async Task SeedAudienceAsync()
    {
        await SeedEvaluationTitlesAsync(10);
        await SeedDuplicateEvaluationSourcesAsync(9);
        await using var context = CreateContext();
        var config = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly,
            IncludeTitleIds = [1, 2, 3, 4, 5, 6, 7, 9, 10],
            ExcludeTitleIds = [5],
            ContentRatingPolicy = new() { MaxMinimumAge = 10 },
            ShowMissingGames = true
        };
        await context.Libraries.ExecuteUpdateAsync(update => update
            .SetProperty(library => library.ConfigurationJson, JsonSerializer.Serialize(config))
            .SetProperty(library => library.MaterializationGeneration, 1)
            .SetProperty(library => library.LastMaterializedAt, DateTimeOffset.UnixEpoch)
            .SetProperty(library => library.ItemCount, 17));

        // Title 3 is partially owned, 6 is eligible for metadata only, and 10 has no release.
        // Title 8 remains tracked but is no longer handpicked.
        context.TrackedTitles.Add(new() { TitleId = 8, CreatedAt = DateTimeOffset.UnixEpoch, UpdatedAt = DateTimeOffset.UnixEpoch });
        context.DatRoms.Add(new() { DatGameId = 5, Name = "missing.nes", Size = 1, CreatedAt = DateTimeOffset.UnixEpoch });
        await context.DatRoms.Where(rom => rom.DatGameId == 11).ExecuteUpdateAsync(update => update
            .SetProperty(rom => rom.RomFileId, (int?)null));
        context.MaterializedLibraryTitles.AddRange(new[] { 1, 2, 5, 6, 8 }.Select(id => new MaterializedLibraryTitleEntity
        {
            LibraryId = 1,
            PlatformId = 1,
            TitleId = id,
            IsVisible = true,
            IsOwned = id != 6,
            IsPlayable = id != 6,
            Availability = id == 6 ? "MetadataOnly" : "Playable"
        }));
        AddShelf(40, 0, true, [3, 5, 2, 8, 4]);
        AddShelf(20, 1, false, [2, 6]);
        AddShelf(30, 2, true, [1, 9]);
        AddShelf(10, 3, false, [3]);
        AddShelf(50, null, true, [7]);
        await context.SaveChangesAsync();
        await context.SeedPublishedShelvesAsync(1);

        void AddShelf(int id, int? placement, bool featured, int[] titles)
        {
            context.Collections.Add(new() { Id = id, Name = $"Shelf {id}", CreatedAt = DateTimeOffset.UnixEpoch });
            if (placement is int order)
                context.LibraryCollections.Add(new() { LibraryId = 1, CollectionId = id, SortOrder = order, IsFeatured = featured });
            context.CollectionItems.AddRange(titles.Select((titleId, index) => new CollectionItemEntity
            {
                CollectionId = id,
                TitleId = titleId,
                SortOrder = index,
                AddedAt = DateTimeOffset.UnixEpoch
            }));
        }
    }
}
