using ErrorOr;
using Romd.Domain.Catalog;

namespace Romd.Admin.Application.MetadataProviders;

public sealed partial class ProviderIdentityService
{
    private static async Task<ErrorOr<(ProviderIdentityDecision, RetailMatch?)>> VerifyRetailPunctuationAsync(
        IProviderIdentityAdapter adapter, IdentityFacts facts, ProviderIdentityDecision original, IReadOnlyList<string> spellings,
        CancellationToken ct)
    {
        var games = original.Candidates.ToDictionary(c => c.Game.Id, c => c.Game, StringComparer.Ordinal);
        var witnessed = new HashSet<string>(StringComparer.Ordinal);
        var originalName = ProviderIdentityNames.Normalize(facts.Name);
        foreach (var spelling in spellings.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var search = await adapter.SearchExactTitleAsync(spelling, ct);
            if (search.IsError)
                return search.Errors;
            if (!Exhausted(search.Value))
                return (original with { State = "NeedsReview", Explanation = "The exact IGDB punctuation lookup was incomplete." }, null);

            var name = ProviderIdentityNames.Normalize(spelling);
            foreach (var game in search.Value.Items)
            {
                if (games.TryGetValue(game.Id, out var prior) && !SameSearchEvidence(prior, game))
                    return (original with { State = "NeedsReview", Explanation = "IGDB returned inconsistent punctuation evidence." }, null);
                games[game.Id] = game;
                if (name != originalName && HasFullTitle(game, name))
                    witnessed.Add(game.Id);
            }
        }
        if (games.Count == 0)
            return (original, null);

        var variants = spellings.Select(ProviderIdentityNames.Normalize).ToHashSet(StringComparer.Ordinal);
        var systems = facts.Platforms.Select(ArtworkIdentityMatcher.Normalize).ToHashSet(StringComparer.Ordinal);
        var expanded = new IdentityFacts(facts.Name, [.. facts.Names, .. spellings], facts.Years, facts.Platforms, facts.Provenance);
        var evidence = games.Values.Select(game => new IdentityCandidate(game.Id, game.Name, game.Aliases ?? [],
            IgdbReleaseYears.ComparableYears(game, facts.Platforms), game.Platforms ?? []));
        var assessed = ProviderIdentityPolicy.Decide(expanded, new IdentitySearchEvidence(evidence, true));
        var ranked = assessed.Candidates.Select(c => new ProviderIdentityCandidate(games[c.CandidateId], c.Score, c.Eligible,
            c.Evidence, c.Conflicts)).ToArray();

        // Every primary or exact-name rival counts, including undated and unknown-system records.
        // Only positive evidence for a different system can remove a full-title rival.
        var plausible = ranked.Where(c => c.Conflicts.Count == 0 || variants.Any(name => HasFullTitle(c.Game, name)) &&
            !IgdbRetailPunctuation.OnDifferentSystem(c.Game, systems)).Take(2).ToArray();
        var decision = original with { Candidates = ranked, State = "NeedsReview" };
        if (plausible is not [var match] || match.Conflicts.Count != 0 || !witnessed.Contains(match.Game.Id) ||
            !IgdbRetailMatchPolicy.HasDatedPlatformRelease(facts, match.Game) ||
            match.Game.Platforms?.Any(p => systems.Contains(ArtworkIdentityMatcher.Normalize(p))) != true)
            return (decision with { Explanation = "IGDB punctuation variants did not establish one dated full-title match on the local system." }, null);

        var verified = match with { Eligible = true, Evidence = [.. match.Evidence, "IGDB confirms the complete retail title with a punctuation variant."] };
        return (decision, new RetailMatch(verified, "An exact IGDB title or alias verifies the punctuation of the hash-matched retail DAT title. Only one matching game has a dated release on the local system."));
    }

    private static bool HasFullTitle(ProviderGame game, string normalized) =>
        ProviderIdentityNames.Normalize(game.Name) == normalized || game.Aliases?.Any(a => ProviderIdentityNames.Normalize(a) == normalized) == true;
}
