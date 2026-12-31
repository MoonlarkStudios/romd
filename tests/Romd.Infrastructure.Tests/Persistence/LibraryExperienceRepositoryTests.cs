using NSubstitute;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Libraries;
using Romd.Infrastructure.Libraries;
using Romd.Domain.Catalog.Ratings;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using OpenIddict.EntityFrameworkCore;
using Romd.Admin.Application.Libraries.Commands.SetLibraryAttachments;
using Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Consumer.Application.Browse;
using Romd.Consumer.Application.Collections;
using Romd.Consumer.Application.Libraries;
using Romd.Domain.Catalog;
using Romd.Domain.Hashing;
using Romd.Domain.Libraries;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Identity;
using Romd.Persistence.Libraries;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class LibraryExperienceRepositoryTests : IAsyncLifetime
{
    private readonly PostgreSqlTestDatabase database = PostgreSqlTestDatabase.Create();
    private RomdDbContext CreateContext() => new(new DbContextOptionsBuilder<RomdDbContext>()
        .UseNpgsql(database.ConnectionString).UseOpenIddict().Options);

    [Fact]
    public async Task Attachments_SharedAcrossAudiences_FilterContentsAndRespectPlacement()
    {
        var seed = await SeedAsync();
        await SetAsync(seed.First, [(seed.Collection, false)]);
        await SetAsync(seed.Second, [(seed.Collection, true)]);
        await using var context = CreateContext();
        await PublishSeedAsync(context, seed.First);
        await PublishSeedAsync(context, seed.Second);
        var repository = new LibraryExperienceRepository(context);
        var first = await repository.GetAttachmentsAsync(seed.First, default);
        first.Single().VisibleCount.ShouldBe(1);
        first.Single().TotalCount.ShouldBe(2);
        first.Single().LibraryCount.ShouldBe(2);
        first.Single().IsFeatured.ShouldBeFalse();
        var collectionIds = await repository.GetCollectionIdsByLibraryAsync(default);
        collectionIds.Count.ShouldBe(2);
        collectionIds[seed.First].ShouldBe([IdCoder.Encode(seed.Collection)]);
        collectionIds[seed.Second].ShouldBe([IdCoder.Encode(seed.Collection)]);
        (await repository.GetAttachmentsAsync(seed.Second, default)).Single().VisibleCount.ShouldBe(2);

        var pages = LivePreviewPages(context);
        var preview = (await pages.HandleAsync(new(seed.First, seed.Collection))).Value;
        preview.Items.Select(t => t.Name).ShouldBe(["First Game"]);
        var secondPreview = (await pages.HandleAsync(new(seed.Second, seed.Collection))).Value;
        secondPreview.Items.Select(t => t.Name).ShouldBe(["Second Game", "First Game"]);

        var consumer = new CollectionRepository(context, new ConsumerReleaseSelector());
        var consumerRows = (await consumer.GetCollectionsPageAsync(new ConsumerLibraryScope(seed.User), null, null, 100))
            .ShouldBeOfType<ConsumerLibraryReadResult<PagedList<ConsumerCollectionReadModel>>.Found>();
        consumerRows.Value.Items.Single().IsFeatured.ShouldBeFalse();
        consumerRows.Value.Items.Single().ItemCount.ShouldBe(preview.Items.Count);
        var libraryContext = (await new LibraryRepository(context).GetCurrentContextAsync(new ConsumerLibraryScope(seed.User)))
            .ShouldBeOfType<ConsumerLibraryReadResult<ConsumerLibraryContextReadModel>.Found>();
        libraryContext.Value.Counts.CollectionCount.ShouldBe(1);
        libraryContext.Value.FeaturedCollections.ShouldBeEmpty();
    }

    [Fact]
    public async Task Detach_PreservesLiveShelfUntilPublicationAndKeepsSharedCuration()
    {
        var seed = await SeedAsync();
        await SetAsync(seed.First, [(seed.Collection, true)]);
        await SetAsync(seed.Second, [(seed.Collection, true)]);
        await using var context = CreateContext();
        await PublishSeedAsync(context, seed.First);
        await PublishSeedAsync(context, seed.Second);
        await SetAsync(seed.First, []);
        (await context.Collections.CountAsync()).ShouldBe(1);
        (await context.CollectionItems.CountAsync()).ShouldBe(2);
        (await context.LibraryCollections.CountAsync()).ShouldBe(1);
        var consumer = new CollectionRepository(context, new ConsumerReleaseSelector());
        (await consumer.GetCollectionByIdAsync(new ConsumerLibraryScope(seed.User), seed.Collection))
            .ShouldBeOfType<ConsumerLibraryReadResult<ConsumerCollectionReadModel>.Found>().Value.ItemCount.ShouldBe(1);
        await PublishSeedAsync(context, seed.First);
        (await consumer.GetCollectionByIdAsync(new ConsumerLibraryScope(seed.User), seed.Collection))
            .ShouldBeOfType<ConsumerLibraryReadResult<ConsumerCollectionReadModel>.ItemNotFound>();
        var pages = LivePreviewPages(context);
        (await pages.HandleAsync(new(seed.First, seed.Collection))).FirstError.Code.ShouldBe("Collections.NotFound");
        (await pages.HandleAsync(new(seed.Second, seed.Collection))).Value.Items.Count.ShouldBe(2);
    }

    [Fact]
    public async Task Replace_InvalidReferencesOrDuplicates_RetainsPreviousAttachments()
    {
        var seed = await SeedAsync();
        await SetAsync(seed.First, [(seed.Collection, true)]);
        foreach (var invalid in new IReadOnlyList<(int, bool)>[] { [(int.MaxValue, true)], [(seed.Collection, true), (seed.Collection, false)] })
        {
            await using var context = CreateContext();
            var handler = new SetLibraryAttachmentsCommandHandler(new LibraryExperienceRepository(context), new EfUnitOfWork(context), Microsoft.Extensions.Logging.Abstractions.NullLogger<SetLibraryAttachmentsCommandHandler>.Instance);
            var condition = await SetupConditionAsync(context, seed.First);
            (await handler.HandleAsync(new(seed.First, invalid, condition))).FirstError.Type.ShouldBe(ErrorOr.ErrorType.Validation);
        }
        await using var read = CreateContext();
        (await read.LibraryCollections.SingleAsync()).CollectionId.ShouldBe(seed.Collection);
    }

    [Fact]
    public async Task Attachments_EmptyOrInvalidAudience_RemainManageableButNotExposed()
    {
        var seed = await SeedAsync();
        await SetAsync(seed.First, [(seed.Collection, true)]);
        await using var context = CreateContext();
        await context.Libraries.Where(l => l.Id == seed.First).ExecuteUpdateAsync(s => s.SetProperty(l => l.ConfigurationState, "Invalid"));
        var repository = new LibraryExperienceRepository(context);
        (await repository.GetAttachmentsAsync(seed.First, default)).Single().VisibleCount.ShouldBe(0);
        (await LivePreviewPages(context).HandleAsync(new(seed.First, null))).FirstError.Code.ShouldBe("Libraries.InvalidBaseline");
    }

    [Fact]
    public async Task Preview_PendingChanges_PagesPublishedTitlesInCollectionOrderWithoutDuplicates()
    {
        var seed = await SeedAsync();
        await SetAsync(seed.Second, [(seed.Collection, true)]);
        await using var context = CreateContext();
        await PublishSeedAsync(context, seed.Second);
        await context.Libraries.Where(l => l.Id == seed.Second).ExecuteUpdateAsync(s => s.SetProperty(l => l.NeedsMaterialization, true));
        var pages = LivePreviewPages(context);
        var query = new GetLibraryPreviewQuery(seed.Second, seed.Collection, Limit: 1);
        var first = (await pages.HandleAsync(query)).Value;
        first.Items.Select(t => t.Name).ShouldBe(["Second Game"]);
        first.HasNextPage.ShouldBeTrue();
        var page = (await pages.HandleAsync(query with { Cursor = first.NextCursor.ShouldNotBeNull() })).Value;
        page.Items.Select(t => t.Name).ShouldBe(["First Game"]);
        page.HasNextPage.ShouldBeFalse();
        page.NextCursor.ShouldBeNull();
    }

    [Fact]
    public async Task AdminGameLists_UseTheSameResolvedPoster()
    {
        var seed = await SeedAsync();
        await SetAsync(seed.Second, [(seed.Collection, true)]);
        await using var context = CreateContext();
        await PublishSeedAsync(context, seed.Second);
        var titles = await context.Titles.ToDictionaryAsync(title => title.Name);
        int firstTitle = titles["First Game"].Id;
        int secondTitle = titles["Second Game"].Id;
        var now = DateTimeOffset.UtcNow;
        context.Files.Add(new FileEntityPersistence
        {
            Id = 1,
            Sha256 = Sha256.FromBytes(new byte[Sha256.ByteLength]),
            Size = 1,
            SizeOnDisk = 1,
            CreatedAt = now
        });
        foreach (int titleId in new[] { firstTitle, secondTitle })
        {
            context.TitleMedia.Add(new TitleMediaEntity
            {
                TitleId = titleId,
                Type = "Cover",
                FileId = 1,
                SourceId = "igdb",
                IsPrimary = true,
                ContentType = "image/png",
                CreatedAt = now
            });
        }

        context.ArtworkAssets.Add(new ArtworkAssetEntity
        {
            Id = 10,
            TitleId = firstTitle,
            Role = ArtworkRole.Poster,
            SourceId = "steamgriddb",
            ProviderGameId = "game",
            ProviderAssetId = "poster",
            OriginalFileId = 1,
            ContentVersion = "original",
            ContentType = "image/png",
            Width = 600,
            Height = 900,
            IsEligible = true,
            CreatedAt = now,
            Variants = [new ArtworkVariantEntity { AssetId = 10, Name = "poster", FileId = 1, ContentVersion = "v1", ContentType = "image/png", Width = 600, Height = 900 }]
        });
        context.ArtworkSelections.Add(new ArtworkSelectionEntity
        {
            TitleId = firstTitle,
            Role = ArtworkRole.Poster,
            Mode = ArtworkSelectionMode.Pinned,
            PinnedAssetId = 10,
            Revision = 1
        });
        await context.SaveChangesAsync();

        var pages = LivePreviewPages(context);
        var query = new GetLibraryPreviewQuery(seed.Second, seed.Collection, Limit: 10);
        var page = (await pages.HandleAsync(query)).Value;
        page.Items.Select(item => item.Name).ShouldBe(["Second Game", "First Game"]);
        page.Items[0].CoverUrl.ShouldStartWith("/media/");
        page.Items[1].CoverUrl.ShouldBe($"/artwork/{IdCoder.Encode(10)}/poster/v1");

        var collections = new CollectionRepository(context, new ConsumerReleaseSelector());
        var firstPage = (await collections.GetItemPageAsync(seed.Collection, null, 1, default)).Value;
        var firstItem = firstPage.Items.Single();
        firstItem.TitleId.ShouldBe(secondTitle);
        firstItem.PosterUrl.ShouldBe(page.Items[0].CoverUrl);
        firstPage.HasNextPage.ShouldBeTrue();
        firstPage.NextCursor.ShouldNotBeNull();
        var nextPage = (await collections.GetItemPageAsync(seed.Collection, firstPage.NextCursor, 1, default)).Value;
        nextPage.Items.Single().PosterUrl.ShouldBe(page.Items[1].CoverUrl);
        nextPage.HasNextPage.ShouldBeFalse();
        var item = await collections.GetItemDetailAsync(seed.Collection, firstTitle, default);
        item.ShouldNotBeNull();
        item.PosterUrl.ShouldBe(page.Items[1].CoverUrl);
        item.CoverMediaId.ShouldNotBeNull();
        var items = await collections.GetItemDetailsAsync(seed.Collection);
        items.Select(entry => entry.PosterUrl).ShouldBe(page.Items.Select(entry => entry.CoverUrl));

        var candidates = await SeedPreviewCandidatesAsync(context);
        var evaluator = EvaluationService(context, candidates);
        var rules = (await evaluator.EvaluateAsync(seed.Second, new LibraryConfiguration(), "matching", null, 0, default)).Value;
        var handpicked = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly,
            IncludeTitleIds = [firstTitle]
        };
        var selections = (await evaluator.EvaluateAsync(seed.Second, handpicked, "matching", null, 0, default)).Value;
        rules.Page.Items.Select(entry => entry.CoverUrl).ShouldBe(page.Items.Reverse().Select(entry => entry.CoverUrl));
        selections.Page.Items.Single().CoverUrl.ShouldBe(page.Items[1].CoverUrl);

        await context.ArtworkSelections.Where(selection => selection.TitleId == firstTitle)
            .ExecuteUpdateAsync(update => update.SetProperty(selection => selection.Mode, ArtworkSelectionMode.Empty)
                .SetProperty(selection => selection.PinnedAssetId, (int?)null));
        var updated = (await pages.HandleAsync(query)).Value;
        updated.Items[1].CoverUrl.ShouldBeNull();
        var updatedSelections = (await evaluator.EvaluateAsync(seed.Second, handpicked, "matching", null, 0, default)).Value;
        updatedSelections.Page.Items.Single().CoverUrl.ShouldBeNull();
        var updatedItem = await collections.GetItemDetailAsync(seed.Collection, firstTitle, default);
        updatedItem.ShouldNotBeNull();
        updatedItem.PosterUrl.ShouldBeNull();
        updatedItem.CoverMediaId.ShouldBe(item.CoverMediaId);
    }

    [Fact]
    public async Task DraftEvaluation_TrackingToggle_ExplainsRemovalAcrossFullCatalog()
    {
        var seed = await SeedAsync();
        await using var context = CreateContext();
        await context.Libraries.Where(l => l.Id == seed.First).ExecuteUpdateAsync(s => s.SetProperty(
            l => l.ConfigurationJson, System.Text.Json.JsonSerializer.Serialize(
                new LibraryConfiguration { IncludeUntrackedTitles = true })));
        var provider = await SeedPreviewCandidatesAsync(context, trackSecond: false);
        var catalog = Substitute.For<ICatalogProjectionService>();
        catalog.GetPlatformIdsNeedingRebuildAsync(Arg.Any<CancellationToken>()).Returns(Array.Empty<int>());
        var evaluator = new LibraryDraftEvaluator(context, new LibraryRepository(context), provider, catalog);
        var result = await evaluator.EvaluateAsync(seed.First, new LibraryConfiguration(), "removed", null, 0, default);
        result.IsError.ShouldBeFalse();
        result.Value.SavedCount.ShouldBe(2);
        result.Value.MatchingCount.ShouldBe(1);
        result.Value.RemovedCount.ShouldBe(1);
        result.Value.Page.Items.Single().Reason.ShouldBe("Untracked");
        result.Value.Page.Items.Single().PlatformName.ShouldNotBeNullOrEmpty();
        result.Value.RemovalReasons.Single().Reason.ShouldBe("Untracked");
    }

    [Fact]
    public async Task DraftEvaluation_ComparesPoliciesExplainsRemovalAndNeverWrites()
    {
        var seed = await SeedAsync();
        await SetAsync(seed.First, [(seed.Collection, true)]);
        await using var context = CreateContext();
        var provider = await SeedPreviewCandidatesAsync(context);
        var catalog = Substitute.For<ICatalogProjectionService>();
        catalog.GetPlatformIdsNeedingRebuildAsync(Arg.Any<CancellationToken>()).Returns(Array.Empty<int>());
        var evaluator = new LibraryDraftEvaluator(context, new LibraryRepository(context), provider, catalog);
        var configuration = new LibraryConfiguration { ContentRatingPolicy = new() { MaxMinimumAge = 10 } };
        var before = await context.Libraries.AsNoTracking().SingleAsync(l => l.Id == seed.First);
        var result = await evaluator.EvaluateAsync(seed.First, configuration, "removed", null, 0, default);
        result.IsError.ShouldBeFalse();
        result.Value.SavedCount.ShouldBe(2);
        result.Value.MatchingCount.ShouldBe(1);
        result.Value.RemovedCount.ShouldBe(1);
        result.Value.AddedCount.ShouldBe(0);
        var removed = result.Value.Page.Items.Single();
        removed.Reason.ShouldBe("ContentRating");
        removed.RatingCategory.ShouldBe("T");
        removed.RatingAge.ShouldBe(13);
        removed.AttachedCollectionCount.ShouldBe(1);
        result.Value.RemovalReasons.Single().Count.ShouldBe(1);
        var after = await context.Libraries.AsNoTracking().SingleAsync(l => l.Id == seed.First);
        after.UpdatedAt.ShouldBe(before.UpdatedAt);
        after.ConfigurationJson.ShouldBe(before.ConfigurationJson);
        after.NeedsMaterialization.ShouldBe(before.NeedsMaterialization);
        context.ChangeTracker.HasChanges().ShouldBeFalse();
    }

    [Fact]
    public async Task DraftEvaluation_DirtyCatalog_DoesNotReturnPartialCounts()
    {
        var seed = await SeedAsync();
        await using var context = CreateContext();
        var provider = Substitute.For<ILibraryCandidateReader>();
        var catalog = Substitute.For<ICatalogProjectionService>();
        catalog.GetPlatformIdsNeedingRebuildAsync(Arg.Any<CancellationToken>()).Returns(new[] { 1 });
        var evaluator = new LibraryDraftEvaluator(context, new LibraryRepository(context), provider, catalog);
        var result = await evaluator.EvaluateAsync(seed.First, new(), "matching", null, 0, default);
        result.FirstError.Code.ShouldBe("Libraries.CatalogUpdating");
        await provider.DidNotReceive().GetPreviewGamesAsync(Arg.Any<IReadOnlyList<int>>(), Arg.Any<CancellationToken>());
        await provider.DidNotReceive().GetCandidatesAsync(Arg.Any<LibraryConfiguration>(), Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task DraftEvaluation_InvalidPolicy_IsRejectedBeforeReadingCandidates()
    {
        await using var context = CreateContext();
        var provider = Substitute.For<ILibraryCandidateReader>();
        var evaluator = new LibraryDraftEvaluator(context, new LibraryRepository(context), provider,
            Substitute.For<ICatalogProjectionService>());
        var result = await evaluator.EvaluateAsync(1,
            new() { ContentRatingPolicy = new() { MaxMinimumAge = -1 } }, "matching", null, 0, default);
        result.FirstError.Code.ShouldBe("Libraries.InvalidConfiguration");
        await provider.DidNotReceive().GetPreviewGamesAsync(Arg.Any<IReadOnlyList<int>>(), Arg.Any<CancellationToken>());
        await provider.DidNotReceive().GetCandidatesAsync(Arg.Any<LibraryConfiguration>(), Arg.Any<CancellationToken>());
    }

    private static GetLibraryPreviewQueryHandler LivePreviewPages(RomdDbContext context) =>
        AudiencePages(context, EvaluationService(context, new MaterializationDataProvider(context)));

    private static async Task<ILibraryCandidateReader> SeedPreviewCandidatesAsync(RomdDbContext context, bool trackSecond = true)
    {
        var ids = await context.Titles.OrderBy(title => title.Id).Select(title => title.Id).ToArrayAsync();
        var now = DateTimeOffset.UtcNow;
        foreach (int id in ids)
        {
            if (trackSecond || id == ids[0])
                context.TrackedTitles.Add(new() { TitleId = id, CreatedAt = now, UpdatedAt = now });
            context.TitleContentRatings.Add(new()
            {
                TitleId = id,
                Board = (int)RatingBoard.Esrb,
                Code = id == ids[0] ? "E" : "T",
                MinimumAge = id == ids[0] ? 0 : 13,
                Designation = (int)RatingDesignation.Rated,
                SourceId = "user",
                CreatedAt = now
            });
        }
        await context.SaveChangesAsync();

        var provider = Substitute.For<ILibraryCandidateReader>();
        provider.GetPreviewGamesAsync(Arg.Is<IReadOnlyList<int>>(batch => batch.SequenceEqual(ids)), Arg.Any<CancellationToken>())
            .Returns(ids.ToDictionary(id => id,
                id => (IReadOnlyList<GameCandidate>)[new GameCandidate(id, id, 1, null, true, true, [1], [], [])]));
        return provider;
    }

    // Republish the fixture's game selection unchanged through the real activation transaction.
    private static async Task PublishSeedAsync(RomdDbContext context, int libraryId)
    {
        var repository = new LibraryRepository(context);
        var library = (await repository.GetByIdAsync(libraryId)).ShouldNotBeNull();
        var titles = await context.MaterializedLibraryTitles.Where(t => t.LibraryId == libraryId)
            .Select(t => new MaterializedLibraryTitle(t.LibraryId, t.TitleId, t.PlatformId, t.Genre, t.IsVisible,
                t.IsOwned, t.IsPlayable, t.EligibleReleaseCount, t.PlayableReleaseCount, t.ExposedReleaseCount,
                LibraryTitleAvailability.Playable)).ToArrayAsync();
        await using var transaction = await context.Database.BeginTransactionAsync();
        (await repository.StageMaterializedProjectionsAndActivateAsync(
            libraryId, new(titles, []), titles.Length, library.MaterializationRevision)).ShouldBeTrue();
        await transaction.CommitAsync();
    }

    private static async Task<RevisionPrecondition> SetupConditionAsync(RomdDbContext db, int libraryId)
    {
        var revision = await db.Libraries.Where(l => l.Id == libraryId).Select(l => l.MaterializationRevision).SingleAsync();
        return RevisionPrecondition.For(revision.ToString());
    }

    private async Task SetAsync(int libraryId, IReadOnlyList<(int, bool)> items)
    {
        await using var context = CreateContext();
        var handler = new SetLibraryAttachmentsCommandHandler(new LibraryExperienceRepository(context), new EfUnitOfWork(context), Microsoft.Extensions.Logging.Abstractions.NullLogger<SetLibraryAttachmentsCommandHandler>.Instance);
        var condition = await SetupConditionAsync(context, libraryId);
        var result = await handler.HandleAsync(new(libraryId, items, condition));
        result.IsError.ShouldBeFalse();
    }

    private async Task<(int First, int Second, int Collection, Guid User)> SeedAsync()
    {
        await using var context = CreateContext();
        await context.Database.MigrateAsync();
        var first = LibraryEntity.FromDomain(Library.CreateNew("Kids", new LibraryConfiguration(), now: DateTimeOffset.UnixEpoch));
        var second = LibraryEntity.FromDomain(Library.CreateNew("Everyone", new LibraryConfiguration(), now: DateTimeOffset.UnixEpoch));
        foreach (var library in new[] { first, second })
        {
            library.NeedsMaterialization = false;
            library.MaterializationGeneration = 1;
            library.LastMaterializedAt = DateTimeOffset.UnixEpoch;
        }
        context.Libraries.AddRange(first, second);
        var user = Guid.NewGuid();
        var platform = new PlatformEntity { Name = "NES", Ownership = Romd.Domain.ReferenceData.ReferenceOwnership.Romd, BuiltInVersion = 1, BaseName = "NES", BaseCompactLabel = "NES", CanonicalKey = "NES", ShortName = "NES", CreatedAt = DateTimeOffset.UtcNow, CreatedByUserId = user };
        context.Platforms.Add(platform);
        var collection = new CollectionEntity { Name = "Shared Picks", CreatedAt = DateTimeOffset.UtcNow, CreatedByUserId = user };
        context.Collections.Add(collection);
        await context.SaveChangesAsync();
        context.Users.Add(new RomdUser { Id = user, UserName = "family", LibraryId = first.Id, CreatedAt = DateTimeOffset.UtcNow });
        var titles = new[] { "First Game", "Second Game" }.Select(name => new TitleEntity
        {
            Name = name,
            EnrichmentStatus = "Pending",
            NormalizedName = name.ToLowerInvariant(),
            PlatformId = platform.Id,
            CreatedAt = DateTimeOffset.UtcNow,
            CreatedByUserId = user
        }).ToArray();
        context.Titles.AddRange(titles);
        await context.SaveChangesAsync();
        for (int i = 0; i < titles.Length; i++)
        {
            context.CollectionItems.Add(new CollectionItemEntity { CollectionId = collection.Id, TitleId = titles[i].Id, SortOrder = 1 - i, AddedAt = DateTimeOffset.UtcNow });
            foreach (var library in i == 0 ? new[] { first, second } : new[] { second })
                context.MaterializedLibraryTitles.Add(new MaterializedLibraryTitleEntity
                {
                    LibraryId = library.Id,
                    TitleId = titles[i].Id,
                    PlatformId = platform.Id,
                    IsVisible = true,
                    IsOwned = true,
                    IsPlayable = true,
                    EligibleReleaseCount = 1,
                    PlayableReleaseCount = 1,
                    ExposedReleaseCount = 1,
                    Availability = "Complete"
                });
        }
        await context.SaveChangesAsync();
        return (first.Id, second.Id, collection.Id, user);
    }

    public Task InitializeAsync() => Task.CompletedTask;

    public Task DisposeAsync() => database.DisposeAsync().AsTask();
}
