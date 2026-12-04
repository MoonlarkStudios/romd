using NSubstitute;
using Romd.Admin.Application.MetadataProviders;
using Romd.Domain.Catalog;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.MetadataProviders;

public sealed partial class ProviderIdentityServiceTests
{
    [Theory]
    [InlineData("verified", true)]
    [InlineData("verified ampersand", true)]
    [InlineData("same-name bundle", false)]
    [InlineData("no DAT", false)]
    [InlineData("component only", false)]
    [InlineData("different edition", false)]
    [InlineData("different system", false)]
    [InlineData("missing date", false)]
    [InlineData("extra member", false)]
    [InlineData("missing member", false)]
    [InlineData("duplicate member", false)]
    [InlineData("wrong member edition", false)]
    [InlineData("other system member", false)]
    [InlineData("member released after bundle", false)]
    [InlineData("limited membership", false)]
    [InlineData("ambiguous marketing title", false)]
    [InlineData("incomplete primary lookup", false)]
    public async Task DiscoverAsync_RetailTwoGamePack_RequiresExactContentsAndPlatform(string scenario, bool accepts)
    {
        const string name = "First: Story / Second";
        var title = scenario switch
        {
            "verified ampersand" => "2 Game Pack! - First - Story & Second",
            "ambiguous marketing title" => "First - Story + Second",
            _ => "2 Games in 1! - First - Story + Second"
        };
        var first = Game("1", "First: Story") with { GameType = "Main Game", Releases = [new(1993, "SNES")] };
        var second = Game("2", "Second") with { GameType = "Main Game", Releases = [new(1993, "SNES")] };
        var bundle = Game("42", name) with { GameType = "Bundle", Releases = [new(1994, "SNES")] };
        bundle = scenario switch
        {
            "component only" => first,
            "different edition" => bundle with { Name = name + " Deluxe" },
            "different system" => bundle with { Platforms = ["NDS"], Releases = [new(1994, "NDS")] },
            "missing date" => bundle with { Releases = [] },
            _ => bundle
        };
        ProviderGame[] members = scenario switch
        {
            "member released after bundle" => [first, second with { Releases = [new(1995, "SNES")] }],
            "extra member" => [first, second, Game("3", "Third")],
            "missing member" => [first],
            "duplicate member" => [first, second with { Id = first.Id }],
            "wrong member edition" => [first, second with { Name = "Second II" }],
            "other system member" => [first, second with { Platforms = ["NDS"] }],
            _ => [second, first]
        };
        var service = Create(title, [], _ => Array.Empty<ProviderGame>(),
            datFamily: new([title], false) { MatchedRetailTitles = scenario == "no DAT" ? [] : [title] },
            providerId: "igdb", years: [], completeness: scenario == "incomplete primary lookup" ?
                ProviderGameSearchCompleteness.ProviderLimited : ProviderGameSearchCompleteness.Complete);
        _adapter.SearchExactTitleAsync(name, Arg.Any<CancellationToken>()).Returns(new ProviderGameSearchResult(
            scenario == "same-name bundle" ? [bundle, bundle with { Id = "43" }] : [bundle], ProviderGameSearchCompleteness.Complete, 500));
        _adapter.SearchBundleMembersAsync("42", Arg.Any<CancellationToken>()).Returns(new ProviderGameSearchResult(members,
            scenario == "limited membership" ? ProviderGameSearchCompleteness.ProviderLimited : ProviderGameSearchCompleteness.Complete, 3));

        await service.DiscoverAsync(1, null, default);

        _accepted.ShouldBe(accepts ? bundle : null);
        if (accepts)
        {
            var decision = _decision.ShouldNotBeNull();
            decision.State.ShouldBe("AutoAccepted");
            decision.Candidates.ShouldHaveSingleItem().Game.Id.ShouldBe(bundle.Id);
            decision.RequiresIgdbRetailEvidence.ShouldBeTrue();
        }
    }

    [Theory]
    [InlineData("verified", true)]
    [InlineData("port", false)]
    [InlineData("wrong parent", false)]
    [InlineData("overlapping system alias", false)]
    [InlineData("missing platform date", false)]
    [InlineData("undated original port", false)]
    [InlineData("incomplete alias search", false)]
    [InlineData("extra alias identity", false)]
    [InlineData("extra original identity", false)]
    [InlineData("different alias", false)]
    [InlineData("changed evidence", false)]
    [InlineData("same-year gallery", false)]
    [InlineData("undated gallery", false)]
    [InlineData("extra gallery", false)]
    public async Task DiscoverAsync_ArtworkAliasOfRemake_RequiresExplicitRelationship(string scenario, bool accepts)
    {
        const string title = "Game: Full Title";
        const string alias = "Short Game";
        var source = Game("12", title) with { GameType = "Main Game", Aliases = [alias], Releases = [new(1994, "SNES")] };
        if (scenario == "undated original port")
            source = source with { Platforms = ["SNES", "Unknown port"] };
        var origin = new ProviderIdentityLink("igdb", source.Id, true, false, true, Guid.NewGuid(), null, null, null) { TrustedGame = source };
        var remake = new ProviderGame("34", alias, "https://provider.test/remake", Year: 2023, Platforms: ["Later"], Releases: [new(2023, "Later")])
        { GameType = "Remake", ParentGameId = source.Id };
        remake = scenario switch
        {
            "port" => remake with { GameType = "Port" },
            "wrong parent" => remake with { ParentGameId = "91" },
            "overlapping system alias" => remake with { Platforms = ["Local alias"], Releases = [new(2023, "Local alias")] },
            "missing platform date" => remake with { Platforms = ["Later", "Undated"] },
            "different alias" => remake with { Name = "Something Else" },
            _ => remake
        };
        var art = new ProviderGame("51", title, "https://provider.test/art", Year: 1994);
        var later = art with { Id = "52", Name = alias, Year = scenario switch { "same-year gallery" => 1994, "undated gallery" => null, _ => 2023 } };
        var resolver = Substitute.For<IProviderIdentityAdapter>();
        resolver.Id.Returns("igdb");
        resolver.Capabilities.Returns(["metadata"]);
        resolver.GetAvailabilityAsync(Arg.Any<CancellationToken>()).Returns(new ProviderAvailability(true, true));
        resolver.SearchExactTitleAsync(title, Arg.Any<CancellationToken>()).Returns(new ProviderGameSearchResult(
            scenario == "extra original identity" ? [source, source with { Id = "13" }] : [source], ProviderGameSearchCompleteness.Complete, 500));
        var aliasSource = scenario == "changed evidence" ? source with { Year = 1995 } : source;
        resolver.SearchExactTitleAsync(alias, Arg.Any<CancellationToken>()).Returns(new ProviderGameSearchResult(
            scenario == "extra alias identity" ? [aliasSource, remake, remake with { Id = "35" }] : [aliasSource, remake],
            scenario == "incomplete alias search" ? ProviderGameSearchCompleteness.ProviderLimited : ProviderGameSearchCompleteness.Complete, 500));
        ProviderGame[] galleries = scenario == "extra gallery" ? [art, later, later with { Id = "53" }] : [art, later];
        var service = Create(title, [], _ => galleries, [origin], providerId: "steamgriddb", years: [],
            datFamily: new([title], false) { MatchedRetailTitles = [title] }, completeness: ProviderGameSearchCompleteness.ProviderLimited,
            otherAdapter: resolver, artworkPlatformAliases: [new(8, "Local alias")]);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        _accepted.ShouldBe(accepts ? art : null);
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(accepts ? "AutoAccepted" : "NeedsReview");
        if (accepts)
            decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", source.Id, origin.Revision));
    }
}
