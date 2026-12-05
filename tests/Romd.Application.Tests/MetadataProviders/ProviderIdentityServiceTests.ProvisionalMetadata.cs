using ErrorOr;
using NSubstitute;
using Romd.Admin.Application.Artwork.Providers;
using Romd.Admin.Application.MetadataProviders;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.MetadataProviders;

public sealed partial class ProviderIdentityServiceTests
{
    [Theory]
    [InlineData("repeated arcade year")]
    [InlineData("arcade only")]
    [InlineData("unscoped first year")]
    public async Task DiscoverAsync_IgdbYearWithoutConsoleEvidenceCannotCorroborateAlias(string source)
    {
        var game = new ProviderGame("42", "Alternate title", "https://provider.test/game", Year: 1992,
            Platforms: source == "unscoped first year" ? ["SNES"] : ["SNES", "Arcade"], Aliases: ["Retail title"],
            Releases: source switch
            {
                "repeated arcade year" => [new(1992, "Arcade"), new(1992, "SNES")],
                "arcade only" => [new(1992, "Arcade")],
                _ => []
            });
        var service = Create("Retail title", [], _ => new[] { game }, providerId: "igdb", years: [1992]);

        await service.DiscoverAsync(1, null, default);

        _decision.ShouldNotBeNull().State.ShouldBe("NeedsReview");
        _decision.Candidates.Single().Evidence.ShouldNotContain("Release year matches independent catalog evidence.");
        _accepted.ShouldBeNull();
    }

    [Theory]
    [InlineData("witness", true)]
    [InlineData("missing second spelling", false)]
    [InlineData("different suffix", false)]
    [InlineData("another folded title", false)]
    [InlineData("exact lookup found rival", false)]
    [InlineData("plain lookup found rival", false)]
    [InlineData("incomplete exact lookup", false)]
    [InlineData("canonical lookup throttled", false)]
    [InlineData("normalized lookup throttled", false)]
    [InlineData("normalized lookup unavailable", false)]
    [InlineData("wrong platform", false)]
    [InlineData("unverified retail", false)]
    public async Task DiscoverAsync_VerifiesSameRecordSpellingBeforeRetailTrust(string scenario, bool accepts)
    {
        const string title = "Serie - Blue Version";
        var game = new ProviderGame("42", scenario == "different suffix" ? "Série Blue Deluxe" : "Série Blue Version",
            "https://example.test/42", Platforms: ["GBA"],
            Aliases: scenario == "missing second spelling" ? ["Serie Blue"] : ["Serie Blue", "Série Blue"],
            Releases: [new(2004, scenario == "wrong platform" ? "Switch" : "GBA")]);
        var rival = game with { Id = "43", Aliases = [] };
        var service = Create(title, [], _ => scenario == "another folded title" ? new[] { game, rival } : [game],
            datFamily: new([title], false) { MatchedRetailTitles = scenario == "unverified retail" ? [] : [title] },
            providerId: "igdb", years: [], platforms: ["GBA"]);
        var throttle = new ProviderThrottle("igdb", _clock.GetUtcNow().AddMinutes(1), RequestRejected: scenario == "canonical lookup throttled");
        var canonical = new ProviderGameSearchResult(
            scenario == "exact lookup found rival" ? [game, rival] : [game], scenario == "incomplete exact lookup"
                ? ProviderGameSearchCompleteness.ProviderLimited : ProviderGameSearchCompleteness.Complete, 500);
        _adapter.SearchExactTitleAsync(game.Name, Arg.Any<CancellationToken>()).Returns(scenario == "canonical lookup throttled"
            ? (ErrorOr<ProviderGameSearchResult>)ArtworkProviderErrors.Throttled(throttle) : canonical);
        _adapter.SearchExactTitleAsync("SERIE BLUE VERSION", Arg.Any<CancellationToken>()).Returns(scenario switch
        {
            "normalized lookup throttled" => (ErrorOr<ProviderGameSearchResult>)ArtworkProviderErrors.Throttled(throttle),
            "normalized lookup unavailable" => (ErrorOr<ProviderGameSearchResult>)ProviderMatchErrors.Unavailable,
            _ => new ProviderGameSearchResult(scenario == "plain lookup found rival" ? [rival] : [],
                ProviderGameSearchCompleteness.Complete, 500)
        });

        var result = await service.DiscoverAsync(1, null, default);

        _accepted.ShouldBe(accepts ? game : null);
        if (scenario is "canonical lookup throttled" or "normalized lookup throttled")
        {
            _decision.ShouldBeNull();
            result.RetryAfterByProvider["igdb"].ShouldBe(throttle.RetryAt);
            result.ThrottlesByProvider["igdb"].ShouldBe(throttle);
            return;
        }
        result.RetryAfterByProvider.ShouldBeEmpty();
        _decision.ShouldNotBeNull().VerifiedRetailSpelling.ShouldBe(accepts);
        if (accepts)
            _decision.Candidates[0].Conflicts.ShouldBeEmpty();
    }

    [Theory]
    [InlineData("direct mod", true)]
    [InlineData("another main game", false)]
    [InlineData("different parent", false)]
    [InlineData("unknown type", false)]
    [InlineData("extra exact rival", false)]
    [InlineData("limited", false)]
    [InlineData("unverified retail", false)]
    public async Task DiscoverAsync_VerifiesDirectModParentBeforeRetailTrust(string scenario, bool accepts)
    {
        const string title = "Game";
        var game = Game("42", title) with { GameType = "Main Game", Releases = [new(1994, "SNES")] };
        var rival = Game("43", "Another version") with
        {
            GameType = scenario switch { "another main game" => "Main Game", "unknown type" => null, _ => "Mod" },
            ParentGameId = scenario == "different parent" ? "99" : game.Id,
            Aliases = [title],
            Releases = [new(2022, "SNES")]
        };
        var service = Create(title, [], _ => new[] { game, rival }, providerId: "igdb", years: [],
            datFamily: new([title], false) { MatchedRetailTitles = scenario == "unverified retail" ? [] : [title] });
        _adapter.SearchExactTitleAsync(title, Arg.Any<CancellationToken>()).Returns(new ProviderGameSearchResult(
            scenario == "extra exact rival" ? [game, rival, game with { Id = "99" }] : [game, rival],
            scenario == "limited" ? ProviderGameSearchCompleteness.BudgetLimited : ProviderGameSearchCompleteness.Complete, 500));

        await service.DiscoverAsync(1, null, default);

        _accepted.ShouldBe(accepts ? game : null);
        if (accepts)
        {
            _decision.ShouldNotBeNull().Candidates.Count.ShouldBe(2);
            _decision.Explanation.ShouldContain("mod of this game");
        }
    }

    [Theory]
    [InlineData("same retail title", "AutoAccepted")]
    [InlineData("distinct alias", "NeedsReview")]
    [InlineData("different matched retail title", "NeedsReview")]
    [InlineData("capped provider search", "NeedsReview")]
    [InlineData("missing dated platform release", "NeedsReview")]
    public async Task DiscoverAsync_IgdbDatReleaseAnnotations_PreserveTheBudgetForDistinctTitles(string scenario, string expectedState)
    {
        const string title = "Mario Golf - Advance Tour";
        const string alternate = "Mobile Golf";
        string[] releaseNames =
        [
            $"{title} (Australia)", $"{title} (Europe)", $"{title} (Europe) (Virtual Console)",
            $"{title} (France)", $"{title} (Germany)", $"{title} (Italy)", $"{title} (Spain)",
            $"{title} (USA)", $"{title} (USA) (Virtual Console)"
        ];
        var game = new ProviderGame("42", "Mario Golf: Advance Tour", "https://provider.test/game",
            Platforms: ["GBA"], Releases: scenario == "missing dated platform release" ? [] : [new(2004, "GBA")]);
        var alternative = new ProviderGame("43", alternate, "https://provider.test/alternate",
            Platforms: ["GBA"], Releases: [new(2004, "GBA")]);
        var names = scenario == "distinct alias" ? [.. releaseNames, alternate] : releaseNames;
        var dat = new DatFamilySearchEvidence([releaseNames[7]], false)
        {
            MatchedRetailTitles = scenario == "different matched retail title" ? [alternate] : [title]
        };
        var service = Create(title, names, query => query == "MOBILE GOLF" ? new[] { alternative } : new[] { game },
            completeness: scenario == "capped provider search" ? ProviderGameSearchCompleteness.BudgetLimited : ProviderGameSearchCompleteness.Complete,
            datFamily: dat, providerId: "igdb", years: [], platforms: ["GBA"],
            datLookupNames: releaseNames.ToDictionary(name => name, _ => title, StringComparer.Ordinal));

        await service.DiscoverAsync(1, null, default);

        if (scenario == "different matched retail title")
            _queries.Count.ShouldBe(6);
        else if (scenario == "distinct alias")
            _queries.ShouldBe(["MARIO GOLF - ADVANCE TOUR", "MARIO GOLF ADVANCE TOUR", "MOBILE GOLF"]);
        else
            _queries.ShouldBe(["MARIO GOLF - ADVANCE TOUR", "MARIO GOLF ADVANCE TOUR"]);
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(expectedState);
        decision.LocalEvidence.ShouldNotBeNull().Names.ShouldBe(names);
        _accepted.ShouldBe(expectedState == "AutoAccepted" ? game : null);
    }

    [Theory]
    [InlineData("igdb-retail-title-1", true, true)]
    [InlineData("igdb-retail-title-1", false, false)]
    [InlineData("igdb-retail-title-4", true, true)]
    [InlineData("igdb-retail-title-4", false, false)]
    [InlineData("igdb-retail-title-7", true, false)]
    public async Task DiscoverAsync_IgdbCachedReview_RechecksOnFullEnrichmentAfterPolicyChange(string priorVersion,
        bool fullEnrichment, bool expectedSearch)
    {
        var previous = new ProviderIdentityDecision("NeedsReview", "Prior search required review.", "catalog", "fingerprint", [])
        {
            ProvisionalPolicyVersion = ProvisionalProviderMatchPolicy.MetadataVersion,
            IgdbRetailPolicyVersion = priorVersion
        };
        var link = new ProviderIdentityLink("igdb", null, false, false, false, Guid.Empty, "fingerprint", _clock.GetUtcNow(), previous);
        var game = new ProviderGame("42", "Game", "https://provider.test/game", Platforms: ["SNES"], Releases: [new(1994, "SNES")]);
        var service = Create("Game", [], _ => new[] { game }, [link], providerId: "igdb", years: [],
            datFamily: new(["Game (USA)"], false) { MatchedRetailTitles = ["Game"] });

        if (fullEnrichment)
            await service.DiscoverAsync(1, null, default);
        else
            await service.DiscoverArtworkAsync(1, null, default);

        _queries.Count.ShouldBe(expectedSearch ? 1 : 0);
        _accepted.ShouldBe(expectedSearch ? game : null);
        if (expectedSearch)
            _decision.ShouldNotBeNull().IgdbRetailPolicyVersion.ShouldBe("igdb-retail-title-7");
    }

    [Theory]
    [InlineData("matching retail alias", true)]
    [InlineData("no retail match", false)]
    [InlineData("different retail title", false)]
    [InlineData("ambiguous DAT", false)]
    [InlineData("undated local release", false)]
    [InlineData("date on another system", false)]
    [InlineData("conflicting edition marker", false)]
    [InlineData("alias suffix differs", false)]
    [InlineData("plausible undated alternative", false)]
    [InlineData("provider limited", false)]
    [InlineData("budget limited", false)]
    [InlineData("artwork only", false)]
    public async Task DiscoverAsync_IgdbDatedAlias_RequiresUniqueHashVerifiedRetailEvidence(string scenario, bool autoAccepted)
    {
        const string title = "Game";
        var game = new ProviderGame("42", scenario == "conflicting edition marker" ? "Studio's Game Remake" : "Studio's Game",
            "https://provider.test/game", Platforms: ["Genesis"],
            Aliases: [scenario == "alias suffix differs" ? "Game Deluxe" : title],
            Releases: scenario switch
            {
                "undated local release" => [new(null, "Genesis")],
                "date on another system" => [new(1993, "SNES")],
                _ => [new(1993, "Genesis")]
            });
        var otherSystem = game with { Id = "43", Name = title, Platforms = ["SNES"], Releases = [new(1993, "SNES")] };
        ProviderGame[] results = scenario == "plausible undated alternative"
            ? [game, otherSystem, otherSystem with { Id = "44", Platforms = [], Releases = [] }]
            : [otherSystem, game];
        var family = new DatFamilySearchEvidence(["Game (USA)"], scenario == "ambiguous DAT")
        {
            MatchedRetailTitles = scenario switch
            {
                "no retail match" => [],
                "different retail title" => ["Game Deluxe"],
                _ => [title]
            }
        };
        var completeness = scenario switch
        {
            "provider limited" => ProviderGameSearchCompleteness.ProviderLimited,
            "budget limited" => ProviderGameSearchCompleteness.BudgetLimited,
            _ => ProviderGameSearchCompleteness.Complete
        };
        var service = Create(title, [], _ => results, completeness: completeness, datFamily: family,
            providerId: "igdb", years: [], platforms: ["Genesis"]);

        if (scenario == "artwork only")
            await service.DiscoverArtworkAsync(1, null, default);
        else
            await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(autoAccepted ? "AutoAccepted" : "NeedsReview");
        _accepted.ShouldBe(autoAccepted ? game : null);
        decision.RequiresIgdbRetailEvidence.ShouldBe(autoAccepted);
        if (autoAccepted)
        {
            decision.Candidates[0].Game.Id.ShouldBe(game.Id);
            decision.Candidates[0].Eligible.ShouldBeTrue();
            decision.Explanation.ShouldContain("IGDB alias and dated platform release");
        }
    }

    [Theory]
    [InlineData("matching retail release", "AutoAccepted", null, true)]
    [InlineData("artwork only", "NeedsReview", "42", false)]
    [InlineData("no retail evidence", "NeedsReview", "42", false)]
    [InlineData("different matched release title", "NeedsReview", "42", false)]
    [InlineData("independent year", "AutoAccepted", null, true)]
    [InlineData("provider limited", "NeedsReview", "42", false)]
    [InlineData("budget limited", "NeedsReview", null, false)]
    [InlineData("alternate candidate", "NeedsReview", null, false)]
    [InlineData("plausible undated alternative", "NeedsReview", "42", false)]
    [InlineData("unresolved DAT", "NeedsReview", null, false)]
    public async Task DiscoverAsync_IgdbRetailTrustRequiresUnambiguousCorroboration(string scenario,
        string expectedState, string? provisionalGameId, bool autoAccepted)
    {
        var game = new ProviderGame("42", "Game", "https://provider.test/game", Platforms: ["SNES"],
            Releases: [new(1994, "SNES")]);
        ProviderGame[] results = scenario switch
        {
            "alternate candidate" => [game, game with { Id = "43" }],
            "plausible undated alternative" => [game, game with { Id = "43", Platforms = [], Releases = [] }],
            _ => [game]
        };
        var completeness = scenario switch
        {
            "provider limited" => ProviderGameSearchCompleteness.ProviderLimited,
            "budget limited" => ProviderGameSearchCompleteness.BudgetLimited,
            _ => ProviderGameSearchCompleteness.Complete
        };
        var retailTitles = scenario switch
        {
            "no retail evidence" => Array.Empty<string>(),
            "different matched release title" => ["Game", "Game II"],
            _ => ["Game"]
        };
        var service = Create("Game", [], _ => results, completeness: completeness, providerId: "igdb",
            datFamily: new(["Game"], scenario == "unresolved DAT") { MatchedRetailTitles = retailTitles },
            years: scenario == "independent year" ? [1994] : []);

        if (scenario == "artwork only")
            await service.DiscoverArtworkAsync(1, null, default);
        else
            await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(expectedState);
        decision.ProvisionalGameId.ShouldBe(provisionalGameId);
        _accepted.ShouldBe(autoAccepted ? game : null);
        if (provisionalGameId is not null)
        {
            decision.Explanation.ShouldContain("Confirm the provider identity to apply it to library rules.");
            decision.Explanation.ShouldContain(scenario switch
            {
                "artwork only" => "A full metadata enrichment run can confirm this match",
                "no retail evidence" => "no hash-verified retail title",
                "different matched release title" => "The IGDB title differs",
                "provider limited" => "The IGDB search returned incomplete results",
                "plausible undated alternative" => "The IGDB search returned another plausible game",
                _ => throw new ArgumentOutOfRangeException(nameof(scenario))
            });
        }
    }
}
