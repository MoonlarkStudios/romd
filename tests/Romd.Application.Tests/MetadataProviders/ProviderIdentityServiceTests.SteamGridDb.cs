using ErrorOr;
using NSubstitute;
using Romd.Admin.Application.Artwork.Providers;
using Romd.Admin.Application.MetadataProviders;
using Romd.Domain.Catalog;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.MetadataProviders;

public sealed partial class ProviderIdentityServiceTests
{
    [Theory]
    [InlineData(true, 2004, true)]
    [InlineData(false, 2004, false)]
    [InlineData(true, 2026, false)]
    public async Task DiscoverAsync_ArtworkUsesVerifiedRetailSpellingAndLocalReleaseYear(bool witnessed, int year, bool accepts)
    {
        const string title = "Serie - Blue Version";
        var game = new ProviderGame("42", "Série Blue Version", "https://example.test/42", Year: 2004,
            Platforms: ["GBA"], Releases: [new(2004, "GBA")], Aliases: ["Serie Blue", "Série Blue"]);
        var source = new ProviderIdentityLink("igdb", game.Id, false, false, true, Guid.NewGuid(), "fingerprint", _clock.GetUtcNow(),
            new ProviderIdentityDecision("AutoAccepted", "Retail proof", "catalog", "fingerprint", []) { VerifiedRetailSpelling = witnessed })
        { TrustedGame = game };
        var artwork = new ProviderGame("99", game.Name, "https://example.test/99", Year: year);
        var service = Create(title, [], _ => new[] { artwork }, [source], providerId: "steamgriddb",
            completeness: ProviderGameSearchCompleteness.ProviderLimited, years: [], platforms: ["GBA"],
            datFamily: new([title], false) { MatchedRetailTitles = [title] });
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        _accepted.ShouldBe(accepts ? artwork : null);
    }

    [Theory]
    [InlineData(ProviderGameSearchCompleteness.Complete, "AutoAccepted", null)]
    [InlineData(ProviderGameSearchCompleteness.ProviderLimited, "NeedsReview", "35571")]
    public async Task DiscoverAsync_SonicWithTrustedIgdbGenesisRelease_Ranks1991AcrossSameTitleResults(
        ProviderGameSearchCompleteness completeness, string state, string? provisionalGameId)
    {
        var igdb = SonicIgdb();
        // Use IDs whose default lexical order favors the 2006 game.
        var reboot = SonicGame("1", 2006);
        var original = SonicGame("35571", 1991);
        var bridge = Substitute.For<IArtworkIdentityBridge>();
        bridge.SourceProviderId.Returns("igdb");
        bridge.TargetProviderId.Returns("steamgriddb");
        bridge.ResolveAsync("3192", Arg.Any<CancellationToken>()).Returns((ErrorOr<ArtworkBridgeMatch?>)ArtworkProviderErrors.NotFound());
        var service = CreateSonicSteamGridDb([reboot, original], [igdb], [bridge], completeness, new(["Sonic the Hedgehog"], false));

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(state);
        decision.ProvisionalGameId.ShouldBe(provisionalGameId);
        decision.Explanation.ShouldContain(provisionalGameId is null
            ? "1991, supported by the trusted IGDB release on the local platform"
            : "ROMD can use this artwork provisionally");
        decision.Candidates.Select(candidate => candidate.Game.Id).ShouldBe(["35571", "1"]);
        decision.Candidates[0].Score.ShouldBe(decision.Candidates[1].Score);
        decision.Candidates[0].Evidence.ShouldContain("Release year matches the trusted IGDB game on the local platform.");
        decision.Candidates[1].Evidence.ShouldNotContain("Release year matches the trusted IGDB game on the local platform.");
        decision.LocalEvidence.ShouldNotBeNull().Years.ShouldBeEmpty();
        decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", "3192", igdb.Revision));
        _accepted.ShouldBe(provisionalGameId is null ? original : null);
    }

    [Theory]
    [InlineData("trusted match", true)]
    [InlineData("no match", false)]
    [InlineData("unverified year", false)]
    [InlineData("target throttled", false)]
    public async Task DiscoverAsync_IgdbBridgeThrottled_AllowsOnlySettledIndependentArtworkMatch(string scenario, bool accepts)
    {
        var bridge = Substitute.For<IArtworkIdentityBridge>();
        bridge.SourceProviderId.Returns("igdb");
        bridge.TargetProviderId.Returns("steamgriddb");
        var throttle = new ProviderThrottle("igdb", _clock.GetUtcNow().AddSeconds(30), RequestRejected: true);
        bridge.ResolveAsync("3192", Arg.Any<CancellationToken>())
            .Returns((ErrorOr<ArtworkBridgeMatch?>)ArtworkProviderErrors.Throttled(throttle));
        var match = SonicGame("35571", scenario == "unverified year" ? null : 1991);
        var service = CreateSonicSteamGridDb(scenario == "no match" ? [] : [match], [SonicIgdb()], [bridge]);
        var targetDue = _clock.GetUtcNow().AddSeconds(5);
        if (scenario == "target throttled")
            _adapter.SearchAsync(Arg.Any<string>(), Arg.Any<CancellationToken>())
                .Returns((ErrorOr<ProviderGameSearchResult>)ArtworkProviderErrors.RateLimited(targetDue));

        var result = await service.DiscoverArtworkAsync(1, null, default);

        await _adapter.Received().SearchAsync(Arg.Any<string>(), Arg.Any<CancellationToken>());
        if (scenario == "target throttled")
        {
            _decision.ShouldBeNull();
            result.RetryAfterByProvider["steamgriddb"].ShouldBe(targetDue);
            result.ThrottlesByProvider.ShouldBeEmpty();
            return;
        }
        if (accepts)
        {
            _decision.ShouldNotBeNull().State.ShouldBe("AutoAccepted");
            _accepted.ShouldBe(match);
            result.RetryAfterByProvider.ShouldBeEmpty();
        }
        else
        {
            _decision.ShouldBeNull();
            _accepted.ShouldBeNull();
            result.RetryAfterByProvider["steamgriddb"].ShouldBe(throttle.RetryAt);
            result.ThrottlesByProvider["steamgriddb"].ShouldBe(throttle);
        }
    }

    [Fact]
    public async Task DiscoverAsync_IgdbBridgeRejectedDuringMetadataDiscovery_ReturnsOriginalWireThrottle()
    {
        var bridge = Substitute.For<IArtworkIdentityBridge>();
        bridge.SourceProviderId.Returns("igdb");
        bridge.TargetProviderId.Returns("steamgriddb");
        var throttle = new ProviderThrottle("igdb", _clock.GetUtcNow().AddSeconds(30), RequestRejected: true);
        bridge.ResolveAsync("3192", Arg.Any<CancellationToken>())
            .Returns((ErrorOr<ArtworkBridgeMatch?>)ArtworkProviderErrors.Throttled(throttle));
        var match = SonicGame("35571", 1991);
        var service = CreateSonicSteamGridDb([match], [SonicIgdb()], [bridge]);

        var result = await service.DiscoverAsync(1, null, default);

        _accepted.ShouldBe(match);
        result.RetryAfterByProvider.ShouldHaveSingleItem().Key.ShouldBe("igdb");
        result.ThrottlesByProvider["igdb"].ShouldBe(throttle);
    }

    [Theory]
    [InlineData("exact retail title", true)]
    [InlineData("unrelated result", true)]
    [InlineData("Mega Drive catalog alias", true)]
    [InlineData("same year alternative", false)]
    [InlineData("undated alternative", false)]
    [InlineData("different year alternative", false)]
    [InlineData("trusted alternate title", false)]
    [InlineData("undated match", false)]
    [InlineData("different IGDB title", false)]
    [InlineData("IGDB release on another system", false)]
    [InlineData("no retail evidence", false)]
    [InlineData("different matched retail title", false)]
    [InlineData("conflicting catalog year", false)]
    [InlineData("query budget exceeded", false)]
    public async Task DiscoverAsync_SteamGridDbAutocomplete_RequiresExactCorroborationAndNoPlausibleRival(string scenario,
        bool autoAccepted)
    {
        const string title = "Sonic the Hedgehog";
        const string alternateTitle = "Sonic Regional Title";
        var game = SonicGame("35571", scenario == "undated match" ? null : 1991);
        ProviderGame[] games = scenario switch
        {
            "unrelated result" => [game, SonicGame("3", 1991) with { Name = "Sonic the Hedgehog 2" }],
            "same year alternative" => [game, SonicGame("3", 1991)],
            "undated alternative" => [game, SonicGame("3", null)],
            "different year alternative" => [game, SonicGame("3", 2006)],
            "trusted alternate title" => [game, SonicGame("3", 1991) with { Name = alternateTitle }],
            _ => [game]
        };
        var igdb = SonicIgdb();
        var sourceGame = igdb.TrustedGame.ShouldNotBeNull();
        var source = scenario switch
        {
            "different IGDB title" => igdb with { TrustedGame = sourceGame with { Name = "Sonic the Hedgehog Classic" } },
            "trusted alternate title" => igdb with { TrustedGame = sourceGame with { Aliases = [alternateTitle] } },
            "Mega Drive catalog alias" => igdb with { TrustedGame = sourceGame with { Releases = [new(1991, "Mega Drive")] } },
            "IGDB release on another system" => igdb with { TrustedGame = sourceGame with { Releases = [new(1991, "Arcade")] } },
            _ => igdb
        };
        var datFamily = new DatFamilySearchEvidence(scenario == "query budget exceeded"
            ? [title, "Alias A", "Alias B", "Alias C", "Alias D", "Alias E", "Alias F"] : [title], false)
        {
            MatchedRetailTitles = scenario switch
            {
                "no retail evidence" => [],
                "different matched retail title" => [title, "Sonic the Hedgehog 2"],
                _ => [title]
            }
        };
        var service = CreateSonicSteamGridDb(games, [source], completeness: ProviderGameSearchCompleteness.ProviderLimited,
            datFamily: datFamily, years: scenario == "conflicting catalog year" ? [2006] : [],
            artworkPlatformAliases: scenario == "Mega Drive catalog alias" ? [new(42, "Mega Drive")] : []);

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(autoAccepted ? "AutoAccepted" : "NeedsReview");
        _accepted.ShouldBe(autoAccepted ? game : null);
        if (autoAccepted)
        {
            decision.ProvisionalGameId.ShouldBeNull();
            decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", "3192", igdb.Revision));
            decision.Explanation.ShouldContain("hash-verified retail DAT title");
        }
    }

    [Theory]
    [InlineData("Sonic the Hedgehog", 1991, null, false)]
    [InlineData("Sonic the Hedgehog", 1988, 1991, false)]
    [InlineData("Sonic the Hedgehog", null, null, false)]
    [InlineData("Sonic the Hedgehog", 2006, null, true)]
    [InlineData("Sonic the Hedgehog 2", 1991, null, true)]
    public async Task DiscoverAsync_SingleArtworkResult_RespectsKnownIgdbEditions(
        string rivalTitle, int? rivalYear, int? portYear, bool accepted)
    {
        const string title = "Sonic the Hedgehog";
        var igdb = SonicIgdb();
        var rival = new ProviderGame("99", "Regional title", "https://provider.test/game", Year: rivalYear,
            Platforms: ["Other system"], Aliases: [rivalTitle], Releases: [new(portYear, "Other system")]);
        var previous = new ProviderIdentityDecision("AutoAccepted", "Dated Genesis game", "local DAT", "fingerprint",
            [new(rival, 100, false, [], ["Different system."])]);
        var game = SonicGame("42", 1991);
        var service = CreateSonicSteamGridDb([game], [igdb with { Decision = previous }],
            completeness: ProviderGameSearchCompleteness.ProviderLimited,
            datFamily: new([title], false) { MatchedRetailTitles = [title] });

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(accepted ? "AutoAccepted" : "NeedsReview");
        _accepted.ShouldBe(accepted ? game : null);
        if (!accepted)
        {
            decision.Explanation.ShouldContain("Another IGDB game");
            decision.ProvisionalGameId.ShouldBe(game.Id);
        }
    }

    [Theory]
    [InlineData("cancelled", true, true)]
    [InlineData("mod of original", true, true)]
    [InlineData("regular port", true, false)]
    [InlineData("unrelated mod", true, false)]
    [InlineData("lookup failed", true, false)]
    [InlineData("wrong ID", true, false)]
    [InlineData("changed status", true, false)]
    [InlineData("changed date", true, false)]
    [InlineData("missing date", false, false)]
    [InlineData("overlapping date", false, false)]
    [InlineData("missing platform release", false, false)]
    [InlineData("local platform alias", false, false)]
    [InlineData("second rival", false, false)]
    public async Task DiscoverAsync_LaterArtworkEdition_RequiresVerifiedRivalOnOtherSystems(
        string scenario, bool resolves, bool accepts)
    {
        const string title = "Sonic the Hedgehog";
        var igdb = SonicIgdb();
        var artwork = SonicGame("42", 1991);
        var rival = new ProviderGame("99", title, "https://provider.test/game",
            Platforms: ["Other system"], Releases: [new(1995, "Other system")]);
        rival = scenario switch
        {
            "missing date" => rival with { Releases = [new(1995, "Other system"), new(null, "Other system")] },
            "overlapping date" => rival with { Releases = [new(1991, "Other system")] },
            "missing platform release" => rival with { Platforms = ["Other system", "Another system"] },
            "changed status" => rival with { GameStatus = "Released" },
            _ => rival
        };
        var current = scenario switch
        {
            "mod of original" => rival with { GameType = "Mod", ParentGameId = igdb.GameId },
            "unrelated mod" => rival with { GameType = "Mod", ParentGameId = "1234" },
            "regular port" => rival with { GameType = "Port" },
            "wrong ID" => rival with { GameStatus = "Cancelled", Id = "100" },
            "changed date" => rival with { GameStatus = "Cancelled", Releases = [new(1996, "Other system")] },
            _ => rival with { GameStatus = "Cancelled" }
        };
        var candidates = new List<ProviderIdentityCandidate> { new(rival, 100, false, [], []) };
        if (scenario == "second rival")
            candidates.Add(new(rival with { Id = "101" }, 100, false, [], []));
        var previous = new ProviderIdentityDecision("AutoAccepted", "Dated Genesis game", "local DAT", "fingerprint", candidates);
        var resolver = Substitute.For<IProviderIdentityAdapter>();
        resolver.Id.Returns("igdb");
        resolver.Capabilities.Returns(["metadata"]);
        resolver.GetAvailabilityAsync(Arg.Any<CancellationToken>()).Returns(new ProviderAvailability(true, true));
        ErrorOr<ProviderGame> resolved = scenario == "lookup failed" ? ProviderMatchErrors.Unavailable : current;
        resolver.ResolveAsync("99", Arg.Any<CancellationToken>()).Returns(resolved);
        var service = Create(title, [], _ => new[] { artwork }, [igdb with { Decision = previous }],
            completeness: ProviderGameSearchCompleteness.ProviderLimited, datFamily: new([title], false) { MatchedRetailTitles = [title] },
            providerId: "steamgriddb", years: [], platforms: ["Genesis"],
            artworkPlatformAliases: scenario == "local platform alias" ? [new(2, "Other system")] : [], otherAdapter: resolver);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        await resolver.Received(resolves ? 1 : 0).ResolveAsync("99", Arg.Any<CancellationToken>());
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(accepts ? "AutoAccepted" : "NeedsReview");
        _accepted.ShouldBe(accepts ? artwork : null);
        if (accepts)
        {
            decision.Explanation.ShouldContain(scenario == "cancelled" ? "cancelled project" : "mod of IGDB game 3192");
            decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", "3192", igdb.Revision));
        }
    }

    [Theory]
    [InlineData("provider limited", true)]
    [InlineData("complete", true)]
    [InlineData("budget limited", false)]
    [InlineData("untrusted IGDB", false)]
    [InlineData("missing IGDB alias", false)]
    [InlineData("unverified DAT release", false)]
    [InlineData("different DAT release title", false)]
    [InlineData("conflicting edition", false)]
    [InlineData("undated artwork", false)]
    [InlineData("wrong artwork year", false)]
    [InlineData("other system release", false)]
    [InlineData("local title rival", false)]
    [InlineData("different year rival", false)]
    [InlineData("undated rival", false)]
    [InlineData("alternate alias rival", false)]
    public async Task DiscoverAsync_SteamGridDbTrustedPrimaryTitle_RequiresRetailAliasAndUniqueDatedRelease(
        string scenario, bool autoAccepted)
    {
        const string title = "Local Game";
        const string providerTitle = "Studio's Local Game";
        const string otherAlias = "Regional Game";
        var game = new ProviderGame("42", scenario == "conflicting edition" ? providerTitle + " Remastered" : providerTitle,
            "https://provider.test/art", Year: scenario switch { "undated artwork" => null, "wrong artwork year" => 1994, _ => 1993 });
        var igdb = new ProviderIdentityLink("igdb", "1", false, false, scenario != "untrusted IGDB", Guid.NewGuid(), null, null, null)
        {
            TrustedGame = new("1", game.Name, "https://provider.test/igdb", Year: 1993,
                Aliases: scenario == "missing IGDB alias" ? [otherAlias] : [title, otherAlias],
                Releases: [new(1993, scenario == "other system release" ? "SNES" : "Genesis"), new(1994, "SNES")])
        };
        ProviderGame[] results = scenario switch
        {
            "local title rival" => [game, game with { Id = "43", Name = title }],
            "different year rival" => [game, game with { Id = "43", Year = 2019 }],
            "undated rival" => [game, game with { Id = "43", Year = null }],
            "alternate alias rival" => [game, game with { Id = "43", Name = otherAlias, Year = 2019 }],
            _ => [game]
        };
        var family = new DatFamilySearchEvidence(["Local Game (USA)"], false)
        {
            MatchedRetailTitles = scenario switch
            {
                "unverified DAT release" => [],
                "different DAT release title" => [title, otherAlias],
                _ => [title]
            }
        };
        var completeness = scenario switch
        {
            "complete" => ProviderGameSearchCompleteness.Complete,
            "budget limited" => ProviderGameSearchCompleteness.BudgetLimited,
            _ => ProviderGameSearchCompleteness.ProviderLimited
        };
        var service = Create(title, [], _ => results, [igdb], completeness: completeness,
            datFamily: family, providerId: "steamgriddb", years: [], platforms: ["Genesis"]);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(autoAccepted ? "AutoAccepted" : "NeedsReview");
        _accepted.ShouldBe(autoAccepted ? game : null);
        if (autoAccepted)
        {
            decision.ProvisionalGameId.ShouldBeNull();
            decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", "1", igdb.Revision));
            decision.Explanation.ShouldContain("explicit alias agrees with the hash-verified retail DAT title");
        }
    }

    [Theory]
    [InlineData("distinct edition", true, true)]
    [InlineData("duplicate original year", false, true)]
    [InlineData("other edition ported in original year", false, true)]
    [InlineData("unconfirmed rival year", false, true)]
    [InlineData("undated IGDB namesake", false, true)]
    [InlineData("same-system rival", false, true)]
    [InlineData("ROMD system alias rival", false, true)]
    [InlineData("missing release platform", false, true)]
    [InlineData("rival platform date missing", false, true)]
    [InlineData("changed trusted IGDB evidence", false, true)]
    [InlineData("incomplete IGDB search", false, true)]
    [InlineData("unavailable IGDB search", false, true)]
    [InlineData("undated SteamGridDB rival", false, false)]
    [InlineData("same-year SteamGridDB rival", false, false)]
    [InlineData("different name rival", false, false)]
    [InlineData("original port in rival year", false, false)]
    [InlineData("missing DAT corroboration", false, false)]
    public async Task DiscoverAsync_SteamGridDbSameTitleEditions_RequiresSeparateDatedIgdbIdentities(
        string scenario, bool autoAccepted, bool searchesIgdb)
    {
        const string title = "Local Game";
        var local = new ProviderGame("42", title, "https://provider.test/local-art", Year: 2004);
        var other = new ProviderGame("43", scenario == "different name rival" ? "Regional Game" : title,
            "https://provider.test/other-art",
            Year: scenario switch { "undated SteamGridDB rival" => null, "same-year SteamGridDB rival" => 2004, _ => 2024 });
        var trusted = new ProviderGame("1", title, "https://provider.test/local-igdb", Year: 2004, Platforms: ["GBA"],
            Aliases: ["Regional Game"], Releases: scenario == "original port in rival year"
                ? [new(2004, "GBA"), new(2024, "Wii U")] : [new(2004, "GBA")]);
        var link = new ProviderIdentityLink("igdb", trusted.Id, false, false, true, Guid.NewGuid(), null, null, null) { TrustedGame = trusted };
        var otherPlatform = scenario switch { "same-system rival" => "GBA", "ROMD system alias rival" => "Local System", _ => "Switch" };
        var alternative = new ProviderGame("2", title, "https://provider.test/other-igdb", Year: 2024, Platforms: [otherPlatform],
            Releases: [new(scenario == "rival platform date missing" ? null : 2024, scenario == "missing release platform" ? null : otherPlatform)]);
        ProviderGame[] result = scenario switch
        {
            "duplicate original year" => new[] { trusted, alternative, alternative with { Id = "3", Year = 2004, Releases = [new(2004, "DOS")] } },
            "other edition ported in original year" => [trusted, alternative, alternative with { Id = "3", Year = 1990, Releases = [new(2004, "DOS")] }],
            "unconfirmed rival year" => [trusted],
            "undated IGDB namesake" => [trusted, alternative, alternative with { Id = "3", Year = null, Releases = [] }],
            "changed trusted IGDB evidence" => [trusted with { Releases = [new(2004, "GBA"), new(2024, "Switch")] }, alternative],
            _ => [trusted, alternative]
        };
        var igdb = Substitute.For<IProviderIdentityAdapter>();
        igdb.Id.Returns("igdb");
        igdb.Capabilities.Returns(new[] { "metadata" });
        igdb.GetAvailabilityAsync(Arg.Any<CancellationToken>()).Returns(new ProviderAvailability(true, true));
        var editionSearch = scenario == "unavailable IGDB search"
            ? (ErrorOr<ProviderGameSearchResult>)ProviderMatchErrors.Unavailable
            : new ProviderGameSearchResult(result, scenario == "incomplete IGDB search"
                ? ProviderGameSearchCompleteness.ProviderLimited : ProviderGameSearchCompleteness.Complete, 500);
        igdb.SearchAsync(title, Arg.Any<CancellationToken>()).Returns(editionSearch);
        igdb.SearchExactTitleAsync(title, Arg.Any<CancellationToken>()).Returns(editionSearch);
        var family = new DatFamilySearchEvidence(["Local Game (USA)"], false)
        {
            MatchedRetailTitles = scenario == "missing DAT corroboration" ? [] : [title]
        };
        var service = Create(title, [], _ => new[] { other, local }, [link],
            completeness: ProviderGameSearchCompleteness.ProviderLimited, datFamily: family, providerId: "steamgriddb",
            years: [], platforms: ["GBA"], artworkPlatformAliases: [new(42, "Local System")], otherAdapter: igdb);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        await igdb.Received(searchesIgdb ? 1 : 0).SearchAsync(title, Arg.Any<CancellationToken>());
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(autoAccepted ? "AutoAccepted" : "NeedsReview");
        _accepted.ShouldBe(autoAccepted ? local : null);
        if (autoAccepted)
        {
            decision.Candidates[0].Game.Id.ShouldBe(local.Id);
            decision.ProvisionalGameId.ShouldBeNull();
            decision.Explanation.ShouldContain("separate games on different systems");
            decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", trusted.Id, link.Revision));
        }
    }

    [Theory]
    [InlineData("verified alias", true, true)]
    [InlineData("different IGDB identity", false, true)]
    [InlineData("duplicate IGDB alias", false, true)]
    [InlineData("incomplete IGDB lookup", false, true)]
    [InlineData("unavailable IGDB lookup", false, true)]
    [InlineData("throttled IGDB lookup", false, true)]
    [InlineData("throttled bridge and IGDB cooldown", false, true)]
    [InlineData("changed trusted evidence", false, true)]
    [InlineData("undated artwork", false, false)]
    [InlineData("different artwork year", false, false)]
    [InlineData("competing SteamGridDB game", false, false)]
    [InlineData("undated SteamGridDB competitor", false, false)]
    [InlineData("different edition", false, false)]
    [InlineData("no retail DAT evidence", false, false)]
    [InlineData("local system date missing", false, false)]
    [InlineData("SteamGridDB budget limited", false, false)]
    public async Task DiscoverAsync_SteamGridDbAlternateTitle_RequiresUniqueLiveIgdbIdentity(
        string scenario, bool autoAccepted, bool searchesIgdb)
    {
        const string title = "Local Game";
        var alternate = scenario == "different edition" ? "Local Game Remastered" : "Local Game: The Adventure";
        var trusted = new ProviderGame("1", title, "https://provider.test/igdb", Year: 1992, Aliases: [alternate],
            Releases: [new(1992, scenario == "local system date missing" ? "Switch" : "Genesis")]);
        var link = new ProviderIdentityLink("igdb", trusted.Id, false, false, true, Guid.NewGuid(), null, null, null)
        {
            TrustedGame = trusted
        };
        var candidate = new ProviderGame("42", alternate, "https://provider.test/art",
            Year: scenario switch { "undated artwork" => null, "different artwork year" => 1993, _ => 1992 });
        ProviderGame[] artwork = scenario switch
        {
            "competing SteamGridDB game" => [candidate, candidate with { Id = "43", Name = title, Year = 1997 }],
            "undated SteamGridDB competitor" => [candidate, candidate with { Id = "43", Year = null }],
            _ => [candidate]
        };
        ProviderGame[] aliasResults = scenario switch
        {
            "different IGDB identity" => [trusted with { Id = "2" }],
            "duplicate IGDB alias" => [trusted, trusted with { Id = "2", Name = alternate, Year = 2024 }],
            "changed trusted evidence" => [trusted with { Releases = [new(1992, "Genesis"), new(2024, "Switch")] }],
            _ => [trusted]
        };
        var igdb = Substitute.For<IProviderIdentityAdapter>();
        igdb.Id.Returns("igdb");
        igdb.Capabilities.Returns(new[] { "metadata" });
        igdb.GetAvailabilityAsync(Arg.Any<CancellationToken>()).Returns(new ProviderAvailability(true, true));
        var throttle = new ProviderThrottle("igdb", _clock.GetUtcNow().AddSeconds(30), RequestRejected: true);
        var exact = new ProviderGameSearchResult(aliasResults,
            scenario == "incomplete IGDB lookup" ? ProviderGameSearchCompleteness.ProviderLimited : ProviderGameSearchCompleteness.Complete,
            500);
        igdb.SearchExactTitleAsync(alternate, Arg.Any<CancellationToken>()).Returns(scenario switch
        {
            "unavailable IGDB lookup" => (ErrorOr<ProviderGameSearchResult>)ProviderMatchErrors.Unavailable,
            "throttled IGDB lookup" => (ErrorOr<ProviderGameSearchResult>)ArtworkProviderErrors.Throttled(throttle),
            "throttled bridge and IGDB cooldown" => (ErrorOr<ProviderGameSearchResult>)
                ArtworkProviderErrors.Throttled(throttle with { RequestRejected = false }),
            _ => exact
        });
        IArtworkIdentityBridge? bridge = null;
        if (scenario == "throttled bridge and IGDB cooldown")
        {
            bridge = Substitute.For<IArtworkIdentityBridge>();
            bridge.SourceProviderId.Returns("igdb");
            bridge.TargetProviderId.Returns("steamgriddb");
            bridge.ResolveAsync(trusted.Id, Arg.Any<CancellationToken>())
                .Returns((ErrorOr<ArtworkBridgeMatch?>)ArtworkProviderErrors.Throttled(throttle));
        }
        var family = new DatFamilySearchEvidence(["Local Game (USA)"], false)
        {
            MatchedRetailTitles = scenario == "no retail DAT evidence" ? [] : [title]
        };
        var service = Create(title, [], _ => artwork, [link], bridge is null ? null : [bridge],
            completeness: scenario == "SteamGridDB budget limited"
                ? ProviderGameSearchCompleteness.BudgetLimited : ProviderGameSearchCompleteness.ProviderLimited,
            datFamily: family, providerId: "steamgriddb", years: [], platforms: ["Genesis"], otherAdapter: igdb);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        var result = await service.DiscoverAsync(1, null, default);

        await igdb.Received(searchesIgdb ? 1 : 0).SearchExactTitleAsync(alternate, Arg.Any<CancellationToken>());
        if (scenario is "throttled IGDB lookup" or "throttled bridge and IGDB cooldown")
        {
            _decision.ShouldBeNull();
            _accepted.ShouldBeNull();
            result.RetryAfterByProvider["steamgriddb"].ShouldBe(throttle.RetryAt);
            result.ThrottlesByProvider["steamgriddb"].ShouldBe(throttle);
            return;
        }
        result.RetryAfterByProvider.ShouldBeEmpty();
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(autoAccepted ? "AutoAccepted" : "NeedsReview");
        _accepted.ShouldBe(autoAccepted ? candidate : null);
        if (autoAccepted)
        {
            decision.Candidates[0].Game.Id.ShouldBe(candidate.Id);
            decision.ProvisionalGameId.ShouldBeNull();
            decision.Explanation.ShouldContain("unique alias of the trusted game");
            decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", trusted.Id, link.Revision));
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DiscoverAsync_SteamGridDbDatReleaseAnnotations_UsesBudgetForDistinctNames(bool undatedContender)
    {
        const string title = "Donkey Kong Country 2 - Diddy's Kong Quest";
        const string alternate = "Super Donkey Kong 2";
        var release = new ProviderGame("36688", "Donkey Kong Country 2: Diddy's Kong Quest", "https://provider.test/game", Year: 1995);
        var differentGame = new ProviderGame("22131", "Donkey Kong Country 3: Dixie Kong's Double Trouble!",
            "https://provider.test/game", Year: 1996);
        var igdb = new ProviderIdentityLink("igdb", "1092", true, false, true, Guid.NewGuid(), null, null, null)
        {
            TrustedGame = new("1092", release.Name, "https://provider.test/igdb", Year: 1995, Releases: [new(1995, "SNES")])
        };
        string[] aliases =
        [
            $"{title} (Europe) (En,Fr) (Rev 1)",
            $"{title} (Europe) (En,Fr) (Rev 1) (Virtual Console)",
            $"{title} (Germany) (En,De)",
            $"{title} (Germany) (En,De) (Rev 1) (Virtual Console)",
            $"{title} (USA) (En,Fr)",
            $"{title} (USA) (En,Fr) (Rev 1) (Virtual Console)",
            $"{title} (USA, Europe) (En,Fr) (Rev 1) (Switch Online)",
            alternate
        ];
        var service = Create(title, aliases, query => ErrorOrFactory.From<IReadOnlyList<ProviderGame>>(
                query == alternate.ToUpperInvariant() && undatedContender
                    ? [new("undated", alternate, "https://provider.test/game")]
                    : [release, differentGame]),
            [igdb], completeness: ProviderGameSearchCompleteness.ProviderLimited, providerId: "steamgriddb",
            datFamily: new([$"{title} (USA) (En,Fr)"], false), years: [],
            datLookupNames: aliases[..^1].ToDictionary(name => name, _ => title, StringComparer.Ordinal));
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        _queries.ShouldBe([title.ToUpperInvariant(), "DONKEY KONG COUNTRY 2 DIDDY'S KONG QUEST",
            release.Name.ToUpperInvariant(), alternate.ToUpperInvariant()]);
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.ProvisionalGameId.ShouldBe(undatedContender ? null : "36688");
        decision.Candidates[0].Game.ShouldBe(release);
        decision.LocalEvidence.ShouldNotBeNull().Names.ShouldBe(aliases);
        decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", "1092", igdb.Revision));
        _accepted.ShouldBeNull();
    }

    [Fact]
    public async Task DiscoverAsync_TurtlesInTimeDatBetaEntries_ReuseRetailSearchQueries()
    {
        const string title = "Teenage Mutant Ninja Turtles IV - Turtles in Time";
        var game = new ProviderGame("33864", "Teenage Mutant Ninja Turtles IV: Turtles in Time", "https://provider.test/game", Year: 1992);
        var igdb = new ProviderIdentityLink("igdb", "14697", true, false, true, Guid.NewGuid(), null, null, null)
        {
            TrustedGame = game with { Id = "14697", Releases = [new(1992, "SNES")] }
        };
        string[] releases = [$"{title} (Australia)", $"{title} (USA)", $"{title} (USA) (Beta 1)",
            $"{title} (USA) (Beta 2)", $"{title} (USA) (The Cowabunga Collection)"];
        var service = Create(title, releases, _ => ErrorOrFactory.From<IReadOnlyList<ProviderGame>>([game]), [igdb],
            completeness: ProviderGameSearchCompleteness.ProviderLimited, datFamily: new([$"{title} (USA)"], false),
            providerId: "steamgriddb", years: [],
            datLookupNames: releases[..^1].ToDictionary(name => name, _ => title, StringComparer.Ordinal));
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        var baseQuery = "TEENAGE MUTANT NINJA TURTLES IV TURTLES IN TIME";
        var taggedQuery = " (THE COWABUNGA COLLECTION)";
        _queries.ShouldBe([title.ToUpperInvariant(), baseQuery, game.Name.ToUpperInvariant(),
            title.ToUpperInvariant() + taggedQuery, baseQuery + taggedQuery]);
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.ProvisionalGameId.ShouldBe(game.Id);
        decision.LocalEvidence.ShouldNotBeNull().Names.ShouldBe(releases);
        _accepted.ShouldBeNull();
    }

    [Theory]
    [InlineData(ProviderGameSearchCompleteness.ProviderLimited, 1991, false, true)]
    [InlineData(ProviderGameSearchCompleteness.Complete, 1991, false, true)]
    [InlineData(ProviderGameSearchCompleteness.ProviderLimited, 1991, true, false)]
    [InlineData(ProviderGameSearchCompleteness.Complete, 1991, true, false)]
    [InlineData(ProviderGameSearchCompleteness.ProviderLimited, 2007, false, false)]
    [InlineData(ProviderGameSearchCompleteness.ProviderLimited, 2013, false, false)]
    [InlineData(ProviderGameSearchCompleteness.ProviderLimited, 2016, false, false)]
    public async Task DiscoverAsync_LinkToThePast_CatalogAliasCanCorroborateOriginalRelease(
        ProviderGameSearchCompleteness completeness, int artworkYear, bool undatedContender, bool accepted)
    {
        const string title = "Legend of Zelda, The - A Link to the Past";
        const string providerTitle = "The Legend of Zelda: A Link to the Past";
        var game = new ProviderGame("38124", providerTitle, "https://provider.test/game", Year: artworkYear);
        var igdb = new ProviderIdentityLink("igdb", "1026", true, false, true, Guid.NewGuid(), null, null, null)
        {
            TrustedGame = game with
            {
                Id = "1026",
                Year = 1991,
                Releases = [new(1991, "Super Famicom"), new(1992, "SNES"), new(2007, "Wii"), new(2013, "Wii U"), new(2016, "New Nintendo 3DS")]
            }
        };
        ArtworkPlatformAlias[] aliases = [new(59, "Super Famicom")];
        var service = Create(title, [$"{title} (France) (Beta 1)"], query => ErrorOrFactory.From<IReadOnlyList<ProviderGame>>(
                query == providerTitle.ToUpperInvariant() ? [game] : undatedContender ? [game with { Id = "undated", Name = title, Year = null }] : []),
            [igdb], completeness: completeness, datFamily: new([$"{title} (USA)"], false) { MatchedRetailTitles = [title] },
            providerId: "steamgriddb", years: [], artworkPlatformAliases: aliases,
            datLookupNames: new Dictionary<string, string> { [$"{title} (France) (Beta 1)"] = title });
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        _queries.ShouldContain(providerTitle.ToUpperInvariant());
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(accepted ? "AutoAccepted" : "NeedsReview");
        decision.ProvisionalGameId.ShouldBeNull();
        decision.Candidates[0].Game.ShouldBe(game);
        decision.Candidates[0].Evidence.ShouldContain("Edition-preserving name matches local evidence.");
        decision.LocalEvidence.ShouldNotBeNull().Names.ShouldNotContain(providerTitle);
        decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", "1026", igdb.Revision));
        if (accepted)
        {
            decision.Explanation.ShouldContain("Super Famicom");
            decision.ArtworkPlatformAliases.ShouldBe(aliases);
        }
        else
            decision.ArtworkPlatformAliases.ShouldBeNull();
        _accepted.ShouldBe(accepted ? game : null);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task DiscoverAsync_PhantasyStarIVTrustedTitle_FindsUndatedGameForReview(bool trusted)
    {
        const string title = "Phantasy Star IV";
        const string providerTitle = "Phantasy Star IV: The End of the Millennium";
        var game = new ProviderGame("39080", providerTitle, "https://provider.test/game");
        var igdb = new ProviderIdentityLink("igdb", "1230", false, false, trusted, Guid.NewGuid(), null, null, null)
        {
            TrustedGame = game with { Id = "1230", Year = 1993, Releases = [new(1993, "Genesis")] }
        };
        var service = Create(title, [$"{title} (USA) (Sample)"], query => ErrorOrFactory.From<IReadOnlyList<ProviderGame>>(
                query == providerTitle.ToUpperInvariant() ? [game] : []),
            [igdb], completeness: ProviderGameSearchCompleteness.ProviderLimited, datFamily: new([$"{title} (USA)"], false),
            providerId: "steamgriddb", years: [], platforms: ["genesis"],
            datLookupNames: new Dictionary<string, string> { [$"{title} (USA) (Sample)"] = title });
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        _queries.Contains(providerTitle.ToUpperInvariant()).ShouldBe(trusted);
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.ProvisionalGameId.ShouldBeNull();
        if (trusted)
        {
            var candidate = decision.Candidates.ShouldHaveSingleItem();
            candidate.Game.ShouldBe(game);
            candidate.Conflicts.ShouldBeEmpty();
            decision.Explanation.ShouldContain("no release year");
        }
        else
            decision.Candidates.ShouldBeEmpty();
        _accepted.ShouldBeNull();
    }

    [Theory]
    [InlineData(ProviderGameSearchCompleteness.Complete)]
    [InlineData(ProviderGameSearchCompleteness.ProviderLimited)]
    public async Task DiscoverAsync_FinalFantasyIIITrustedIgdbAlias_Selects1994Provisionally(
        ProviderGameSearchCompleteness completeness)
    {
        const string title = "Final Fantasy III";
        var wrong = new ProviderGame("5288929", title, "https://provider.test/game", Year: 1990);
        var expected = new ProviderGame("8236", "Final Fantasy VI", "https://provider.test/game", Year: 1994);
        var igdb = new ProviderIdentityLink("igdb", "426", false, false, true, Guid.NewGuid(), null, null, null)
        {
            TrustedGame = new("426", title, "https://provider.test/igdb", Year: 1994, Releases: [new(1994, "SNES")],
                Aliases: ["FF6", "Final Fantasy 6", "Final Fantasy VI", "FINAL FANTASY III", "Final Fantasy 3", "FFVI"])
        };
        var service = Create(title, [], query => query == "FINAL FANTASY VI" ? new[] { expected } : new[] { wrong },
            [igdb], completeness: completeness, datFamily: new([title], false), providerId: "steamgriddb", years: []);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        _queries.ShouldBe(["FINAL FANTASY III", "FINAL FANTASY 3", "FINAL FANTASY 6", "FINAL FANTASY VI"]);
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.ProvisionalGameId.ShouldBe(expected.Id);
        decision.Candidates.Select(candidate => candidate.Game.Id).ShouldBe([expected.Id, wrong.Id]);
        decision.Explanation.ShouldContain("trusted IGDB alias");
        decision.LocalEvidence.ShouldNotBeNull().Names.ShouldBeEmpty();
        decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", "426", igdb.Revision));
        _accepted.ShouldBeNull();
    }

    [Theory]
    [InlineData("untrusted", false)]
    [InlineData("wrong system", false)]
    [InlineData("ambiguous DAT", false)]
    [InlineData("budget exceeded", false)]
    [InlineData("undated primary", false)]
    [InlineData("competing alias", true)]
    [InlineData("undated alias", true)]
    [InlineData("wrong year", true)]
    [InlineData("edition conflict", true)]
    [InlineData("provider cap", true)]
    public async Task DiscoverAsync_FinalFantasyIIIAliasWithoutSufficientEvidence_StaysInReview(string scenario,
        bool searchesAlias)
    {
        const string title = "Final Fantasy III";
        const string alternate = "Final Fantasy VI";
        var alias = new ProviderGame("8236", scenario == "edition conflict" ? alternate + " Remastered" : alternate,
            "https://provider.test/game", Year: scenario == "undated alias" ? null : scenario == "wrong year" ? 1995 : 1994);
        var original = new ProviderGame("5288929", title, "https://provider.test/game",
            Year: scenario == "undated primary" ? null : 1990);
        var igdb = new ProviderIdentityLink("igdb", "426", false, false, scenario != "untrusted", Guid.NewGuid(), null, null, null)
        {
            TrustedGame = new("426", title, "https://provider.test/igdb",
                Releases: [new(1994, scenario == "wrong system" ? "PS5" : "SNES")],
                Aliases: scenario == "budget exceeded"
                    ? [alternate, "Alias One", "Alias Two", "Alias Three", "Alias Four", "Alias Five"]
                    : [alternate])
        };
        ProviderGame[] aliasResults = scenario == "competing alias" ? [alias, alias with { Id = "9999" }] : [alias];
        var service = Create(title, [], query => query == "FINAL FANTASY VI" ? aliasResults : [original],
            [igdb], completeness: ProviderGameSearchCompleteness.ProviderLimited,
            datFamily: new([title], scenario == "ambiguous DAT"), providerId: "steamgriddb", years: []);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);
        if (scenario == "provider cap")
            _adapter.SearchAsync("FINAL FANTASY VI", Arg.Any<CancellationToken>())
                .Returns(_ =>
                {
                    _queries.Add("FINAL FANTASY VI");
                    return (ErrorOr<ProviderGameSearchResult>)new ProviderGameSearchResult([alias], ProviderGameSearchCompleteness.BudgetLimited, 1);
                });

        await service.DiscoverAsync(1, null, default);

        _queries.ShouldBe(searchesAlias ? ["FINAL FANTASY III", "FINAL FANTASY VI"] : ["FINAL FANTASY III"]);
        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.ProvisionalGameId.ShouldBeNull();
        _accepted.ShouldBeNull();
    }

    [Theory]
    [InlineData("ToeJam & Earl", "ToeJam & Earl", "34242", 1991)]
    [InlineData("Shinobi III - Return of the Ninja Master", "Shinobi III : Return of the Ninja Master", "36280", 1993)]
    public async Task DiscoverAsync_SteamGridDbUndatedExactTitle_ExplainsWhyTheGameNeedsReview(
        string title, string providerTitle, string id, int year)
    {
        var game = new ProviderGame(id, providerTitle, "https://provider.test/game");
        var igdb = new ProviderIdentityLink("igdb", "1230", false, false, true, Guid.NewGuid(), null, null, null)
        {
            TrustedGame = new("1230", title, "https://provider.test/igdb", Releases: [new(year, "Genesis")])
        };
        var service = Create(title, [], _ => new[] { game }, [igdb],
            completeness: ProviderGameSearchCompleteness.ProviderLimited, datFamily: new([title], false),
            providerId: "steamgriddb", years: [], platforms: ["genesis"]);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.Candidates.ShouldHaveSingleItem().Game.ShouldBe(game);
        decision.Explanation.ShouldContain("no release year");
        decision.ProvisionalGameId.ShouldBeNull();
        _accepted.ShouldBeNull();
    }

    [Theory]
    [InlineData("untrusted")]
    [InlineData("suppressed")]
    [InlineData("different game")]
    [InlineData("another platform")]
    [InlineData("original year only on another platform")]
    public async Task DiscoverAsync_SonicWithoutApplicableTrustedPlatformYear_PreservesBasicRanking(string scenario)
    {
        var igdb = SonicIgdb();
        var game = igdb.TrustedGame.ShouldNotBeNull();
        var source = scenario switch
        {
            "untrusted" => igdb with { Trusted = false },
            "suppressed" => igdb with { Suppressed = true },
            "different game" => igdb with { TrustedGame = game with { Id = "42" } },
            "another platform" => igdb with { TrustedGame = game with { Releases = [new(1991, "Arcade")] } },
            "original year only on another platform" => igdb with
            {
                TrustedGame = game with { Releases = [new(1991, "Arcade"), new(2000, "Genesis"), new(2001, "Genesis")] }
            },
            _ => throw new ArgumentOutOfRangeException(nameof(scenario))
        };
        var service = CreateSonicSteamGridDb([SonicGame("1", 2006), SonicGame("2", 1991)], [source]);

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.Candidates.Select(candidate => candidate.Game.Id).ShouldBe(["1", "2"]);
        decision.Candidates.SelectMany(candidate => candidate.Evidence)
            .ShouldNotContain("Release year matches the trusted IGDB game on the local platform.");
        _accepted.ShouldBeNull();
    }

    [Theory]
    [InlineData("same year")]
    [InlineData("unknown year")]
    [InlineData("edition conflict")]
    [InlineData("ambiguous DAT")]
    [InlineData("truncated")]
    [InlineData("conflicting local year")]
    public async Task DiscoverAsync_SteamGridDbUnresolvedEvidence_StaysInReview(string scenario)
    {
        var original = SonicGame("2", 1991);
        ProviderGame[] games = scenario switch
        {
            "same year" => [original, SonicGame("3", 1991)],
            "unknown year" => [original, SonicGame("3", null)],
            "edition conflict" => [original with { Name = "Sonic the Hedgehog (Prototype)" }],
            _ => [original]
        };
        var completeness = scenario == "truncated" ? ProviderGameSearchCompleteness.BudgetLimited
            : ProviderGameSearchCompleteness.Complete;
        var datFamily = new DatFamilySearchEvidence(["Sonic the Hedgehog"], scenario == "ambiguous DAT");
        var service = CreateSonicSteamGridDb(games, [SonicIgdb()], completeness: completeness, datFamily: datFamily,
            years: scenario == "conflicting local year" ? [2006] : []);

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.ProvisionalGameId.ShouldBeNull();
        _accepted.ShouldBeNull();
    }

    [Theory]
    [InlineData("Donkey Kong Country", "36958", 1994)]
    [InlineData("Super Mario Kart", "37465", 1992)]
    [InlineData("Super Mario World", "36886", 1990)]
    public async Task DiscoverAsync_SteamGridDbExactTitleAndCatalogYear_AcceptsWithoutIgdb(string title, string id, int year)
    {
        var original = new ProviderGame(id, title, "https://provider.test/game", Year: year);
        var service = Create(title, [], _ => ErrorOrFactory.From<IReadOnlyList<ProviderGame>>([original]),
            completeness: ProviderGameSearchCompleteness.Complete, providerId: "steamgriddb", years: [year]);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("AutoAccepted");
        decision.Explanation.ShouldContain("local catalog evidence");
        decision.Dependencies.ShouldNotBeNull().ShouldBeEmpty();
        _accepted.ShouldBe(original);
    }

    [Theory]
    [InlineData(null, 1991)]
    [InlineData(1991, null)]
    public async Task DiscoverAsync_SteamGridDbSingleExactTitleWithoutCorroboratedYear_StaysInReview(int? localYear, int? providerYear)
    {
        var service = CreateSonicSteamGridDb([SonicGame("2", providerYear)], [], years: localYear is { } year ? [year] : []);

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.Explanation.ShouldContain("corroborated release year");
        _accepted.ShouldBeNull();
    }

    [Theory]
    [InlineData(ProviderGameSearchCompleteness.Complete)]
    [InlineData(ProviderGameSearchCompleteness.ProviderLimited)]
    public async Task DiscoverAsync_SteamGridDbExactTitleAndYearFromCappedSearch_StaysInReview(
        ProviderGameSearchCompleteness completeness)
    {
        var game = SonicGame("35571", 1991);
        var service = CreateSonicSteamGridDb([game], [SonicIgdb()], datFamily: new([game.Name], false)
        {
            MatchedRetailTitles = [game.Name]
        });
        _adapter.SearchAsync(Arg.Any<string>(), Arg.Any<CancellationToken>())
            .Returns((ErrorOr<ProviderGameSearchResult>)new ProviderGameSearchResult([game], completeness, 1));

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.ProvisionalGameId.ShouldBeNull();
        _accepted.ShouldBeNull();
    }

    [Fact]
    public async Task DiscoverAsync_SteamGridDbIncompleteAliasSearch_OnlySelectsProvisionally()
    {
        var game = SonicGame("35571", 1991);
        var service = CreateSonicSteamGridDb([game], [SonicIgdb()],
            datFamily: new(["Sonic the Hedgehog", "Sonic Regional Title"], false));
        _adapter.SearchAsync("SONIC REGIONAL TITLE", Arg.Any<CancellationToken>())
            .Returns((ErrorOr<ProviderGameSearchResult>)new ProviderGameSearchResult([], ProviderGameSearchCompleteness.ProviderLimited, 100));

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe("NeedsReview");
        decision.ProvisionalGameId.ShouldBe(game.Id);
        _accepted.ShouldBeNull();
    }

    [Theory]
    [InlineData(1991)]
    [InlineData(null)]
    public async Task DiscoverAsync_SteamGridDbVerifiedBridge_PreservesAutomaticAcceptance(int? year)
    {
        var original = SonicGame("2", year);
        var bridge = Substitute.For<IArtworkIdentityBridge>();
        bridge.SourceProviderId.Returns("igdb");
        bridge.TargetProviderId.Returns("steamgriddb");
        bridge.ResolveAsync("3192", Arg.Any<CancellationToken>())
            .Returns((ErrorOr<ArtworkBridgeMatch?>)new ArtworkBridgeMatch(original, "Verified store ID."));
        var igdb = SonicIgdb();
        var service = CreateSonicSteamGridDb([], [igdb], [bridge], ProviderGameSearchCompleteness.ProviderLimited);

        await service.DiscoverAsync(1, null, default);

        _decision.ShouldNotBeNull().State.ShouldBe("AutoAccepted");
        _decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().ShouldBe(new("igdb", "3192", igdb.Revision));
        _accepted.ShouldBe(original);
        _queries.ShouldBeEmpty();
    }

    [Theory]
    [InlineData("same", false)]
    [InlineData("replacement", true)]
    [InlineData("lost trust", true)]
    [InlineData("new evidence", true)]
    [InlineData("previous provisional policy", true)]
    [InlineData("previous artwork policy", true)]
    public async Task DiscoverAsync_SteamGridDbRecentReview_RechecksWhenIgdbDependencyChanges(string scenario, bool shouldSearch)
    {
        var igdb = SonicIgdb();
        var cachedDependencies = scenario == "new evidence" ? Array.Empty<ProviderIdentityDependency>() :
            [new("igdb", "3192", scenario == "replacement" ? Guid.NewGuid() : igdb.Revision)];
        var cached = new ProviderIdentityDecision("NeedsReview", "Previous review.", "catalog", "fingerprint",
            [], cachedDependencies)
        {
            ProvisionalGameId = "2",
            ProvisionalPolicyVersion = scenario == "previous provisional policy" ? null : ProvisionalProviderMatchPolicy.Version,
            ArtworkReleasePolicyVersion = scenario == "previous artwork policy" ? "steamgriddb-title-year-18" : "steamgriddb-title-year-19"
        };
        var service = CreateSonicSteamGridDb([SonicGame("2", 1991)],
            [igdb with { Trusted = scenario != "lost trust" },
                new("steamgriddb", null, false, false, false, Guid.Empty, "fingerprint", _clock.GetUtcNow(), cached)],
            completeness: ProviderGameSearchCompleteness.ProviderLimited,
            datFamily: new(["Sonic the Hedgehog"], false) { MatchedRetailTitles = ["Sonic the Hedgehog"] });

        await service.DiscoverAsync(1, null, default);

        _queries.Count.ShouldBe(shouldSearch ? 1 : 0);
        (_accepted?.Id).ShouldBe(shouldSearch && scenario != "lost trust" ? "2" : null);
    }

    [Theory]
    [InlineData("old", false, false, true)]
    [InlineData("unversioned", false, false, true)]
    [InlineData("missing decision", false, false, true)]
    [InlineData("current", false, false, false)]
    [InlineData("old", true, false, false)]
    [InlineData("old", false, true, false)]
    public async Task DiscoverAsync_TrustedArtwork_RechecksOnlyOutdatedAutomaticLinks(
        string policy, bool confirmed, bool suppressed, bool shouldSearch)
    {
        const string currentPolicy = "steamgriddb-title-year-19";
        var game = SonicGame("2", 1991);
        var previous = new ProviderIdentityDecision("AutoAccepted", "Previous match.", "catalog", "fingerprint", [])
        {
            ArtworkReleasePolicyVersion = policy switch
            {
                "current" => currentPolicy,
                "old" => "steamgriddb-title-year-8",
                _ => null
            }
        };
        var link = new ProviderIdentityLink("steamgriddb", game.Id, confirmed, suppressed, true, Guid.Empty,
            "fingerprint", _clock.GetUtcNow(), policy == "missing decision" ? null : previous);
        var service = CreateSonicSteamGridDb([game, SonicGame("3", 1991)], [SonicIgdb(), link]);

        await service.DiscoverAsync(1, null, default);

        _queries.Count.ShouldBe(shouldSearch ? 1 : 0);
        if (shouldSearch)
        {
            _decision.ShouldNotBeNull().State.ShouldBe("NeedsReview");
            _decision.ArtworkReleasePolicyVersion.ShouldBe(currentPolicy);
            _accepted.ShouldBeNull();
        }
        else
            _decision.ShouldBeNull();
    }

    [Theory]
    [InlineData("SNES", "SNES", 1992, false, false)]
    [InlineData("SNES", "Super Famicom", 1992, false, false)]
    [InlineData("SNES", "Super Famicom", 1994, true, false)]
    [InlineData("Arcade", "Arcade", 1992, true, false)]
    [InlineData("SNES", "SNES", 1992, false, true)]
    public async Task DiscoverAsync_ArcadeAndConsoleShareYear_UsesOnlyIndependentPlatformEvidence(
        string platform, string localRelease, int artworkYear, bool accepted, bool previouslyTrusted)
    {
        const string title = "Lethal Enforcers";
        var artwork = new ProviderGame("36058", title, "https://provider.test/artwork", Year: artworkYear);
        var igdb = SonicIgdb() with
        {
            TrustedGame = new("3192", title, "https://provider.test/game", Year: 1992,
                Releases: [new(1992, "arcade"), new(1992, localRelease), new(1994, localRelease)])
        };
        var candidate = new ProviderIdentityCandidate(artwork, 100, true, ["Release year matches the trusted IGDB game on the local platform."], []);
        var prior = new ProviderIdentityDecision("AutoAccepted", "Previous year match.", "catalog", "fingerprint", [candidate],
            [new("igdb", "3192", igdb.Revision)])
        { ArtworkReleasePolicyVersion = "steamgriddb-title-year-14" };
        var previous = new ProviderIdentityLink("steamgriddb", artwork.Id, false, false, true, Guid.Empty, null, null, prior);
        var service = Create(title, [], _ => new[] { artwork }, previouslyTrusted ? [igdb, previous] : [igdb],
            completeness: ProviderGameSearchCompleteness.ProviderLimited, providerId: "steamgriddb", years: [], platforms: [platform],
            datFamily: new([title], false) { MatchedRetailTitles = [title] }, artworkPlatformAliases: [new(42, "Super Famicom")]);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);

        await service.DiscoverAsync(1, null, default);

        var decision = _decision.ShouldNotBeNull();
        decision.State.ShouldBe(accepted ? "AutoAccepted" : "NeedsReview");
        decision.ProvisionalGameId.ShouldBeNull();
        _accepted.ShouldBe(accepted ? artwork : null);
        if (!accepted)
        {
            decision.Explanation.ShouldContain("arcade release");
            decision.Candidates.Single().Evidence.ShouldNotContain("Release year matches the trusted IGDB game on the local platform.");
        }
    }

    [Theory]
    [InlineData("alias on another system", true)]
    [InlineData("arcade year only", true)]
    [InlineData("direct system without aliases", true)]
    [InlineData("shared arcade day", false)]
    [InlineData("console year only", false)]
    [InlineData("wrong day", false)]
    [InlineData("other console", false)]
    [InlineData("same primary title", false)]
    [InlineData("rival on local alias", false)]
    [InlineData("undated rival with unknown platform", false)]
    [InlineData("dated rival alias", false)]
    [InlineData("rival only in exact search", false)]
    [InlineData("incomplete exact search", false)]
    [InlineData("second gallery", false)]
    [InlineData("IGDB exact search throttled", false)]
    [InlineData("IGDB day lookup throttled", false)]
    [InlineData("bridge and IGDB cooldown", false)]
    [InlineData("bridge and gallery cooldown", false)]
    public async Task DiscoverAsync_ExactConsoleDay_DistinguishesGalleryFromNamesakes(string scenario, bool accepts)
    {
        const string title = "Example Game";
        var day = new DateOnly(1995, 3, 11);
        var gallery = new ProviderGame("42", title, "", Year: day.Year);
        var rival = new ProviderGame("99", "Different title", "", Platforms: ["Other"], Aliases: [title], Releases: [new(null, "Other")]);
        rival = scenario switch
        {
            "same primary title" => rival with { Name = title },
            "rival on local alias" => rival with { Platforms = ["Regional console"] },
            "undated rival with unknown platform" => rival with { Platforms = [] },
            "dated rival alias" => rival with { Year = day.Year },
            _ => rival
        };
        var system = scenario switch { "other console" => "Another console", "direct system without aliases" => "Console", _ => "Regional console" };
        var rivals = scenario == "arcade year only" ? Array.Empty<ProviderGame>() : [rival];
        var localRelease = new ProviderRelease(day.Year, system);
        ProviderRelease[] releases = scenario == "alias on another system" ? [localRelease] : [localRelease, new(day.Year, "Arcade")];
        var game = new ProviderGame("1", title, "", Year: day.Year, Releases: releases);
        var current = game with
        {
            Releases = releases.Select(r => r with
            {
                ReleaseDay = r.Platform == "Arcade" ? (scenario == "shared arcade day" ? day : null) :
                    scenario == "console year only" ? null : day
            }).ToArray()
        };
        var source = new ProviderIdentityLink("igdb", game.Id, false, false, true, Guid.NewGuid(), null, null,
            new("AutoAccepted", "Retail title", "catalog", "fingerprint", rivals.Select(r => new ProviderIdentityCandidate(r, 0, false, [], [])).ToArray()))
        { TrustedGame = game };
        var igdb = Substitute.For<IProviderIdentityAdapter>();
        igdb.Id.Returns("igdb");
        igdb.GetAvailabilityAsync(Arg.Any<CancellationToken>()).Returns(new ProviderAvailability(true, true));
        var now = _clock.GetUtcNow();
        var throttle = new ProviderThrottle("igdb", now.AddSeconds(30), RequestRejected: true);
        var galleryRetryAt = now.AddSeconds(5);
        var exact = new ProviderGameSearchResult(scenario == "rival only in exact search" ? [game, rival, rival with { Id = "100", Name = title }] :
            [game, .. rivals], scenario == "incomplete exact search" ? ProviderGameSearchCompleteness.BudgetLimited : ProviderGameSearchCompleteness.Complete, 500);
        igdb.SearchExactTitleAsync(title, Arg.Any<CancellationToken>()).Returns(scenario switch
        {
            "IGDB exact search throttled" => (ErrorOr<ProviderGameSearchResult>)ArtworkProviderErrors.Throttled(throttle),
            "bridge and IGDB cooldown" => (ErrorOr<ProviderGameSearchResult>)
                ArtworkProviderErrors.Throttled(throttle with { RequestRejected = false }),
            _ => exact
        });
        igdb.ResolveAsync(game.Id, Arg.Any<CancellationToken>()).Returns(scenario == "IGDB day lookup throttled"
            ? (ErrorOr<ProviderGame>)ArtworkProviderErrors.Throttled(throttle) : current);
        IArtworkIdentityBridge? bridge = null;
        if (scenario is "bridge and IGDB cooldown" or "bridge and gallery cooldown")
        {
            bridge = Substitute.For<IArtworkIdentityBridge>();
            bridge.SourceProviderId.Returns("igdb");
            bridge.TargetProviderId.Returns("steamgriddb");
            bridge.ResolveAsync(game.Id, Arg.Any<CancellationToken>()).Returns((ErrorOr<ArtworkBridgeMatch?>)
                ArtworkProviderErrors.Throttled(throttle with { RequestRejected = scenario == "bridge and IGDB cooldown" }));
        }
        var service = Create(title, [], _ => scenario == "second gallery" ? new[] { gallery, gallery with { Id = "43" } } : [gallery], [source],
            bridge is null ? null : [bridge],
            completeness: ProviderGameSearchCompleteness.ProviderLimited, datFamily: new([title], false) { MatchedRetailTitles = [title] },
            providerId: "steamgriddb", years: [], platforms: ["Console"], artworkPlatformAliases: scenario == "direct system without aliases" ? [] : [new(42, "Regional console")], otherAdapter: igdb);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);
        _adapter.ResolveAsync(gallery.Id, Arg.Any<CancellationToken>()).Returns(scenario == "bridge and gallery cooldown"
            ? (ErrorOr<ProviderGame>)ArtworkProviderErrors.RateLimited(galleryRetryAt)
            : gallery with { ReleaseDay = scenario == "wrong day" ? day.AddDays(1) : day });

        var result = await service.DiscoverAsync(1, null, default);

        if (scenario is "IGDB exact search throttled" or "IGDB day lookup throttled" or "bridge and IGDB cooldown")
        {
            _decision.ShouldBeNull();
            _accepted.ShouldBeNull();
            result.RetryAfterByProvider["steamgriddb"].ShouldBe(throttle.RetryAt);
            result.ThrottlesByProvider["steamgriddb"].ShouldBe(throttle);
            return;
        }
        if (scenario == "bridge and gallery cooldown")
        {
            _decision.ShouldBeNull();
            _accepted.ShouldBeNull();
            result.RetryAfterByProvider["steamgriddb"].ShouldBe(galleryRetryAt);
            result.ThrottlesByProvider.ContainsKey("steamgriddb").ShouldBeFalse();
            result.ThrottlesByProvider["igdb"].ShouldBe(throttle with { RequestRejected = false });
            return;
        }
        result.RetryAfterByProvider.ShouldBeEmpty();
        _decision.ShouldNotBeNull().State.ShouldBe(accepts ? "AutoAccepted" : "NeedsReview");
        _accepted.ShouldBe(accepts ? gallery : null);
        if (accepts)
        {
            _decision.Explanation.ShouldContain("1995-03-11");
            _decision.Explanation.ShouldContain(system);
            _decision.Dependencies.ShouldNotBeNull().ShouldHaveSingleItem().Revision.ShouldBe(source.Revision);
            if (scenario == "direct system without aliases")
                _decision.ArtworkPlatformAliases.ShouldBeNull();
            else
                _decision.ArtworkPlatformAliases.ShouldNotBeNull().ShouldHaveSingleItem().Name.ShouldBe(system);
        }
    }

    [Theory]
    [InlineData(false, false, true, 7)]
    [InlineData(true, false, false, 7)]
    [InlineData(false, true, false, 6)]
    public async Task DiscoverAsync_ExtraPrimarySpelling_ChecksEveryRegionalAndEditionQuery(
        bool lastQueryHasRival, bool extraEdition, bool accepts, int expectedQueries)
    {
        const string title = "Game III - Subtitle";
        const string providerTitle = "Game III: Subtitle";
        const string regional = "Regional - Title";
        string[] names = extraEdition ? [title + " (Collection)", "Another Edition"] : [title + " (Collection)"];
        var day = new DateOnly(1992, 2, 28);
        var retail = new ProviderGame("1", providerTitle, "", Year: day.Year, Releases: [new(day.Year, "Console"), new(day.Year, "Arcade")]);
        var gallery = new ProviderGame("42", providerTitle, "", Year: day.Year);
        var source = new ProviderIdentityLink("igdb", retail.Id, true, false, true, Guid.NewGuid(), null, null, null) { TrustedGame = retail };
        var igdb = Substitute.For<IProviderIdentityAdapter>();
        igdb.Id.Returns("igdb");
        igdb.GetAvailabilityAsync(Arg.Any<CancellationToken>()).Returns(new ProviderAvailability(true, true));
        igdb.SearchExactTitleAsync(providerTitle, Arg.Any<CancellationToken>()).Returns((ErrorOr<ProviderGameSearchResult>)
            new ProviderGameSearchResult([retail], ProviderGameSearchCompleteness.Complete, 500));
        igdb.ResolveAsync(retail.Id, Arg.Any<CancellationToken>()).Returns((ErrorOr<ProviderGame>)(retail with
        { Releases = [new(day.Year, "Console") { ReleaseDay = day }, new(day.Year, "Arcade")] }));
        var service = Create(title, names, query => lastQueryHasRival && query == "GAME III SUBTITLE (COLLECTION)"
            ? new[] { gallery, gallery with { Id = "43", Year = null } } : [gallery], [source],
            completeness: ProviderGameSearchCompleteness.ProviderLimited, datFamily: new([regional, title], false) { MatchedRetailTitles = [title] },
            providerId: "steamgriddb", years: [], platforms: ["Console"], otherAdapter: igdb);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);
        _adapter.ResolveAsync(gallery.Id, Arg.Any<CancellationToken>()).Returns((ErrorOr<ProviderGame>)(gallery with { ReleaseDay = day }));

        await service.DiscoverAsync(1, null, default);

        _queries.Count.ShouldBe(expectedQueries);
        _decision.ShouldNotBeNull().State.ShouldBe(accepts ? "AutoAccepted" : "NeedsReview");
        _accepted.ShouldBe(accepts ? gallery : null);
    }

    private ProviderIdentityService CreateSonicSteamGridDb(IReadOnlyList<ProviderGame> games,
        IReadOnlyList<ProviderIdentityLink> links, IReadOnlyList<IArtworkIdentityBridge>? bridges = null,
        ProviderGameSearchCompleteness completeness = ProviderGameSearchCompleteness.Complete,
        DatFamilySearchEvidence? datFamily = null, IReadOnlyList<int>? years = null,
        IReadOnlyList<ArtworkPlatformAlias>? artworkPlatformAliases = null)
    {
        var service = Create("Sonic the Hedgehog", [], _ => ErrorOrFactory.From(games), links, bridges, completeness,
            datFamily: datFamily, providerId: "steamgriddb", years: years ?? [], platforms: ["genesis"],
            artworkPlatformAliases: artworkPlatformAliases);
        _adapter.IdentityScope.Returns(ProviderIdentityScope.CrossPlatformArtwork);
        return service;
    }

    private static ProviderGame SonicGame(string id, int? year) => new(id, "Sonic the Hedgehog", "https://provider.test/game", Year: year);

    private static ProviderIdentityLink SonicIgdb() =>
        new("igdb", "3192", false, false, true, Guid.NewGuid(), null, null, null)
        {
            TrustedGame = SonicGame("3192", 1991) with { Releases = [new(1991, "Genesis"), new(2000, "Genesis"), new(2006, "Arcade")] }
        };
}
