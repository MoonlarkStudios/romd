using NSubstitute;
using Romd.Admin.Application.MetadataProviders;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.MetadataProviders;

public sealed partial class ProviderIdentityServiceTests
{
    [Theory]
    [InlineData("dotted alias", true)]
    [InlineData("different expansion", false)]
    [InlineData("extra edition", false)]
    [InlineData("canonical remake", false)]
    [InlineData("truncated alias", false)]
    [InlineData("different sequel", false)]
    [InlineData("missing retail", false)]
    [InlineData("limited relevance", false)]
    [InlineData("limited exact", false)]
    [InlineData("same-system rival", false)]
    [InlineData("unknown-system rival", false)]
    [InlineData("conflicting system rows", false)]
    [InlineData("other-system release", false)]
    [InlineData("changed response", false)]
    public async Task DiscoverAsync_DottedInitialismRequiresTheFullExpansionAndSystem(string scenario, bool accepts)
    {
        const string title = "ABC - Alpha Bravo Charlie";
        const string dotted = "A.B.C.: Alpha Bravo Charlie";
        var game = new ProviderGame("42", scenario == "canonical remake" ? "A.B.C. Remake" : "A.B.C.", "https://example.test/42", Platforms: ["Genesis"],
            Aliases: [scenario switch
            {
                "different expansion" => "A.B.C.: Alpha Blue Charlie",
                "extra edition" => dotted + " Deluxe",
                "truncated alias" => "A.B.C.",
                "different sequel" => dotted + " II",
                _ => dotted
            }], Releases: [new(1991, scenario == "other-system release" ? "Wii" : "Genesis")]);
        var rival = game with
        {
            Id = "43",
            Name = title,
            Platforms = scenario switch { "unknown-system rival" => [], "same-system rival" => ["Genesis"], _ => ["Wii"] },
            Releases = scenario == "conflicting system rows" ? [new(1991, "Genesis")] : []
        };
        var service = Create(title, [], _ => scenario == "changed response" ? new[] { game with { Year = 2000 } } : [],
            datFamily: new([title], false) { MatchedRetailTitles = scenario == "missing retail" ? [] : [title] },
            providerId: "igdb", platforms: ["Genesis"], years: [], completeness: scenario == "limited relevance"
                ? ProviderGameSearchCompleteness.ProviderLimited : ProviderGameSearchCompleteness.Complete);
        _adapter.SearchExactTitleAsync(Arg.Any<string>(), Arg.Any<CancellationToken>()).Returns(call =>
        {
            var query = call.ArgAt<string>(0);
            ProviderGame[] hits = query == dotted ? [game] : query == title && scenario is
                "same-system rival" or "unknown-system rival" or "conflicting system rows" ? [rival] : [];
            return new ProviderGameSearchResult(hits, scenario == "limited exact" ? ProviderGameSearchCompleteness.ProviderLimited :
                ProviderGameSearchCompleteness.Complete, 500);
        });

        await service.DiscoverAsync(1, null, default);

        _accepted.ShouldBe(accepts ? game : null);
        if (accepts)
        {
            _decision.ShouldNotBeNull().Explanation.ShouldContain("punctuation");
            _decision.RequiresIgdbRetailEvidence.ShouldBeTrue();
        }
    }

    [Theory]
    [InlineData("SNES", true)]
    [InlineData("NES", false)]
    [InlineData("unknown", false)]
    public async Task DiscoverAsync_ElisionChecksBothSpellingsAndTheirPlatforms(string system, bool accepts)
    {
        const string title = "Ghouls ’N Ghosts";
        var dated = new ProviderGame("42", "Ghouls'n Ghosts", "https://example.test/42", Platforms: ["SNES"],
            Releases: [new(1991, "SNES")]);
        var other = dated with
        {
            Id = "43",
            Name = "Ghouls 'n Ghosts",
            Platforms = system == "unknown" ? [] : ["GBA"],
            Releases = system == "unknown" ? [] : [new(2002, "GBA")]
        };
        var service = Create(title, [], _ => new[] { other }, providerId: "igdb", years: [], platforms: [system == "unknown" ? "SNES" : system],
            datFamily: new([title], false) { MatchedRetailTitles = [title] });
        _adapter.SearchExactTitleAsync(Arg.Any<string>(), Arg.Any<CancellationToken>()).Returns(call =>
            new ProviderGameSearchResult(call.ArgAt<string>(0) switch
            {
                "Ghouls'n Ghosts" => [dated],
                "Ghouls 'n Ghosts" => [other],
                _ => []
            }, ProviderGameSearchCompleteness.Complete, 500));

        await service.DiscoverAsync(1, null, default);

        _accepted.ShouldBe(accepts ? dated : null);
        _decision.ShouldNotBeNull().Candidates.Count.ShouldBe(2);
    }

    [Theory]
    [InlineData("ARCADE - Space Patrol")]
    [InlineData("Player's Choice")]
    [InlineData("Rock n Roll")]
    [InlineData("Rock 'n' Roll")]
    [InlineData("Game+ Edition")]
    public async Task DiscoverAsync_OtherPunctuationAndEditionTokensDoNotStartVariantLookups(string title)
    {
        var service = Create(title, [], _ => Array.Empty<ProviderGame>(), providerId: "igdb", years: [],
            datFamily: new([title], false) { MatchedRetailTitles = [title] });

        await service.DiscoverAsync(1, null, default);

        _accepted.ShouldBeNull();
        await _adapter.DidNotReceive().SearchExactTitleAsync(Arg.Any<string>(), Arg.Any<CancellationToken>());
    }
}
