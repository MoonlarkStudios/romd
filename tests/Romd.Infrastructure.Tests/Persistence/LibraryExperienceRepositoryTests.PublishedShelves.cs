using Microsoft.EntityFrameworkCore;
using Romd.Application.Common.Pagination;
using Romd.Consumer.Application.Browse;
using Romd.Consumer.Application.Collections;
using Romd.Consumer.Application.Libraries;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class LibraryExperienceRepositoryTests
{
    [Fact]
    public async Task Publish_PendingDynamicShelfWithoutAccessLink_DefersWhileLiveStaysAvailable()
    {
        var seed = await SeedAsync();
        await using var db = CreateContext();
        var evaluator = EvaluationService(db, await SeedPreviewCandidatesAsync(db));
        await SetAsync(seed.First, [(seed.Collection, true)]);
        await PublishSeedAsync(db, seed.First);
        await db.Collections.ExecuteUpdateAsync(s => s.SetProperty(c => c.Behavior, Romd.Domain.Collections.CollectionBehavior.Smart));
        var repository = new LibraryRepository(db);
        var revision = (await repository.ClaimMaterializationRevisionAsync(seed.First, default)).Value;
        (await evaluator.ReviewPublicationAsync(seed.First, revision, default)).FirstError.Code
            .ShouldBe("Libraries.SmartRefreshPending");
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            (await repository.StageMaterializedProjectionsAndActivateAsync(seed.First, new([], []), 0, revision)).ShouldBeFalse();
            await transaction.RollbackAsync();
        }
        var live = await LivePreviewPages(db).HandleAsync(new(seed.First, seed.Collection));
        live.Value.Items.ShouldHaveSingleItem().Name.ShouldBe("First Game");
    }

    [Fact]
    public async Task Publish_SharedShelfEdit_ReviewsWithoutAccessDeltaAndUpdatesOnlyChosenAudience()
    {
        var seed = await SeedAsync();
        await using var db = CreateContext();
        var evaluator = EvaluationService(db, await SeedPreviewCandidatesAsync(db));
        await SetAsync(seed.First, [(seed.Collection, true)]);
        await SetAsync(seed.Second, [(seed.Collection, true)]);
        await PublishSeedAsync(db, seed.First);
        await PublishSeedAsync(db, seed.Second);
        var consumer = new CollectionRepository(db, new ConsumerReleaseSelector());
        var scope = new ConsumerLibraryScope(seed.User);
        await db.Users.Where(u => u.Id == seed.User).ExecuteUpdateAsync(s => s.SetProperty(u => u.LibraryId, seed.Second));
        var libraries = new LibraryRepository(db);

        async Task<LibraryPublicationReview> ReviewAsync()
        {
            var revision = (await libraries.ClaimMaterializationRevisionAsync(seed.Second, default)).Value;
            return (await evaluator.ReviewPublicationAsync(seed.Second, revision, default)).Value;
        }

        async Task CheckConsumerAsync(string name, string? description, bool featured, params string[] games)
        {
            var shelf = (await consumer.GetCollectionByIdAsync(scope, seed.Collection))
                .ShouldBeOfType<ConsumerLibraryReadResult<ConsumerCollectionReadModel>.Found>().Value;
            shelf.Name.ShouldBe(name);
            shelf.Description.ShouldBe(description);
            shelf.IsFeatured.ShouldBe(featured);
            shelf.ItemCount.ShouldBe(games.Length);
            var page = (await consumer.GetCollectionTitlesPageAsync(scope, seed.Collection, null, ConsumerReleasePreference.Default, 24))
                .ShouldBeOfType<ConsumerLibraryReadResult<PagedList<ConsumerCollectionTitleReadModel>>.Found>().Value;
            page.Items.Select(t => t.TitleName).ShouldBe(games);
        }

        var initial = await ReviewAsync();
        initial.ShelfChanges.ShouldBeEmpty();
        await db.CollectionItems.ExecuteUpdateAsync(s => s.SetProperty(i => i.Note, "Private"));
        (await ReviewAsync()).Revision.ShouldBe(initial.Revision);
        await db.Collections.ExecuteUpdateAsync(s => s.SetProperty(c => c.Name, "Weekend")
            .SetProperty(c => c.Description, "Try First Game"));
        var renamed = await ReviewAsync();
        renamed.Revision.ShouldNotBe(initial.Revision);
        renamed.ShelfChanges.ShouldHaveSingleItem().DetailsChanged.ShouldBeTrue();
        await db.CollectionItems.ExecuteUpdateAsync(s => s.SetProperty(i => i.SortOrder, i => 1 - i.SortOrder));
        var reordered = await ReviewAsync();
        reordered.Revision.ShouldNotBe(renamed.Revision);
        reordered.ShelfChanges.ShouldHaveSingleItem().ContentChanged.ShouldBeTrue();
        await SetAsync(seed.Second, [(seed.Collection, false)]);
        var reviewed = await ReviewAsync();
        reviewed.Revision.ShouldNotBe(reordered.Revision);
        reviewed.AddedGames.ShouldBe(0);
        reviewed.RemovedGames.ShouldBe(0);
        var change = reviewed.ShelfChanges.ShouldHaveSingleItem();
        change.Change.ShouldBe("Updated");
        change.FeaturedChanged.ShouldBeTrue();
        change.ContentChanged.ShouldBeTrue();
        change.LiveCount.ShouldBe(2);
        change.DraftCount.ShouldBe(2);
        await using (var stale = await db.Database.BeginTransactionAsync())
        {
            (await libraries.FlagReviewedPublicationAsync(seed.Second, reordered.Revision, default)).ShouldBeFalse();
            await stale.RollbackAsync();
        }
        await CheckConsumerAsync("Shared Picks", null, true, "Second Game", "First Game");

        await PublishSeedAsync(db, seed.Second);
        await CheckConsumerAsync("Weekend", "Try First Game", false, "First Game", "Second Game");
        (await ReviewAsync()).ShelfChanges.ShouldBeEmpty();
        await db.Users.Where(u => u.Id == seed.User).ExecuteUpdateAsync(s => s.SetProperty(u => u.LibraryId, seed.First));
        await CheckConsumerAsync("Shared Picks", null, true, "First Game");

        // Removing the source must not remove another audience's still-published presentation.
        await db.Collections.ExecuteDeleteAsync();
        await CheckConsumerAsync("Shared Picks", null, true, "First Game");
        var removed = (await ReviewAsync()).ShelfChanges.ShouldHaveSingleItem();
        removed.Change.ShouldBe("Removed");
        removed.Name.ShouldBe("Weekend");
        removed.LiveCount.ShouldBe(2);
    }
}
