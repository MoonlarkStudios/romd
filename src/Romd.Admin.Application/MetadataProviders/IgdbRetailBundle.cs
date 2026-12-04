using ErrorOr;
using Romd.Domain.Catalog;

namespace Romd.Admin.Application.MetadataProviders;

internal sealed record IgdbRetailBundle(string First, string Second)
{
    internal static IgdbRetailBundle? TryParse(string title)
    {
        // The explicit count distinguishes retail pack labels from punctuation inside a single game's title.
        var prefix = title.IndexOf(" - ", StringComparison.Ordinal);
        if (prefix < 0)
            return null;
        var label = title[..prefix];
        var separator = label.Equals("2 Games in 1!", StringComparison.OrdinalIgnoreCase) ? " + " :
            label.Equals("2 Game Pack!", StringComparison.OrdinalIgnoreCase) ? " & " : null;
        if (separator is null)
            return null;
        var parts = title[(prefix + 3)..].Split(separator, StringSplitOptions.TrimEntries);
        if (parts is not [var first, var second] || first.Length == 0 || second.Length == 0 ||
            ProviderIdentityNames.Normalize(first) == ProviderIdentityNames.Normalize(second))
            return null;
        return new(first.Replace(" - ", ": ", StringComparison.Ordinal), second.Replace(" - ", ": ", StringComparison.Ordinal));
    }

    internal async Task<ErrorOr<ProviderIdentityCandidate?>> VerifyAsync(IProviderIdentityAdapter adapter, IdentityFacts facts, CancellationToken ct)
    {
        var name = $"{First} / {Second}";
        if (name.Length > 200 || name.Any(char.IsControl))
            return (ProviderIdentityCandidate?)null;
        var search = await adapter.SearchExactTitleAsync(name, ct);
        if (search.IsError)
            return search.Errors;
        if (!Exhausted(search.Value) || search.Value.Items is not [var game] || game.GameType != "Bundle" ||
            ProviderIdentityNames.Normalize(game.Name) != ProviderIdentityNames.Normalize(name) ||
            game.Year is not { } year || !IgdbReleaseYears.ComparableYears(game, facts.Platforms).Contains(year) ||
            !IgdbRetailMatchPolicy.HasDatedPlatformRelease(facts, game) || !OnLocalSystem(game, facts))
            return (ProviderIdentityCandidate?)null;

        var members = await adapter.SearchBundleMembersAsync(game.Id, ct);
        if (members.IsError)
            return members.Errors;
        if (!Exhausted(members.Value) || members.Value.Items is not [var left, var right] || left.Id == right.Id ||
            members.Value.Items.Any(m => m.Id == game.Id || m.GameType != "Main Game" || !OnLocalSystem(m, facts) ||
                !IgdbReleaseYears.ComparableYears(m, facts.Platforms).Any(y => y <= year)) ||
            !members.Value.Items.Select(m => ProviderIdentityNames.Normalize(m.Name)).ToHashSet(StringComparer.Ordinal)
                .SetEquals([ProviderIdentityNames.Normalize(First), ProviderIdentityNames.Normalize(Second)]))
            return (ProviderIdentityCandidate?)null;
        // The pack delimiter has now been accounted for. Keep edition markers inside either component.
        var verifiedFacts = new IdentityFacts(name, facts.Names, facts.Years, facts.Platforms, facts.Provenance);
        var identity = new IdentityCandidate(game.Id, game.Name, game.Aliases ?? [],
            IgdbReleaseYears.ComparableYears(game, facts.Platforms), game.Platforms ?? []);
        if (ProviderIdentityPolicy.Decide(verifiedFacts, new IdentitySearchEvidence([identity], true)) is not IdentityDecision.AutoAccepted match)
            return (ProviderIdentityCandidate?)null;
        var assessment = match.Candidates.Single();
        return new ProviderIdentityCandidate(game, assessment.Score, assessment.Eligible,
            [.. assessment.Evidence, "Exact two-game bundle membership verified."], assessment.Conflicts);
    }

    private static bool OnLocalSystem(ProviderGame game, IdentityFacts facts) =>
        game.Platforms?.Intersect(facts.Platforms, StringComparer.OrdinalIgnoreCase).Any() == true;

    private static bool Exhausted(ProviderGameSearchResult search) =>
        search.Completeness == ProviderGameSearchCompleteness.Complete && search.Items.Count < search.Limit;
}
