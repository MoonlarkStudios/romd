using Romd.Persistence.Libraries;
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using OpenIddict.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Libraries.Queries.GetLibraryTitleVisibility;
using Romd.Admin.Application.Libraries.Queries.ReviewLibraryPublication;
using Romd.Application.Common.Ids;
using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Hashing;
using Romd.Domain.Libraries;
using Romd.Infrastructure.Libraries;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class LibraryExperienceRepositoryTests
{
    [Theory]
    [InlineData(0, null, "Libraries.InvalidLimit")]
    [InlineData(48, "invalid", "Libraries.InvalidCursor")]
    public async Task DraftEvaluation_InvalidPagination_DoesNotClaimPendingUpdates(int limit, string? cursor, string errorCode)
    {
        await SeedEvaluationTitlesAsync(1);
        await using var context = CreateContext();
        await context.Libraries.Where(library => library.Id == 1).ExecuteUpdateAsync(update => update
            .SetProperty(library => library.HasUnclaimedMaterializationUpdates, true));

        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var result = await evaluator.EvaluateAsync(1, DraftEvaluationConfiguration(), "all", null, 0, default, cursor, limit);

        result.FirstError.Code.ShouldBe(errorCode);
        (await context.Libraries.Where(library => library.Id == 1)
            .Select(library => library.HasUnclaimedMaterializationUpdates).SingleAsync()).ShouldBeTrue();
    }

    [Fact]
    public async Task DraftEvaluation_StaleCursor_PreservesTheNewPendingBatch()
    {
        await SeedEvaluationTitlesAsync(4);
        await using var context = CreateContext();
        var configuration = DraftEvaluationConfiguration();
        var evaluator = EvaluationService(context, new BoundedEvaluationCandidates());
        var firstPage = await evaluator.EvaluateAsync(1, configuration, "all", null, 0, default, limit: 1);
        string cursor = firstPage.Value.Page.NextCursor.ShouldNotBeNull();
        await new LibraryRepository(context).MarkUpdatesAvailableByPlatformAsync(1);

        var continuation = await evaluator.EvaluateAsync(1, configuration, "all", null, 0, default, cursor, limit: 1);

        continuation.FirstError.Code.ShouldBe("Libraries.InvalidCursor");
        (await context.Libraries.Where(library => library.Id == 1)
            .Select(library => library.HasUnclaimedMaterializationUpdates).SingleAsync()).ShouldBeTrue();
    }

    [Fact]
    public async Task PublicationReview_UsesLiveOwnedGamesAndSavedRulesAcrossBoundedBatches()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await using (var seed = CreateContext())
        {
            await seed.Libraries.Where(library => library.Id == 1).ExecuteUpdateAsync(update => update
                .SetProperty(library => library.LastMaterializedAt, DateTimeOffset.UtcNow)
                .SetProperty(library => library.MaterializationGeneration, 1));
            seed.MaterializedLibraryTitles.AddRange(new[] { 1, 2 }.Select(titleId => new MaterializedLibraryTitleEntity
            {
                LibraryId = 1,
                TitleId = titleId,
                PlatformId = 1,
                IsVisible = true,
                IsOwned = true,
                Availability = "Playable"
            }));
            seed.Collections.Add(new() { Id = 4, Name = "First shelf", CreatedAt = DateTimeOffset.UtcNow });
            seed.LibraryCollections.Add(new() { LibraryId = 1, CollectionId = 4 });
            seed.CollectionItems.Add(new() { CollectionId = 4, TitleId = 1, AddedAt = DateTimeOffset.UtcNow });
            await seed.SaveChangesAsync();
            await seed.SeedPublishedShelvesAsync(1);
        }
        var commands = new EvaluationScopeInterceptor();
        await using var context = new RomdDbContext(new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(database.ConnectionString).UseOpenIddict().AddInterceptors(commands).Options);
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context), batchSize: 3);
        var libraries = new LibraryRepository(context);
        await libraries.MarkUpdatesAvailableByPlatformAsync(1);
        var handler = new ReviewLibraryPublicationQueryHandler(evaluator, libraries, new EfReadSnapshotTransactionFactory(context),
            Microsoft.Extensions.Logging.Abstractions.NullLogger<ReviewLibraryPublicationQueryHandler>.Instance);

        var review = (await handler.HandleAsync(new(1))).Value;

        review.PublishedGames.ShouldBe(2);
        review.ProjectedGames.ShouldBe(6);
        review.AddedGames.ShouldBe(5);
        review.RemovedGames.ShouldBe(1);
        review.RemovedExamples.ShouldHaveSingleItem().Reason.ShouldBe("ContentRating");
        review.ShelvesEmptiedExamples.ShouldBe(["First shelf"]);
        // The rating policy blocks 1 and 5 before checking files. Preview and review
        // use the same bounded ownership probes without region or language aggregates.
        commands.CandidateScopes.Select(ids => ids.Length).ShouldBe([2, 2, 2]);
        commands.CandidateScopes.SelectMany(ids => ids).ShouldBe([2, 3, 4, 6, 7, 8]);
        commands.ScopePredicateCounts.ShouldBe([1, 1, 1]);
        commands.RegionOrLanguageReads.ShouldBe(0);
        (await libraries.GetByIdAsync(1))!.MaterializationRevision.ShouldBe(review.Revision);

        await using (var writer = CreateContext())
            await new LibraryRepository(writer).MarkUpdatesAvailableByPlatformAsync(1);
        await using var acceptance = await context.Database.BeginTransactionAsync();
        (await libraries.FlagReviewedPublicationAsync(1, review.Revision, default)).ShouldBeFalse();
    }

    [Fact]
    public async Task Visibility_ReadsOnlyTheSelectedTitle_AndSeparatesSavedRulesFromPublication()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await using (var seed = CreateContext())
        {
            await seed.Libraries.Where(library => library.Id == 1).ExecuteUpdateAsync(update => update
                .SetProperty(library => library.LastMaterializedAt, DateTimeOffset.UtcNow)
                .SetProperty(library => library.MaterializationGeneration, 1)
                .SetProperty(library => library.NeedsMaterialization, true));
            seed.MaterializedLibraryTitles.Add(new()
            {
                LibraryId = 1,
                TitleId = 1,
                PlatformId = 1,
                IsVisible = true,
                IsOwned = true,
                Availability = "Playable"
            });
            await seed.SaveChangesAsync();
        }
        var commands = new EvaluationScopeInterceptor();
        await using var context = new RomdDbContext(new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(database.ConnectionString).UseOpenIddict().AddInterceptors(commands).Options);
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var handler = new GetLibraryTitleVisibilityQueryHandler(evaluator, new EfReadSnapshotTransactionFactory(context));

        var excluded = (await handler.HandleAsync(new(1, 1))).Value;
        excluded.TitleId.ShouldBe(IdCoder.Encode(1));
        excluded.HasPublication.ShouldBeTrue();
        excluded.IsPublished.ShouldBeTrue();
        excluded.NeedsPublish.ShouldBeTrue();
        excluded.IsEligible.ShouldBeFalse();
        excluded.Reason.ShouldBe("ContentRating");
        excluded.RatingCategory.ShouldBe("T");
        excluded.RatingAge.ShouldBe(13);
        var absent = (await handler.HandleAsync(new(1, 2))).Value;
        absent.TitleId.ShouldBe(IdCoder.Encode(2));
        absent.IsPublished.ShouldBeFalse();
        absent.IsEligible.ShouldBeTrue();
        absent.IsOwned.ShouldBeTrue();
        commands.CandidateScopes.ShouldHaveSingleItem().ShouldBe([2],
            "the rating excludes title 1 before checking files");
        commands.RegionOrLanguageReads.ShouldBe(0);
        (await handler.HandleAsync(new(1, 999))).FirstError.Code.ShouldBe("Catalog.TitleNotFound");
        context.Database.CurrentTransaction.ShouldBeNull();
    }

    [Fact]
    public async Task DraftEvaluation_RealCandidateBatchesWithDuplicateSources_PreservesCollapsedReleaseEligibility()
    {
        const int titleCount = 300;
        await SeedEvaluationTitlesAsync(titleCount);
        await SeedDuplicateEvaluationSourcesAsync(titleCount);
        var commands = new EvaluationScopeInterceptor();
        await using var context = new RomdDbContext(new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(database.ConnectionString).UseOpenIddict().AddInterceptors(commands).Options);
        var provider = new ObservedMaterializationCandidates(new MaterializationDataProvider(context));
        // The remaining source still asserts the canonical release; ownership and completeness
        // from its duplicate source must survive collapse even though that DAT is excluded.
        var configuration = DraftEvaluationConfiguration() with { ExcludedDatIds = [1] };

        var result = await EvaluationService(context, provider).EvaluateAsync(1, configuration,
            "all", null, 250, default, limit: 100);

        result.IsError.ShouldBeFalse();
        result.Value.SavedCount.ShouldBe(225);
        result.Value.MatchingCount.ShouldBe(225);
        result.Value.AddedCount.ShouldBe(75);
        result.Value.RemovedCount.ShouldBe(75);
        result.Value.RemovalReasons.ShouldHaveSingleItem().ShouldBe(new("Untracked", 75));
        result.Value.Page.Items.Select(item => DecodeEvaluationId(item.Id)).ShouldBe(Enumerable.Range(251, 50));
        result.Value.Page.HasNextPage.ShouldBeFalse();
        foreach (var item in result.Value.Page.Items)
        {
            int id = DecodeEvaluationId(item.Id);
            item.WasEligible.ShouldBe(id % 4 != 1);
            item.IsEligible.ShouldBe(id % 4 != 0);
            item.IsOwned.ShouldBe(item.IsEligible);
            item.IsPlayable.ShouldBe(item.IsEligible);
            item.Reason.ShouldBe(id % 4 == 0 ? "Untracked" : null);
        }

        provider.TitleCounts.ShouldBe([256, 44]);
        provider.CollapsedReleaseCounts.ShouldBe([256, 44]);
        commands.CandidateScopes.Count.ShouldBe(2);
        commands.CandidateScopes[0].ShouldBe(Enumerable.Range(1, 256));
        commands.CandidateScopes[1].ShouldBe(Enumerable.Range(257, 44));
        commands.ScopePredicateCounts.ShouldBe([1, 1]);
        commands.RatingReads.ShouldBe(1);
        commands.ConfigurationReads.ShouldBe(1);
        commands.StandaloneRatingReads.ShouldBe(0);
        commands.RegionOrLanguageReads.ShouldBe(0);
        context.ChangeTracker.Entries().ShouldBeEmpty();
        context.Database.CurrentTransaction.ShouldBeNull();
    }

    [Fact]
    public async Task DraftEvaluation_MixedBatches_ReadsRatingsWithTitlesAndKeepsPartialOwnership()
    {
        await SeedEvaluationTitlesAsync(5);
        await SeedDuplicateEvaluationSourcesAsync(2);
        await using (var seed = CreateContext())
        {
            seed.TitleContentRatings.Add(new()
            {
                TitleId = 1,
                Board = (int)RatingBoard.Pegi,
                Code = "16",
                MinimumAge = 16,
                Designation = (int)RatingDesignation.Rated,
                SourceId = "user",
                CreatedAt = DateTimeOffset.UtcNow
            });
            seed.DatRoms.Add(new()
            {
                DatGameId = 1,
                Name = "missing.nes",
                Size = 1,
                CreatedAt = DateTimeOffset.UtcNow
            });
            await seed.TitleContentRatings.Where(rating => rating.TitleId == 4).ExecuteDeleteAsync();
            await seed.DatRoms.Where(rom => rom.DatGameId == 3 || rom.DatGameId == 4).ExecuteDeleteAsync();
            await seed.SaveChangesAsync();
        }

        var commands = new EvaluationScopeInterceptor();
        await using var context = new RomdDbContext(new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(database.ConnectionString).UseOpenIddict().AddInterceptors(commands).Options);
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context), batchSize: 3);
        var configuration = DraftEvaluationConfiguration() with { IncludeUntrackedTitles = true, ShowMissingGames = true };
        var result = (await evaluator.EvaluateAsync(1, configuration, "all", null, 0, default)).Value;

        result.MatchingCount.ShouldBe(2);
        var items = result.Page.Items;
        items.Select(item => DecodeEvaluationId(item.Id)).ShouldBe([1, 2, 3, 4, 5]);
        items[0].RatingBoard.ShouldBe("Pegi");
        items[0].RatingAge.ShouldBe(16);
        items[0].IsOwned.ShouldBeTrue();
        items[0].IsPlayable.ShouldBeFalse();
        items[1].IsEligible.ShouldBeTrue();
        items[1].IsOwned.ShouldBeFalse();
        items[1].IsPlayable.ShouldBeFalse();
        items[2].Reason.ShouldBe("NoLinkedRelease");
        items[2].RatingCategory.ShouldBe("E");
        items[3].Reason.ShouldBe("UnknownRatingNeedsReview");
        items[3].RatingCategory.ShouldBeNull();
        items[4].Reason.ShouldBe("NoLinkedRelease");
        items[4].RatingCategory.ShouldBe("T");
        commands.CandidateScopes.Count.ShouldBe(2);
        commands.CandidateScopes[0].ShouldBe([1, 2, 3]);
        commands.CandidateScopes[1].ShouldBe([5], "both policies already rejected title 4 for its missing rating");
        commands.SourceSummaryReads.ShouldBe(0);
        commands.RatingReads.ShouldBe(1);
        commands.StandaloneRatingReads.ShouldBe(0);
        commands.RegionOrLanguageReads.ShouldBe(0);
    }

    [Fact]
    public async Task DraftEvaluation_OwnershipRequired_PrefetchesRatingsWithoutGrowingGameScopes()
    {
        await SeedEvaluationTitlesAsync(19);
        await SeedDuplicateEvaluationSourcesAsync(19);
        var commands = new EvaluationScopeInterceptor();
        await using var context = new RomdDbContext(new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(database.ConnectionString).UseOpenIddict().AddInterceptors(commands).Options);
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context), batchSize: 4);
        var config = DraftEvaluationConfiguration() with { ExcludedDatIds = [1] };

        var result = (await evaluator.EvaluateAsync(1, config, "matching", null, 14, default)).Value;

        result.SavedCount.ShouldBe(14);
        result.MatchingCount.ShouldBe(15);
        result.AddedCount.ShouldBe(5);
        result.RemovedCount.ShouldBe(4);
        result.Page.Items.Select(item => DecodeEvaluationId(item.Id)).ShouldBe([15, 17, 18, 19]);
        result.Page.Items.ShouldAllBe(item => item.IsOwned && item.IsPlayable);
        commands.CandidateScopes.Select(scope => scope.Length).ShouldBe([4, 4, 4, 4, 3]);
        commands.CandidateScopes.SelectMany(scope => scope).ShouldBe(Enumerable.Range(1, 19));
        commands.RatingReads.ShouldBe(2);
        commands.StandaloneRatingReads.ShouldBe(0);
        commands.SourceSummaryReads.ShouldBe(0);
        commands.ConfigurationReads.ShouldBe(1);
        context.ChangeTracker.Entries().ShouldBeEmpty();
        context.Database.CurrentTransaction.ShouldBeNull();
    }

    [Fact]
    public async Task DraftEvaluation_BothPoliciesBlockWholeBatches_ExplainsRowsWithoutGameReads()
    {
        await SeedEvaluationTitlesAsync(5);
        await using var context = CreateContext();
        await context.TitleContentRatings.ExecuteDeleteAsync();
        var provider = new BoundedEvaluationCandidates();
        var evaluator = EvaluationService(context, provider, batchSize: 2);
        var result = (await evaluator.EvaluateAsync(1, DraftEvaluationConfiguration(), "excluded",
            null, 0, default)).Value;

        result.SavedCount.ShouldBe(0);
        result.MatchingCount.ShouldBe(0);
        result.Page.Items.Select(item => item.Reason).ShouldBe([
            "UnknownRatingNeedsReview", "UnknownRatingNeedsReview", "UnknownRatingNeedsReview",
            "Untracked", "UnknownRatingNeedsReview"
        ]);
        provider.Batches.ShouldBeEmpty();
    }

    [Fact]
    public async Task DraftEvaluation_ShowMissing_ReadsOwnershipOnlyForEligibleRowsAcrossPages()
    {
        await SeedEvaluationTitlesAsync(9, showMissingGames: true);
        await SeedDuplicateEvaluationSourcesAsync(7);
        var commands = new EvaluationScopeInterceptor();
        await using var context = new RomdDbContext(new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(database.ConnectionString).UseOpenIddict().AddInterceptors(commands).Options);
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context), batchSize: 4);
        var config = DraftEvaluationConfiguration() with { ShowMissingGames = true, ExcludedDatIds = [1] };

        var first = (await evaluator.EvaluateAsync(1, config, "matching", null, 0, default, limit: 2)).Value;
        var second = (await evaluator.EvaluateAsync(1, config, "matching", null, 0, default,
            first.Page.NextCursor.ShouldNotBeNull(), limit: 2)).Value;
        var excluded = (await evaluator.EvaluateAsync(1, config, "excluded", null, 0, default)).Value;

        foreach (var preview in new[] { first, second, excluded })
        {
            preview.SavedCount.ShouldBe(5);
            preview.MatchingCount.ShouldBe(6);
            preview.AddedCount.ShouldBe(2);
            preview.RemovalReasons.ShouldHaveSingleItem().ShouldBe(new("Untracked", 1));
        }
        first.Page.Items.Select(item => DecodeEvaluationId(item.Id)).ShouldBe([1, 2]);
        second.Page.Items.Select(item => DecodeEvaluationId(item.Id)).ShouldBe([3, 5]);
        first.Page.Items.Concat(second.Page.Items).ShouldAllBe(item => item.IsOwned && item.IsPlayable);
        excluded.Page.Items.Select(item => item.Reason).ShouldBe(["Untracked", "Untracked", "NoLinkedRelease"]);
        excluded.Page.Items.ShouldAllBe(item => !item.IsOwned && !item.IsPlayable);
        commands.SourceSummaryReads.ShouldBe(9);
        commands.RatingReads.ShouldBe(9);
        commands.CandidateScopes.Count.ShouldBe(2);
        commands.CandidateScopes[0].ShouldBe([1, 2]);
        commands.CandidateScopes[1].ShouldBe([3, 5]);
        var fullPage = (await evaluator.EvaluateAsync(1, config, "matching", null, 0, default)).Value;
        fullPage.Page.Items.Count.ShouldBe(6);
        commands.CandidateScopes.Count.ShouldBe(4);
        commands.CandidateScopes[2].ShouldBe([1, 2, 3, 5]);
        commands.CandidateScopes[3].ShouldBe([6, 7]);
        context.ChangeTracker.Entries().ShouldBeEmpty();
        context.Database.CurrentTransaction.ShouldBeNull();
    }

    [Fact]
    public async Task DraftEvaluation_ShowMissing_OnlyActiveSourcesCanSatisfyDatRules()
    {
        await SeedEvaluationTitlesAsync(3, showMissingGames: true);
        await SeedDuplicateEvaluationSourcesAsync(3);
        await using var context = CreateContext();
        await context.CatalogSources.Where(source => source.Id == 2)
            .ExecuteUpdateAsync(update => update.SetProperty(source => source.Status, "Disabled"));
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var config = DraftEvaluationConfiguration() with { ShowMissingGames = true, ExcludedDatIds = [1] };
        var result = (await evaluator.EvaluateAsync(1, config, "all", null, 0, default)).Value;

        result.MatchingCount.ShouldBe(0);
        result.RemovalReasons.ShouldHaveSingleItem().ShouldBe(new("ExcludedDat", 2));
        result.Page.Items.Count.ShouldBe(3);
        result.Page.Items.ShouldAllBe(item => item.Reason == "ExcludedDat");
    }

    [Theory]
    [InlineData(false, true, 0, 3)]
    [InlineData(true, false, 2, 0)]
    public async Task DraftEvaluation_OnePolicyRequiresOwnership_KeepsMissingRomDecisions(
        bool savedShowMissing, bool draftShowMissing, int savedCount, int matchingCount)
    {
        await SeedEvaluationTitlesAsync(3, savedShowMissing);
        await SeedDuplicateEvaluationSourcesAsync(3);
        await using var context = CreateContext();
        await context.DatRoms.ExecuteUpdateAsync(update => update.SetProperty(rom => rom.RomFileId, (int?)null));
        var evaluator = EvaluationService(context, new MaterializationDataProvider(context));
        var config = DraftEvaluationConfiguration() with { ShowMissingGames = draftShowMissing };
        var result = (await evaluator.EvaluateAsync(1, config, "all", null, 0, default)).Value;

        result.SavedCount.ShouldBe(savedCount);
        result.MatchingCount.ShouldBe(matchingCount);
        result.Page.Items.Count.ShouldBe(3);
        result.Page.Items.ShouldAllBe(item => !item.IsOwned && !item.IsPlayable);
        result.Page.Items.ShouldAllBe(item => item.Reason == (draftShowMissing ? null : "MissingRom"));
    }

    private async Task SeedDuplicateEvaluationSourcesAsync(int titleCount)
    {
        await using var context = CreateContext();
        var now = DateTimeOffset.UtcNow;
        context.Files.Add(new FileEntityPersistence
        {
            Id = 1,
            Sha256 = Sha256.Parse(new string('1', 64)),
            Size = 1,
            SizeOnDisk = 1,
            CreatedAt = now
        });
        context.StageOriginalRom(new OriginalRomFixture
        {
            Id = 1,
            OriginalFilename = "owned.nes",
            FileId = 1,
            Sha1 = Sha1.Parse(new string('1', 40)),
            Md5 = Md5.Parse(new string('1', 32)),
            Crc32 = Crc32.Parse("11111111"),
            CreatedAt = now
        });
        for (int source = 1; source <= 2; source++)
        {
            context.DatFiles.Add(new DatFileEntity
            {
                Id = source,
                Name = $"Source {source}",
                Description = "Duplicate release assertions",
                Type = "NoIntro",
                PlatformId = 1,
                OriginalFilename = $"source{source}.dat",
                FileId = 1,
                GameCount = titleCount,
                Source = new DatSourceEntity
                {
                    Id = source,
                    CatalogSource = new CatalogSourceEntity { Id = source, Kind = "Dat", Status = "Active" }
                },
                CreatedAt = now
            });
        }
        for (int titleId = 1; titleId <= titleCount; titleId++)
        {
            context.CatalogReleases.Add(new CatalogReleaseEntity
            {
                Id = titleId,
                PlatformId = 1,
                CatalogTitleId = titleId,
                Fingerprint = $"release-{titleId}",
                Name = $"Release {titleId}",
                SourceCount = 2,
                CreatedAt = now,
                UpdatedAt = now
            });
            for (int source = 1; source <= 2; source++)
            {
                int gameId = (titleId - 1) * 2 + source;
                context.SourceEntries.Add(new SourceEntryEntity
                {
                    Id = gameId,
                    CatalogSourceId = source,
                    EntryKey = $"title-{titleId}",
                    Name = $"Game {titleId:D4}",
                    PlatformId = 1,
                    HasLocalPayload = source == 1,
                    CreatedAt = now
                });
                context.DatGames.Add(new DatGameEntity
                {
                    Id = gameId,
                    DatFileId = source,
                    SourceEntryId = gameId,
                    Name = $"Game {titleId:D4}",
                    CreatedAt = now
                });
                context.TitleSourceLinks.Add(new TitleSourceLinkEntity
                {
                    SourceEntryId = gameId,
                    TitleId = titleId,
                    CreatedAt = now
                });
                context.CatalogReleaseSources.Add(new CatalogReleaseSourceEntity
                {
                    CatalogReleaseId = titleId,
                    SourceEntryId = gameId,
                    ProviderClaimKey = gameId.ToString(),
                    AssertedTitleId = titleId
                });
                context.DatRoms.Add(new DatRomEntity
                {
                    DatGameId = gameId,
                    Name = $"game{titleId}.nes",
                    Size = 1,
                    RomFileId = source == 1 ? 1 : null,
                    CreatedAt = now
                });
            }
        }
        await context.PublishOriginalRomsAsync();
        await context.SaveChangesAsync();
    }

    private sealed class ObservedMaterializationCandidates(ILibraryCandidateReader inner) : ILibraryCandidateReader
    {
        public List<int> TitleCounts { get; } = [];
        public List<int> CollapsedReleaseCounts { get; } = [];

        public List<int> ReviewTitleIds { get; } = [];

        public Task<IReadOnlyList<TitleCandidates>> GetCandidatesAsync(LibraryConfiguration config, CancellationToken ct = default)
        {
            ReviewTitleIds.AddRange(config.IncludeTitleIds);
            return inner.GetCandidatesAsync(config, ct);
        }

        public async Task<IReadOnlyDictionary<int, IReadOnlyList<GameCandidate>>> GetPreviewGamesAsync(
            IReadOnlyList<int> titleIds, CancellationToken ct = default)
        {
            ReviewTitleIds.AddRange(titleIds);
            var candidates = await inner.GetPreviewGamesAsync(titleIds, ct);
            TitleCounts.Add(candidates.Count);
            foreach (var (id, games) in candidates)
            {
                games.Count.ShouldBe(2);
                games.Select(candidate => candidate.CatalogReleaseId).Distinct().ShouldHaveSingleItem().ShouldBe(id);
            }
            var titles = candidates.Select(pair => new TitleCandidates(pair.Key, 1, null, [], pair.Value, true)).ToArray();
            CollapsedReleaseCounts.Add(MaterializedLibraryProjectionBuilder.Build(1, titles, LibraryConfiguration.AllOwnedTitles).Releases.Count);
            return candidates;
        }
    }

    private sealed class EvaluationScopeInterceptor : DbCommandInterceptor
    {
        public List<int[]> CandidateScopes { get; } = [];
        public List<int> ScopePredicateCounts { get; } = [];
        public int RatingReads { get; private set; }
        public int ConfigurationReads { get; private set; }
        public int SourceSummaryReads { get; private set; }
        public int StandaloneRatingReads { get; private set; }
        public int RegionOrLanguageReads { get; private set; }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("\"ConfigurationJson\"", StringComparison.Ordinal))
                ConfigurationReads++;
            if (command.CommandText.Contains("\"TitleContentRatings\"", StringComparison.Ordinal))
            {
                RatingReads++;
                if (!command.CommandText.Contains("\"Titles\"", StringComparison.Ordinal))
                    StandaloneRatingReads++;
            }
            if (command.CommandText.Contains("\"DatGameRegions\"", StringComparison.Ordinal) ||
                command.CommandText.Contains("\"DatGameLanguages\"", StringComparison.Ordinal))
                RegionOrLanguageReads++;
            if (command.CommandText.Contains("\"DatGames\"", StringComparison.Ordinal) &&
                command.CommandText.Contains("\"TitleContentRatings\"", StringComparison.Ordinal))
            {
                command.CommandText.ShouldNotContain("\"DatRoms\"");
                command.CommandText.ShouldNotContain("\"CatalogReleaseSources\"");
                SourceSummaryReads++;
            }
            else if (command.CommandText.Contains("\"DatGames\"", StringComparison.Ordinal))
            {
                var scopedIds = command.Parameters.Cast<DbParameter>()
                    .Single(parameter => parameter.Value is IEnumerable<int>);
                CandidateScopes.Add(((IEnumerable<int>)scopedIds.Value!).ToArray());
                ScopePredicateCounts.Add(command.CommandText.Split("@" + scopedIds.ParameterName.TrimStart('@'), StringSplitOptions.None).Length - 1);
            }
            return ValueTask.FromResult(result);
        }
    }
}
