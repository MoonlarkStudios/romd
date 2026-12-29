using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Libraries;
using Shouldly;
using Xunit;

namespace Romd.Domain.Tests.Libraries;

public sealed class LibraryTitleSelectionTests
{
    [Theory]
    [InlineData(LibraryTitleSelectionMode.Rules)]
    [InlineData(LibraryTitleSelectionMode.IncludeOnly)]
    public void IsSelected_MatchingTitle_RemainsSelectedThroughTrackingRatingAndReleaseBlocks(LibraryTitleSelectionMode mode)
    {
        var title = Game();
        var config = new LibraryConfiguration
        {
            TitleSelectionMode = mode,
            IncludeTitleIds = mode == LibraryTitleSelectionMode.IncludeOnly ? [title.TitleId] : [],
            AllowedGenres = ["Puzzle"]
        };

        Check(title with { IsTracked = false }, config, "Untracked");
        Check(title, config with { ContentRatingPolicy = new() { MaxMinimumAge = 10 } }, "ContentRating");
        Check(title with { ContentRatings = [] }, config, "UnknownRatingNeedsReview");
        Check(title with { Candidates = [] }, config, "NoLinkedRelease");
        Check(title with { Candidates = [title.Candidates.Single() with { HasOwnedRoms = false, IsComplete = false }] },
            config, "MissingRom");
        Check(title, config with { ExcludedDatIds = [1] }, "ExcludedDat");

        static void Check(TitleCandidates game, LibraryConfiguration policy, string reason)
        {
            MaterializedLibraryProjectionBuilder.IsSelected(game, policy).ShouldBeTrue(reason);
            MaterializedLibraryProjectionBuilder.GetExclusionReason(game, policy).ShouldBe(reason);
            MaterializedLibraryProjectionBuilder.Build(1, [game], policy).Titles.ShouldBeEmpty();
        }
    }

    [Fact]
    public void IsSelected_ExplicitInclusion_OverridesGenreButRespectsRulesSystemAndManualExclusion()
    {
        var title = Game();
        var rules = new LibraryConfiguration { AllowedGenres = ["Racing"], IncludeTitleIds = [title.TitleId] };
        var outsideSystem = rules with { AllowedPlatformIds = [2] };
        var handpicked = outsideSystem with { TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly };

        MaterializedLibraryProjectionBuilder.IsSelected(title, rules).ShouldBeTrue();
        MaterializedLibraryProjectionBuilder.IsSelected(title, outsideSystem).ShouldBeFalse();
        MaterializedLibraryProjectionBuilder.IsSelected(title, handpicked).ShouldBeTrue();
        var unpicked = new LibraryConfiguration { TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly };
        MaterializedLibraryProjectionBuilder.IsSelected(title, unpicked).ShouldBeFalse();
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title, unpicked).ShouldBe("NotInIncludeList");
        foreach (var policy in new[] { rules, handpicked })
        {
            var excluded = policy with { ExcludeTitleIds = [title.TitleId] };
            MaterializedLibraryProjectionBuilder.IsSelected(title, excluded).ShouldBeFalse();
            MaterializedLibraryProjectionBuilder.GetExclusionReason(title, excluded).ShouldBe("ManualExclude");
        }
    }

    [Theory]
    [InlineData("puzzle", UnknownMetadataPolicy.Hide, null)]
    [InlineData("Racing", UnknownMetadataPolicy.Allow, "Genre")]
    [InlineData(null, UnknownMetadataPolicy.Allow, null)]
    [InlineData(null, UnknownMetadataPolicy.Hide, "UnknownGenreHidden")]
    [InlineData(null, UnknownMetadataPolicy.NeedsReview, "UnknownGenreNeedsReview")]
    public void IsSelected_GenreRules_MatchesPublicationForEligibleOwnedGames(
        string? genre, UnknownMetadataPolicy policy, string? reason)
    {
        var title = Game() with { Genre = genre };
        var config = new LibraryConfiguration { AllowedGenres = ["Puzzle"], UnknownGenrePolicy = policy };

        MaterializedLibraryProjectionBuilder.IsSelected(title, config).ShouldBe(reason is null);
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title, config).ShouldBe(reason);
        MaterializedLibraryProjectionBuilder.Build(1, [title], config).Titles.Any().ShouldBe(reason is null);
    }

    [Fact]
    public void GetExclusionReason_OverlappingBlocks_PreservesTrackingScopeRatingThenGenrePrecedence()
    {
        var title = Game() with { Candidates = [] };
        var config = new LibraryConfiguration
        {
            AllowedGenres = ["Racing"],
            ContentRatingPolicy = new() { MaxMinimumAge = 10 }
        };
        var excluded = config with { ExcludeTitleIds = [title.TitleId] };
        var outsideSystem = excluded with { AllowedPlatformIds = [2] };

        MaterializedLibraryProjectionBuilder.IsSelected(title, config).ShouldBeFalse();
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title with { IsTracked = false }, outsideSystem).ShouldBe("Untracked");
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title, outsideSystem).ShouldBe("SystemScope");
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title, excluded).ShouldBe("ManualExclude");
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title, config).ShouldBe("ContentRating");
        MaterializedLibraryProjectionBuilder.GetExclusionReason(title, config with { ContentRatingPolicy = new() }).ShouldBe("Genre");
    }

    private static TitleCandidates Game() => new(42, 1, "Puzzle",
        [new ContentRating { Board = RatingBoard.Esrb, Code = "T", MinimumAge = 13, Designation = RatingDesignation.Rated, SourceId = "test" }],
        [new GameCandidate(1, 1, 1, null, true, true, [1], [], [])], IsTracked: true);
}
