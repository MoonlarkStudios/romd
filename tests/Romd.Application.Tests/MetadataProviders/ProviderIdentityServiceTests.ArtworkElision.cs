using NSubstitute;
using Romd.Admin.Application.MetadataProviders;
using Romd.Domain.Catalog;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.MetadataProviders;

public sealed partial class ProviderIdentityServiceTests
{
    [Theory]
    [InlineData("distinct later port", true)]
    [InlineData("no competing edition", true)]
    [InlineData("missing DAT", false)]
    [InlineData("wrong local release year", false)]
    [InlineData("wrong artwork year", false)]
    [InlineData("undated artwork", false)]
    [InlineData("same-year port", false)]
    [InlineData("unknown release year", false)]
    [InlineData("port on same system", false)]
    [InlineData("undated port release", false)]
    [InlineData("port with earlier release", false)]
    [InlineData("retained rival", false)]
    [InlineData("rival artwork spelling", false)]
    [InlineData("rival artwork alias", false)]
    [InlineData("limited artwork", false)]
    [InlineData("limited exact search", false)]
    [InlineData("missing original", false)]
    [InlineData("inconsistent original", false)]
    public async Task DiscoverArtworkAsync_ElidedTitleRequiresUniqueArtworkAndOriginalSystemRelease(string scenario, bool accepts)
    {
        const string local = "Ghouls 'n Ghosts";
        var original = new ProviderGame("10", "Ghouls'n Ghosts", "https://example.test/10", Year: 1991,
            Platforms: ["SNES"], Aliases: ["Regional Ghosts"], Releases: [new(scenario == "wrong local release year" ? 1992 : 1991, "SNES")]);
        var system = scenario == "port on same system" ? "SNES" : "GBA";
        var port = new ProviderGame("11", "Ghouls ’n Ghosts", "https://example.test/11", Platforms: [system],
            Year: scenario switch { "same-year port" => 1991, "unknown release year" => null, _ => 2002 },
            Releases: [new(2002, system), new(scenario switch { "undated port release" => null, "port with earlier release" => 1991, _ => 2003 }, system)]);
        var retained = new ProviderIdentityDecision("AutoAccepted", "Verified on SNES", "catalog", "fingerprint",
            scenario == "retained rival" ? [new(port with { Year = null }, 0, false, [], ["Different system"])] : []);
        var source = new ProviderIdentityLink("igdb", original.Id, false, false, true, Guid.NewGuid(), "fingerprint", null, retained)
        { TrustedGame = original };
        var artwork = new ProviderGame("20", local, "https://example.test/20",
            Year: scenario switch { "undated artwork" => null, "wrong artwork year" => 2002, _ => 1991 });
        var igdb = Substitute.For<IProviderIdentityAdapter>();
        igdb.Id.Returns("igdb");
        igdb.GetAvailabilityAsync(Arg.Any<CancellationToken>()).Returns(new ProviderAvailability(true, true));
        igdb.SearchExactTitleAsync(Arg.Any<string>(), Arg.Any<CancellationToken>()).Returns(call =>
        {
            var query = call.ArgAt<string>(0);
            ProviderGame[] games = query switch
            {
                "Ghouls'n Ghosts" when scenario != "missing original" => [original],
                "Ghouls ’n Ghosts" when scenario != "no competing edition" => [port],
                "Ghouls’n Ghosts" when scenario == "inconsistent original" => [original with { Year = 1992 }],
                _ => []
            };
            return new ProviderGameSearchResult(games, scenario == "limited exact search" && query == "Ghouls’n Ghosts"
                ? ProviderGameSearchCompleteness.BudgetLimited : ProviderGameSearchCompleteness.Complete, 100);
        });
        var service = Create(local, [], query => query == "GHOULS’N GHOSTS" && scenario.StartsWith("rival artwork", StringComparison.Ordinal)
            ? new[] { artwork with { Id = "21", Name = scenario == "rival artwork alias" ? "Regional Ghosts" : "Ghouls’n Ghosts" } }
            : new[] { artwork }, [source], completeness: scenario == "limited artwork" ? ProviderGameSearchCompleteness.BudgetLimited :
                ProviderGameSearchCompleteness.ProviderLimited, providerId: "steamgriddb", years: [], platforms: ["SNES"],
            datFamily: new([local], false) { MatchedRetailTitles = scenario == "missing DAT" ? [] : [local] }, otherAdapter: igdb);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverArtworkAsync(1, null, default);

        _accepted.ShouldBe(accepts ? artwork : null);
        if (accepts)
        {
            _decision.ShouldNotBeNull().Explanation.ShouldContain("original 1991 release");
            _decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", "10", source.Revision));
            _decision.ProvisionalGameId.ShouldBeNull();
            _queries.Distinct().Count().ShouldBe(4);
        }
    }

    [Fact]
    public async Task DiscoverArtworkAsync_DottedInitialismWithTwoSameYearArtworkIds_StaysProvisional()
    {
        const string title = "ABC - Alpha Bravo Charlie";
        var original = new ProviderGame("10", "A.B.C.", "https://example.test/10", Year: 1990, Platforms: ["Genesis"],
            Aliases: ["A.B.C.: Alpha Bravo Charlie"], Releases: [new(1990, "Genesis")]);
        var source = new ProviderIdentityLink("igdb", "10", false, false, true, Guid.NewGuid(), "fingerprint", null, null)
        { TrustedGame = original };
        var undotted = new ProviderGame("20", "ABC: Alpha Bravo Charlie", "https://example.test/20", Year: 1990);
        var dotted = undotted with { Id = "21", Name = "A.B.C.: Alpha Bravo Charlie" };
        var service = Create(title, [], _ => new[] { undotted, dotted }, [source], providerId: "steamgriddb",
            completeness: ProviderGameSearchCompleteness.ProviderLimited, years: [], platforms: ["Genesis"],
            datFamily: new([title], false) { MatchedRetailTitles = [title] });
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverArtworkAsync(1, null, default);

        _accepted.ShouldBeNull();
        _decision.ShouldNotBeNull().State.ShouldBe("NeedsReview");
        _decision.ProvisionalGameId.ShouldBe(undotted.Id);
    }
}
