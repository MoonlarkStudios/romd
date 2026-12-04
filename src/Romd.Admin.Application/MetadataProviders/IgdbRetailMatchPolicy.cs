using System.Globalization;
using System.Text;
using Romd.Domain.Catalog;

namespace Romd.Admin.Application.MetadataProviders;

internal static class IgdbRetailMatchPolicy
{
    public const string Version = "igdb-retail-title-6";

    internal static ProviderIdentityCandidate? SelectDatedAlias(IdentityFacts facts,
        IReadOnlyList<ProviderIdentityCandidate> ranked)
    {
        var title = ProviderIdentityNames.Normalize(facts.Name);
        var plausible = ranked.Where(candidate => candidate.Conflicts.Count == 0).Take(2).ToArray();
        return plausible is [var candidate] && ProviderIdentityNames.Normalize(candidate.Game.Name) != title &&
            candidate.Game.Aliases?.Any(alias => ProviderIdentityNames.Normalize(alias) == title) == true &&
            HasDatedPlatformRelease(facts, candidate.Game) ? candidate : null;
    }

    internal static ProviderIdentityCandidate? SelectRetailParent(IdentityFacts facts, IReadOnlyList<ProviderIdentityCandidate> ranked)
    {
        var contenders = ranked.Where(candidate => candidate.Conflicts.Count == 0).ToArray();
        var parents = contenders.Where(candidate => candidate.Eligible && candidate.Game.GameType == "Main Game" &&
            ProviderIdentityNames.Normalize(candidate.Game.Name) == ProviderIdentityNames.Normalize(facts.Name) &&
            HasDatedPlatformRelease(facts, candidate.Game)).ToArray();
        return parents is [var parent] && contenders.Length > 1 && contenders.All(candidate =>
            candidate.Game.Id == parent.Game.Id || candidate.Game is { GameType: "Mod" } && candidate.Game.ParentGameId == parent.Game.Id)
            ? parent : null;
    }

    internal static ProviderIdentityCandidate? SelectWitnessedSpelling(IdentityFacts facts, IReadOnlyList<ProviderIdentityCandidate> ranked)
    {
        var local = ProviderIdentityNames.Normalize(facts.Name);
        if (!local.All(char.IsAscii))
            return null;
        var possible = ranked.Where(candidate => candidate.Conflicts.Count == 0 ||
            (candidate.Game.Aliases ?? []).Append(candidate.Game.Name).Any(name => RemoveAccents(ProviderIdentityNames.Normalize(name)) == local))
            .Take(2).ToArray();
        if (possible is not [var match] || !HasWitnessedSpelling(local, match.Game) || !HasDatedPlatformRelease(facts, match.Game))
            return null;

        // Re-evaluate every normal edition, platform and year check with the provider-supported spelling.
        var game = match.Game;
        var witnessed = new IdentityFacts(facts.Name, [.. facts.Names, game.Name], facts.Years, facts.Platforms, facts.Provenance);
        var candidate = new IdentityCandidate(game.Id, game.Name, game.Aliases ?? [],
            IgdbReleaseYears.ComparableYears(game, facts.Platforms), game.Platforms ?? []);
        var result = ProviderIdentityPolicy.Decide(witnessed, new IdentitySearchEvidence([candidate], true));
        if (result is not IdentityDecision.AutoAccepted accepted)
            return null;
        var assessment = accepted.Candidates.Single();
        return new(game, assessment.Score, assessment.Eligible, [.. assessment.Evidence, "Two IGDB aliases verify the DAT spelling."], assessment.Conflicts);
    }

    internal static bool HasWitnessedSpelling(string local, ProviderGame game)
    {
        var canonical = ProviderIdentityNames.Normalize(game.Name);
        if (local == canonical || !local.All(char.IsAscii) || RemoveAccents(canonical) != local)
            return false;

        // Both multi-word prefixes must actually occur on this record. The full edition suffix is literal.
        var aliases = (game.Aliases ?? []).Select(ProviderIdentityNames.Normalize).ToHashSet(StringComparer.Ordinal);
        return aliases.Any(accented =>
        {
            var plain = RemoveAccents(accented);
            return plain != accented && plain.Contains(' ') && aliases.Contains(plain) &&
                local.StartsWith(plain + " ", StringComparison.Ordinal) && canonical == accented + local[plain.Length..];
        });
    }

    private static string RemoveAccents(string value) => string.Concat(value.Normalize(NormalizationForm.FormD)
        .EnumerateRunes().Where(rune => Rune.GetUnicodeCategory(rune) != UnicodeCategory.NonSpacingMark));

    internal static bool HasDatedPlatformRelease(IdentityFacts facts, ProviderGame game)
    {
        var years = IgdbReleaseYears.OnPlatform(game, facts.Platforms);
        // Without an independent year the evidence is the explicit local release listing.
        return facts.Years.Count == 0 ? years.Length > 0 :
            years.Except(IgdbReleaseYears.ArcadeYearsOnAnotherSystem(game, facts.Platforms)).Intersect(facts.Years).Any();
    }

    internal static string? GetReviewReason(IdentityFacts facts, DatFamilySearchEvidence datFamily,
        IReadOnlyList<ProviderIdentityCandidate> ranked, ProviderGame game)
    {
        // A search alias or clone ancestor can find a game without identifying the owned release.
        if (datFamily.MatchedRetailTitles.Count == 0)
            return "The active DAT has no hash-verified retail title for this match.";
        var title = ProviderIdentityNames.Normalize(facts.Name);
        if (ProviderIdentityNames.Normalize(game.Name) != title || !datFamily.CorroboratesRetailTitle(title))
            return "The IGDB title differs from the catalog title or a hash-verified retail DAT title.";
        return ranked.Skip(1).Any(candidate => candidate.Conflicts.Count == 0)
            ? "The IGDB search returned another plausible game."
            : null;
    }
}
