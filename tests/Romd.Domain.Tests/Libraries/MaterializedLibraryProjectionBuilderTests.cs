using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Libraries;
using Shouldly;
using Xunit;

namespace Romd.Domain.Tests.Libraries;

public sealed class MaterializedLibraryProjectionBuilderTests
{
    [Theory]
    [InlineData(LibraryTitleSelectionMode.IncludeOnly)]
    [InlineData(LibraryTitleSelectionMode.Builder)]
    public void OngoingFilters_UniteOverlappingMatchesAndRespectAudienceLimits(LibraryTitleSelectionMode mode)
    {
        var title = NewTitle(100, NewCandidate(1, 1, true, true)) with
        {
            PlatformId = 7,
            CatalogGenre = "Racing",
            Genre = "Puzzle",
            HasLocalPayload = true
        };
        var rules = new CatalogRuleSet([new(7, null, false), new(null, "Racing", true)], []);
        var config = new LibraryConfiguration { TitleSelectionMode = mode, CatalogRules = rules };
        config.RequiresPublicationReview().ShouldBeTrue();
        config.HasOpenSelection().ShouldBeTrue();
        config.CanBoundSelection().ShouldBeFalse();
        MaterializedLibraryProjectionBuilder.Build(9, [title], config).Titles.Count.ShouldBe(1);
        rules.Includes(title with { PlatformId = 8 }).ShouldBeTrue();
        rules.Includes(title with { PlatformId = 8, HasLocalPayload = false }).ShouldBeFalse();
        MaterializedLibraryProjectionBuilder.GetTitleBlockReason(title, config with { AllowedGenres = ["Racing"] })
            .ShouldBe("Genre");
        var skipped = config with { CatalogRules = rules with { Skipped = [100] } };
        MaterializedLibraryProjectionBuilder.IsSelected(title, skipped).ShouldBeFalse();
        var pin = skipped with { IncludeTitleIds = [100] };
        MaterializedLibraryProjectionBuilder.IsSelected(title, pin).ShouldBeTrue();
        foreach (var policy in new[] { config, pin })
        {
            bool allowed = policy == pin && mode == LibraryTitleSelectionMode.Builder;
            MaterializedLibraryProjectionBuilder.GetTitleBlockReason(title with { IsTracked = false }, policy)
                .ShouldBe(allowed ? null : "Untracked");
            MaterializedLibraryProjectionBuilder.GetTitleBlockReason(title with { ContentRatings = [] }, policy)
                .ShouldBe(allowed ? null : "UnknownRatingNeedsReview");
        }
        LibraryConfigurationValidator.Validate(config with { TitleSelectionMode = LibraryTitleSelectionMode.Rules })
            .ShouldNotBeNull();
    }

    [Fact]
    public void Builder_CombinesGroupsAndAllowsIndividualGenreExceptions()
    {
        var included = new LibraryInput(2, LibrarySourceMode.Published, LibraryInputRole.Include);
        var required = new LibraryInput(3, LibrarySourceMode.LiveRules, LibraryInputRole.Require);
        var excluded = new LibraryInput(4, LibrarySourceMode.Published, LibraryInputRole.Exclude);
        var t = NewTitle(100, NewCandidate(1, 1, true, true)) with
        {
            Genre = "RPG",
            CollectionIds = [1, 2],
            MatchedInputs = [included, required]
        };
        var config = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            SourceCollectionIds = [1],
            RequiredCollectionIds = [2],
            ExcludedCollectionIds = [3],
            LibraryInputs = [included, required, excluded],
            IncludeMatchingGames = true,
            MatchingGenres = ["RPG"],
            AllowedGenres = ["RPG"]
        };
        string? Reason(TitleCandidates facts) => MaterializedLibraryProjectionBuilder.GetTitleBlockReason(facts, config);
        Reason(t).ShouldBeNull();
        Reason(t with { CollectionIds = [2], MatchedInputs = [required] }).ShouldBeNull();
        Reason(t with { CollectionIds = [1] }).ShouldBe("OutsideRequiredCollection");
        Reason(t with { CollectionIds = [1, 2, 3] }).ShouldBe("ExcludedCollection");
        Reason(t with { MatchedInputs = [included] }).ShouldBe("OutsideRequiredLibrary");
        Reason(t with { MatchedInputs = [required, excluded] }).ShouldBe("ExcludedLibrary");
        MaterializedLibraryProjectionBuilder.GetTitleBlockReason(t with { Genre = "Puzzle" },
            config with { IncludeTitleIds = [100] }).ShouldBeNull();
        LibraryConfigurationValidator.Validate(config with { LibraryInputs = [included, included] }).ShouldNotBeNull();
        LibraryConfigurationValidator.Validate(config with { RequiredCollectionIds = [1] }).ShouldNotBeNull();
    }

    [Fact]
    public void Build_Collections_AllowancesCrossAudienceLimitsAndRespectRequiredParent()
    {
        var selected = NewTitle(100, NewCandidate(1, 1, true, true)) with { CollectionIds = [1, 2], SourceMemberId = 7 };
        var addition = NewTitle(101, NewCandidate(2, 2, true, true)) with { SourceMemberId = 7 };
        var config = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            SourceLibraryId = 7,
            SourceCollectionIds = [1, 2],
            IncludeTitleIds = [101]
        };
        MaterializedLibraryProjectionBuilder.Build(9, [selected, addition], config)
            .Titles.Select(t => t.TitleId).ShouldBe([100, 101]);
        foreach (var title in new[] { selected, addition })
        {
            MaterializedLibraryProjectionBuilder.GetTitleBlockReason(title with { SourceMemberId = null }, config)
                .ShouldBe("OutsideSourceLibrary");
            MaterializedLibraryProjectionBuilder.GetTitleBlockReason(title with { IsTracked = false }, config)
                .ShouldBe(title == selected ? "Untracked" : null);
            MaterializedLibraryProjectionBuilder.GetTitleBlockReason(title with { ContentRatings = [] }, config)
                .ShouldBe(title == selected ? "UnknownRatingNeedsReview" : null);
        }
        MaterializedLibraryProjectionBuilder.GetTitleBlockReason(selected, config with { ExcludeTitleIds = [100] })
            .ShouldBe("ManualExclude");
        MaterializedLibraryProjectionBuilder.GetTitleBlockReason(selected, config with { SourceCollectionIds = [] })
            .ShouldBe("OutsideSourceCollections");
    }

    [Fact]
    public void Builder_AllowsOnlyNamedGamesAcrossLimitsWhileEnforcingExclusionsClassificationAndReleaseChecks()
    {
        var game = NewTitle(100, NewCandidate(1, 1, true, true)) with
        {
            IsTracked = false,
            ContentRatings = [Rating(RatingBoard.Pegi, "PEGI 12", 12)]
        };
        var config = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            IncludeAllTitles = true,
            AllowedPlatformIds = [2],
            AllowedGenres = ["Racing"],
            ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 7 },
            IncludeTitleIds = [100]
        };
        MaterializedLibraryProjectionBuilder.AudienceBlocks(game, config)
            .ShouldBe(["Untracked", "SystemScope", "ContentRating", "Genre"]);
        MaterializedLibraryProjectionBuilder.Build(9, [game, game with { TitleId = 101 }], config)
            .Titles.Single().TitleId.ShouldBe(100);
        MaterializedLibraryProjectionBuilder.GetTitleBlockReason(game with { ContentRatings = [] }, config).ShouldBeNull();
        MaterializedLibraryProjectionBuilder.GetTitleBlockReason(game with { TitleId = 101 }, config).ShouldBe("Untracked");
        MaterializedLibraryProjectionBuilder.GetTitleBlockReason(game, config with { ExcludeTitleIds = [100] })
            .ShouldBe("ManualExclude");
        var refusal = game.ContentRatings.Single() with { Designation = RatingDesignation.RefusedClassification, MinimumAge = null };
        MaterializedLibraryProjectionBuilder.GetTitleBlockReason(game with { ContentRatings = [refusal] }, config)
            .ShouldBe("RefusedClassification");
        MaterializedLibraryProjectionBuilder.GetExclusionReason(game, config with { ExcludedDatIds = [1] })
            .ShouldBe("ExcludedDat");
        MaterializedLibraryProjectionBuilder.GetExclusionReason(game with { Candidates = [] }, config).ShouldBe("NoLinkedRelease");
        MaterializedLibraryProjectionBuilder.GetExclusionReason(game with { Candidates = [NewCandidate(1, 1, false, false)] }, config)
            .ShouldBe("MissingRom");
    }

    [Fact]
    public void Validate_CollectionSelection_UsesAnImmutableDistinctSetAndRejectsAmbiguousInputs()
    {
        var ids = new List<int> { 5, 2 };
        var config = new LibraryConfiguration { TitleSelectionMode = LibraryTitleSelectionMode.Builder, SourceCollectionIds = ids };
        ids.Clear();
        config.SourceCollectionIds.ShouldBe([2, 5]);
        LibraryConfigurationValidator.Validate(config).ShouldBeNull();
        LibraryConfigurationValidator.Validate(config with { SourceCollectionIds = [] }).ShouldBeNull();
        LibraryConfigurationValidator.Validate(config with { SourceCollectionIds = [1, 1] }).ShouldNotBeNull();
        LibraryConfigurationValidator.Validate(config with { SourceCollectionIds = Enumerable.Range(1, 501).ToArray() }).ShouldNotBeNull();
        LibraryConfigurationValidator.Validate(config with { AllowedGenres = ["RPG"] }).ShouldBeNull();
        LibraryConfigurationValidator.Validate(config with { AllowedPlatformIds = [1] }).ShouldBeNull();
        LibraryConfigurationValidator.Validate(config with { IncludeTitleIds = [2], ExcludeTitleIds = [2] }).ShouldNotBeNull();
        LibraryConfigurationValidator.Validate(config with { TitleSelectionMode = LibraryTitleSelectionMode.Rules }).ShouldNotBeNull();
        LibraryConfigurationValidator.Validate(config with { TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly }).ShouldNotBeNull();
    }

    [Fact]
    public void Build_SystemOutsideScope_ExcludesAndExplainsConsistently()
    {
        var title = NewTitle(NewCandidate(1, 1, true, true));
        var config = new LibraryConfiguration { AllowedPlatformIds = [999] };
        MaterializedLibraryProjectionBuilder.Build(7, [title], config).Titles.ShouldBeEmpty();
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title, config).ShouldBe("SystemScope");
    }

    [Fact]
    public void Explain_MissingPayloadAndNoLinkedRelease_AreDistinct()
    {
        var title = NewTitle(NewCandidate(1, 1, false, false));
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title, new()).ShouldBe("MissingRom");
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title with { Candidates = [] }, new()).ShouldBe("NoLinkedRelease");
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title, new() { ShowMissingGames = true }).ShouldBeNull();
    }

    [Fact]
    public void GetSourceExclusionReason_IncludingMissingGames_AgreesWithFullReleaseCollapse()
    {
        var owned = NewCandidate(1, 1, true, true, catalogReleaseId: 10);
        var duplicate = NewCandidate(2, 2, false, false, catalogReleaseId: 10);
        var separate = NewCandidate(3, 2, false, false);
        var titles = new[] { NewTitle(), NewTitle(owned), NewTitle(duplicate), NewTitle(owned, duplicate),
            NewTitle(owned, separate), NewTitle(duplicate, separate) };
        foreach (var title in titles)
        {
            var sources = title.Candidates.Select(game => game.DatFileId).Distinct().ToArray();
            foreach (var excluded in new int[][] { [], [1], [2], [1, 2] })
            {
                var config = new LibraryConfiguration { ShowMissingGames = true, ExcludedDatIds = excluded };
                var reason = MaterializedLibraryProjectionBuilder.GetSourceExclusionReason(sources, config);
                reason.ShouldBe(MaterializedLibraryProjectionBuilder.GetExclusionReason(title, config));
                (reason is null).ShouldBe(MaterializedLibraryProjectionBuilder.Build(1, [title], config).Titles.Any());
            }
        }
    }

    [Fact]
    public void GetSourceExclusionReason_OwnershipRequired_RejectsIncompleteFacts() =>
        Should.Throw<ArgumentException>(() => MaterializedLibraryProjectionBuilder.GetSourceExclusionReason([1], new()));

    [Fact]
    public void GetReleaseExclusionReason_UnownedSources_PreservesMissingAndExcludedReasons()
    {
        var excluded = NewCandidate(1, 1, false, false, catalogReleaseId: 10);
        var allowed = NewCandidate(2, 2, false, false, catalogReleaseId: 10);
        var config = new LibraryConfiguration { ExcludedDatIds = [1] };

        MaterializedLibraryProjectionBuilder.GetReleaseExclusionReason([excluded], config).ShouldBe("ExcludedDat");
        MaterializedLibraryProjectionBuilder.GetReleaseExclusionReason([allowed, excluded], config).ShouldBe("MissingRom");
        MaterializedLibraryProjectionBuilder.GetReleaseExclusionReason(
            [excluded, allowed with { CatalogReleaseId = null }], config).ShouldBe("MissingRom");
    }

    [Fact]
    public void GetExclusionReason_DuplicateSources_CombinesOwnershipOnlyWithinOneRelease()
    {
        var owned = NewCandidate(1, 1, true, true, catalogReleaseId: 10);
        var missing = NewCandidate(2, 2, false, false, catalogReleaseId: 10);
        var config = new LibraryConfiguration { ExcludedDatIds = [1] };

        var shared = NewTitle(owned, missing);
        MaterializedLibraryProjectionBuilder.GetExclusionReason(shared, config).ShouldBeNull();
        MaterializedLibraryProjectionBuilder.Build(7, [shared], config).Titles.Single().IsPlayable.ShouldBeTrue();

        var distinct = NewTitle(owned, missing with { CatalogReleaseId = 20 });
        MaterializedLibraryProjectionBuilder.GetExclusionReason(distinct, config).ShouldBe("MissingRom");
        MaterializedLibraryProjectionBuilder.Build(7, [distinct], config).Titles.ShouldBeEmpty();
    }

    [Fact]
    public void GetExclusionReason_EmptySourceList_DoesNotOverrideAnExcludedDuplicate()
    {
        var owned = NewCandidate(1, 1, true, true, catalogReleaseId: 10);
        var title = NewTitle(owned, owned with { DatGameId = 2, SourceDatFileIds = [] });
        var config = new LibraryConfiguration { ExcludedDatIds = [1] };

        MaterializedLibraryProjectionBuilder.GetExclusionReason(title, config).ShouldBe("ExcludedDat");
        MaterializedLibraryProjectionBuilder.Build(7, [title], config).Titles.ShouldBeEmpty();
    }

    [Fact]
    public void Build_EligibleTitle_PreservesEligibleAndBlockedReleaseRows()
    {
        var title = NewTitle(
            NewCandidate(datGameId: 1, datFileId: 1, hasOwnedRoms: true, isComplete: true),
            NewCandidate(datGameId: 2, datFileId: 1, hasOwnedRoms: false, isComplete: false),
            NewCandidate(datGameId: 3, datFileId: 99, hasOwnedRoms: true, isComplete: true));
        var config = new LibraryConfiguration
        {
            ExcludedDatIds = [99],
            ShowMissingGames = true
        };

        var projection = MaterializedLibraryProjectionBuilder.Build(7, [title], config);

        var materializedTitle = projection.Titles.Single();
        materializedTitle.LibraryId.ShouldBe(7);
        materializedTitle.TitleId.ShouldBe(title.TitleId);
        materializedTitle.IsVisible.ShouldBeTrue();
        materializedTitle.IsOwned.ShouldBeTrue();
        materializedTitle.IsPlayable.ShouldBeTrue();
        materializedTitle.EligibleReleaseCount.ShouldBe(2);
        materializedTitle.PlayableReleaseCount.ShouldBe(1);
        materializedTitle.ExposedReleaseCount.ShouldBe(2);
        materializedTitle.Availability.ShouldBe(LibraryTitleAvailability.Playable);

        projection.Releases.Count.ShouldBe(3);
        projection.Releases.Count(release => release.IsExposed).ShouldBe(materializedTitle.ExposedReleaseCount);
        projection.Releases
            .Where(release => release.IsExposed)
            .ShouldAllBe(release => release.IsEligible && !release.IsBlocked);

        var playableRelease = projection.Releases.Single(release => release.DatGameId == 1);
        playableRelease.IsPlayable.ShouldBeTrue();
        playableRelease.IsComplete.ShouldBeTrue();
        playableRelease.IsExposed.ShouldBeTrue();
        playableRelease.ExposureReason.ShouldBe("ExposedDefault");

        var incompleteRelease = projection.Releases.Single(release => release.DatGameId == 2);
        incompleteRelease.IsEligible.ShouldBeTrue();
        incompleteRelease.IsComplete.ShouldBeFalse();
        incompleteRelease.IsPlayable.ShouldBeFalse();
        incompleteRelease.IsExposed.ShouldBeTrue();
        incompleteRelease.ExposureReason.ShouldBe("ExposedDefault");

        var blockedRelease = projection.Releases.Single(release => release.DatGameId == 3);
        blockedRelease.IsEligible.ShouldBeFalse();
        blockedRelease.IsBlocked.ShouldBeTrue();
        blockedRelease.IsExposed.ShouldBeFalse();
        blockedRelease.BlockReason.ShouldBe("ExcludedDat");
        blockedRelease.ExposureReason.ShouldBe("ExcludedDat");
    }

    [Fact]
    public void Build_IneligibleMissingRelease_IsNotExposedAndHasExposureReason()
    {
        var title = NewTitle(
            NewCandidate(datGameId: 1, datFileId: 1, hasOwnedRoms: true, isComplete: true),
            NewCandidate(datGameId: 2, datFileId: 1, hasOwnedRoms: false, isComplete: false));
        var config = new LibraryConfiguration
        {
            ShowMissingGames = false
        };

        var projection = MaterializedLibraryProjectionBuilder.Build(7, [title], config);

        var missingRelease = projection.Releases.Single(release => release.DatGameId == 2);
        missingRelease.IsEligible.ShouldBeFalse();
        missingRelease.IsBlocked.ShouldBeTrue();
        missingRelease.IsExposed.ShouldBeFalse();
        missingRelease.BlockReason.ShouldBe("MissingRom");
        missingRelease.ExposureReason.ShouldBe("MissingRom");
    }

    [Fact]
    public void Build_DuplicateReleaseIdentity_CollapsesToSingleRelease()
    {
        var title = NewTitle(
            NewCandidate(datGameId: 1, catalogReleaseId: 10, datFileId: 1, hasOwnedRoms: true, isComplete: true),
            NewCandidate(datGameId: 2, catalogReleaseId: 10, datFileId: 2, hasOwnedRoms: true, isComplete: true));
        var config = new LibraryConfiguration { ShowMissingGames = true };

        var projection = MaterializedLibraryProjectionBuilder.Build(7, [title], config);

        projection.Releases.Count.ShouldBe(1);
        projection.Releases.Single().DatGameId.ShouldBe(1);
        projection.Titles.Single().EligibleReleaseCount.ShouldBe(1);
        projection.Titles.Single().PlayableReleaseCount.ShouldBe(1);
    }

    [Fact]
    public void Build_DuplicateReleaseIdentity_ExcludedOnlyWhenAllSourceDatsExcluded()
    {
        var title = NewTitle(
            NewCandidate(datGameId: 1, catalogReleaseId: 10, datFileId: 1, hasOwnedRoms: true, isComplete: true),
            NewCandidate(datGameId: 2, catalogReleaseId: 10, datFileId: 99, hasOwnedRoms: true, isComplete: true),
            NewCandidate(datGameId: 3, catalogReleaseId: 20, datFileId: 2, hasOwnedRoms: true, isComplete: true));

        var partiallyExcluded = MaterializedLibraryProjectionBuilder.Build(
            7,
            [title],
            new LibraryConfiguration
            {
                ExcludedDatIds = [99],
                ShowMissingGames = true
            });

        var partiallyExcludedRelease = partiallyExcluded.Releases.Single(release => release.DatGameId == 1);
        partiallyExcludedRelease.IsExposed.ShouldBeTrue();
        partiallyExcludedRelease.BlockReason.ShouldBeNull();

        var fullyExcluded = MaterializedLibraryProjectionBuilder.Build(
            7,
            [title],
            new LibraryConfiguration
            {
                ExcludedDatIds = [1, 99],
                ShowMissingGames = true
            });

        var fullyExcludedRelease = fullyExcluded.Releases.Single(release => release.DatGameId == 1);
        fullyExcludedRelease.IsExposed.ShouldBeFalse();
        fullyExcludedRelease.BlockReason.ShouldBe("ExcludedDat");
    }

    [Fact]
    public void Build_UnknownRatingDefaultPolicy_HidesTitle()
    {
        var title = NewTitle(
            [],
            NewCandidate(datGameId: 1, datFileId: 1, hasOwnedRoms: true, isComplete: true));

        var projection = MaterializedLibraryProjectionBuilder.Build(7, [title], new LibraryConfiguration());

        projection.Titles.ShouldBeEmpty();
        projection.Releases.ShouldBeEmpty();
    }

    [Fact]
    public void Build_IncludeTitleIds_DoesNotBypassContentRatingPolicy()
    {
        var title = NewTitle(
            100,
            [Rating(RatingBoard.Esrb, "M", 17)],
            NewCandidate(datGameId: 1, datFileId: 1, hasOwnedRoms: true, isComplete: true));
        var config = new LibraryConfiguration
        {
            IncludeTitleIds = [100],
            AllowedGenres = ["Puzzle"],
            ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 12 }
        };

        var projection = MaterializedLibraryProjectionBuilder.Build(7, [title], config);

        projection.Titles.ShouldBeEmpty();
        projection.Releases.ShouldBeEmpty();
    }

    [Fact]
    public void Build_IncludeTitleIds_BypassesCurationFiltersAfterRatingGate()
    {
        var title = NewTitle(
            100,
            [Rating(RatingBoard.Esrb, "E", 0)],
            NewCandidate(datGameId: 1, datFileId: 1, hasOwnedRoms: true, isComplete: true));
        var config = new LibraryConfiguration
        {
            IncludeTitleIds = [100],
            AllowedGenres = ["Puzzle"],
            ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 0 }
        };

        var projection = MaterializedLibraryProjectionBuilder.Build(7, [title], config);

        projection.Titles.Single().TitleId.ShouldBe(100);
        projection.Releases.Single().TitleId.ShouldBe(100);
    }

    [Fact]
    public void Build_ShowMissingGamesFalse_UnownedOnlyTitleIsHidden()
    {
        var title = NewTitle(
            NewCandidate(datGameId: 1, datFileId: 1, hasOwnedRoms: false, isComplete: false));

        var projection = MaterializedLibraryProjectionBuilder.Build(7, [title], new LibraryConfiguration());

        projection.Titles.ShouldBeEmpty();
        projection.Releases.ShouldBeEmpty();
    }

    [Fact]
    public void Build_TitleSelectionModeIncludeOnly_HidesTitlesOutsideIncludeList()
    {
        var includedTitle = NewTitle(
            titleId: 100,
            NewCandidate(datGameId: 1, datFileId: 1, hasOwnedRoms: true, isComplete: true));
        var hiddenTitle = NewTitle(
            titleId: 200,
            NewCandidate(datGameId: 2, datFileId: 1, hasOwnedRoms: true, isComplete: true));
        var config = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly,
            IncludeTitleIds = [100]
        };

        var projection = MaterializedLibraryProjectionBuilder.Build(
            7,
            [includedTitle, hiddenTitle],
            config);

        projection.Titles.Single().TitleId.ShouldBe(100);
        projection.Releases.Single().TitleId.ShouldBe(100);
    }

    [Fact]
    public void AssertReleaseInvariants_PlayableButIneligible_Throws()
    {
        var release = NewMaterializedRelease(
            isEligible: false,
            isOwned: true,
            isComplete: true,
            isPlayable: true,
            isBlocked: true,
            blockReason: "ExcludedDat",
            isExposed: false,
            exposureReason: "ExcludedDat");

        var exception = Should.Throw<InvalidOperationException>(() =>
            MaterializedLibraryProjectionBuilder.AssertReleaseInvariants([release]));

        exception.Message.ShouldBe(
            "Materialized release playability requires eligibility, ownership, completeness, and no block.");
    }

    [Fact]
    public void AssertReleaseInvariants_BlockedButEligible_Throws()
    {
        var release = NewMaterializedRelease(
            isEligible: true,
            isOwned: true,
            isComplete: true,
            isPlayable: false,
            isBlocked: true,
            blockReason: "ExcludedDat",
            isExposed: false,
            exposureReason: "ExcludedDat");

        var exception = Should.Throw<InvalidOperationException>(() =>
            MaterializedLibraryProjectionBuilder.AssertReleaseInvariants([release]));

        exception.Message.ShouldBe("Blocked materialized releases must not be eligible.");
    }

    [Fact]
    public void AssertReleaseInvariants_IneligibleButUnblocked_Throws()
    {
        var release = NewMaterializedRelease(
            isEligible: false,
            isOwned: true,
            isComplete: true,
            isPlayable: false,
            isBlocked: false,
            blockReason: null,
            isExposed: false,
            exposureReason: "NotEligible");

        var exception = Should.Throw<InvalidOperationException>(() =>
            MaterializedLibraryProjectionBuilder.AssertReleaseInvariants([release]));

        exception.Message.ShouldBe("Ineligible materialized releases must be blocked.");
    }

    [Fact]
    public void AssertReleaseInvariants_ExposedButBlocked_Throws()
    {
        var release = NewMaterializedRelease(
            isEligible: false,
            isOwned: true,
            isComplete: true,
            isPlayable: false,
            isBlocked: true,
            blockReason: "ExcludedDat",
            isExposed: true,
            exposureReason: "ExposedDefault");

        var exception = Should.Throw<InvalidOperationException>(() =>
            MaterializedLibraryProjectionBuilder.AssertReleaseInvariants([release]));

        exception.Message.ShouldBe("Materialized release exposure requires eligibility and no block.");
    }

    [Fact]
    public void AssertProjectionInvariants_TitleAggregateMismatch_Throws()
    {
        var title = NewMaterializedTitle(
            eligibleReleaseCount: 1,
            playableReleaseCount: 0,
            exposedReleaseCount: 1,
            isOwned: false,
            isPlayable: false,
            availability: LibraryTitleAvailability.MetadataOnly);
        var release = NewMaterializedRelease(
            isEligible: true,
            isOwned: true,
            isComplete: false,
            isPlayable: false,
            isBlocked: false,
            blockReason: null,
            isExposed: true,
            exposureReason: "ExposedDefault");

        var exception = Should.Throw<InvalidOperationException>(() =>
            MaterializedLibraryProjectionBuilder.AssertProjectionInvariants(
                title,
                [release]));

        exception.Message.ShouldBe("Materialized title ownership must be derived from eligible releases.");
    }

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(false, true, true)]
    [InlineData(true, false, true)]
    [InlineData(true, true, true)]
    public void Build_TrackingGate_AppliesBeforeManualInclusion(bool tracked, bool includeUntracked, bool included)
    {
        var title = NewTitle(NewCandidate(1, 1, true, true)) with { IsTracked = tracked };
        var config = new LibraryConfiguration
        {
            IncludeUntrackedTitles = includeUntracked,
            TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly,
            IncludeTitleIds = [title.TitleId],
            ShowMissingGames = true
        };
        var projection = MaterializedLibraryProjectionBuilder.Build(7, [title], config);
        projection.Titles.Count.ShouldBe(included ? 1 : 0);
        if (!included)
            MaterializedLibraryProjectionBuilder.GetExclusionReason(title, config).ShouldBe("Untracked");
    }

    private static TitleCandidates NewTitle(
        params GameCandidate[] candidates) =>
        NewTitle([Rating(RatingBoard.Esrb, "E", 0)], candidates);

    private static TitleCandidates NewTitle(
        int titleId,
        params GameCandidate[] candidates) =>
        NewTitle(titleId, [Rating(RatingBoard.Esrb, "E", 0)], candidates);

    private static TitleCandidates NewTitle(
        IReadOnlyList<ContentRating> ratings,
        params GameCandidate[] candidates) =>
        NewTitle(100, ratings, candidates);

    private static TitleCandidates NewTitle(
        int titleId,
        IReadOnlyList<ContentRating> ratings,
        params GameCandidate[] candidates) =>
        new(
            TitleId: titleId,
            PlatformId: 1,
            Genre: "Action",
            ContentRatings: ratings,
            Candidates: candidates,
            IsTracked: true);

    private static ContentRating Rating(RatingBoard board, string code, int minimumAge) =>
        new()
        {
            Board = board,
            Code = code,
            Designation = RatingDesignation.Rated,
            MinimumAge = minimumAge,
            SourceId = "test"
        };

    private static GameCandidate NewCandidate(
        int datGameId,
        int datFileId,
        bool hasOwnedRoms,
        bool isComplete,
        int? catalogReleaseId = null,
        IReadOnlyList<int>? regions = null) =>
        new(
            datGameId,
            catalogReleaseId,
            datFileId,
            Revision: null,
            hasOwnedRoms,
            isComplete,
            [datFileId],
            regions ?? [1],
            LanguageIds: [1]);

    private static MaterializedLibraryTitle NewMaterializedTitle(
        int eligibleReleaseCount,
        int playableReleaseCount,
        int exposedReleaseCount,
        bool isOwned,
        bool isPlayable,
        LibraryTitleAvailability availability) =>
        new(
            LibraryId: 7,
            TitleId: 100,
            PlatformId: 1,
            Genre: "Action",
            IsVisible: true,
            IsOwned: isOwned,
            IsPlayable: isPlayable,
            EligibleReleaseCount: eligibleReleaseCount,
            PlayableReleaseCount: playableReleaseCount,
            ExposedReleaseCount: exposedReleaseCount,
            Availability: availability);

    private static MaterializedLibraryRelease NewMaterializedRelease(
        bool isEligible,
        bool isOwned,
        bool isComplete,
        bool isPlayable,
        bool isBlocked,
        string? blockReason,
        bool isExposed,
        string? exposureReason,
        int datGameId = 1) =>
        new(
            LibraryId: 7,
            TitleId: 100,
            CatalogReleaseId: datGameId,
            DatGameId: datGameId,
            DatFileId: 1,
            PlatformId: 1,
            IsEligible: isEligible,
            IsComplete: isComplete,
            IsOwned: isOwned,
            IsPlayable: isPlayable,
            IsBlocked: isBlocked,
            BlockReason: blockReason,
            IsExposed: isExposed,
            ExposureReason: exposureReason);
}
