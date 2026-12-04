using Romd.Domain.Catalog;

namespace Romd.Admin.Application.MetadataProviders;

internal static class ArtworkReleaseMatchPolicy
{
    internal const string Version = "steamgriddb-title-year-17";

    internal sealed record SameTitleEditions(ProviderIdentityCandidate Local, IReadOnlyList<int> OtherYears, ProviderGame? Remake = null);

    internal static IReadOnlyList<string> FindAlternateTitles(IdentityFacts facts, ProviderGame trustedGame,
        IReadOnlyList<int> platformYears, IEnumerable<ProviderGame> primaryResults)
    {
        var years = (facts.Years.Count == 0 ? platformYears : platformYears.Intersect(facts.Years)).ToHashSet();
        var knownNames = facts.Names.Append(facts.Name).Append(trustedGame.Name).Select(ProviderIdentityNames.Normalize)
            .ToHashSet(StringComparer.Ordinal);
        // Leave existing dated matches and plausible undated records to normal adjudication.
        if (years.Count == 0 || primaryResults.Any(game =>
            (game.Year is null || years.Contains(game.Year.Value)) && knownNames.Contains(ProviderIdentityNames.Normalize(game.Name))))
            return [];

        return (trustedGame.Aliases ?? [])
            .Where(name => name.Length is > 0 and <= 200 && !name.Any(char.IsControl))
            .Order(StringComparer.Ordinal)
            .DistinctBy(ProviderIdentityNames.Normalize, StringComparer.Ordinal)
            .Where(name =>
            {
                var normalized = ProviderIdentityNames.Normalize(name);
                // Exclude single-token shortcuts, such as FFVI, from automatic artwork evidence.
                return normalized.Contains(' ') && !knownNames.Contains(normalized);
            })
            .ToArray();
    }

    internal static ProviderIdentityCandidate? Select(IdentityFacts facts,
        IReadOnlyList<ProviderIdentityCandidate> candidates, IReadOnlyList<int> trustedPlatformYears, int? trustedFirstReleaseYear,
        IReadOnlyList<string> corroboratingTitles)
    {
        if (SelectYear(facts, trustedPlatformYears, trustedFirstReleaseYear) is not { } year)
            return null;

        var names = facts.Names.Prepend(facts.Name).Select(ProviderIdentityNames.Normalize).ToHashSet(StringComparer.Ordinal);
        var corroboratingNames = corroboratingTitles.Select(ProviderIdentityNames.Normalize).ToHashSet(StringComparer.Ordinal);
        // An undated exact-name record could describe the same release. Other dated editions can be ruled out.
        var contenders = candidates.Where(candidate => candidate is { Eligible: true, Conflicts.Count: 0 } &&
            (candidate.Game.Year is null || candidate.Game.Year == year))
            .Select(candidate => (Candidate: candidate, Name: ProviderIdentityNames.Normalize(candidate.Game.Name)))
            .Where(contender => names.Contains(contender.Name) || corroboratingNames.Contains(contender.Name)).Take(2).ToArray();
        // A trusted provider title can surface an alternative. Automatic trust still requires a local name match.
        return contenders.Length == 1 && contenders[0].Candidate.Game.Year is not null && names.Contains(contenders[0].Name)
            ? contenders[0].Candidate : null;
    }

    internal static ProviderIdentityCandidate? SelectCorroboratedTitle(IdentityFacts facts,
        IReadOnlyList<ProviderIdentityCandidate> candidates, DatFamilySearchEvidence? datFamily,
        ProviderGame? trustedGame, IReadOnlyList<int> trustedSystemYears, bool verifiedRetailSpelling)
    {
        var title = ProviderIdentityNames.Normalize(facts.Name);
        if (trustedGame is null || trustedSystemYears.Count == 0 || datFamily is not { RequiresReview: false } ||
            !datFamily.CorroboratesRetailTitle(title))
            return null;

        var trustedTitle = ProviderIdentityNames.Normalize(trustedGame.Name);
        var trustedAliases = (trustedGame.Aliases ?? []).Select(ProviderIdentityNames.Normalize).ToHashSet(StringComparer.Ordinal);
        if (trustedTitle != title && !trustedAliases.Contains(title) &&
            !(verifiedRetailSpelling && IgdbRetailMatchPolicy.HasWitnessedSpelling(title, trustedGame)))
            return null;

        // Autocomplete cannot establish exhaustive coverage. Require exact independent title evidence and
        // leave every other plausible returned identity for review, even one dated for a different release.
        var contenders = PlausibleTitles(candidates, trustedAliases).Take(2).ToArray();
        return contenders is [var candidate] && candidate is { Eligible: true, Conflicts.Count: 0, Game.Year: { } year } &&
            ProviderIdentityNames.Normalize(candidate.Game.Name) == trustedTitle &&
            year == SelectYear(facts, trustedSystemYears, trustedGame.Year) ? candidate : null;
    }

    internal static IReadOnlyList<string> ElidedRetailTitles(ProviderIdentitySnapshot snapshot, ProviderGame? trustedGame,
        IReadOnlyList<int> platformYears)
    {
        if (trustedGame?.Year is not { } year || !platformYears.Contains(year) ||
            SelectYear(snapshot.Facts, platformYears, year) != year || snapshot.DatFamily is not { RequiresReview: false } family ||
            !family.CorroboratesRetailTitle(ProviderIdentityNames.Normalize(snapshot.Facts.Name)) ||
            string.Equals(trustedGame.Name, snapshot.Facts.Name, StringComparison.OrdinalIgnoreCase))
            return [];

        var variants = IgdbRetailPunctuation.ElisionQueries(snapshot.Facts.Name);
        return variants.Contains(trustedGame.Name, StringComparer.OrdinalIgnoreCase) ? variants : [];
    }

    internal static ProviderIdentityCandidate? SelectElidedArtwork(string localTitle, IReadOnlyList<string> variants,
        ProviderGame trustedGame, IReadOnlyList<ProviderIdentityCandidate> candidates)
    {
        var plausibleNames = variants.Concat(trustedGame.Aliases ?? []).Select(ProviderIdentityNames.Normalize)
            .ToHashSet(StringComparer.Ordinal);
        var contenders = PlausibleTitles(candidates, plausibleNames).Take(2).ToArray();
        return contenders is [var match] && match is { Eligible: true, Conflicts.Count: 0, Game.Year: { } year } &&
            year == trustedGame.Year && string.Equals(match.Game.Name, localTitle, StringComparison.OrdinalIgnoreCase)
            ? match : null;
    }

    internal static SameTitleEditions? FindSameTitleEditions(IdentityFacts facts, IReadOnlyList<ProviderIdentityCandidate> candidates,
        DatFamilySearchEvidence? datFamily, ProviderGame trustedGame, IReadOnlyList<int> trustedSystemYears)
    {
        var title = ProviderIdentityNames.Normalize(facts.Name);
        if (trustedGame.Year is not { } firstYear || !trustedSystemYears.Contains(firstYear) ||
            SelectYear(facts, trustedSystemYears, firstYear) != firstYear ||
            ProviderIdentityNames.Normalize(trustedGame.Name) != title ||
            datFamily is not { RequiresReview: false } || !datFamily.CorroboratesRetailTitle(title))
            return null;

        var aliases = (trustedGame.Aliases ?? []).Select(ProviderIdentityNames.Normalize).ToHashSet(StringComparer.Ordinal);
        var contenders = PlausibleTitles(candidates, aliases).ToArray();
        if (contenders.Length < 2 || contenders.Any(c => c.Game.Year is not (>= 1900 and <= 2200)))
            return null;

        var years = contenders.Select(candidate => candidate.Game.Year!.Value).ToHashSet();
        if (years.Count != contenders.Length || !years.Remove(firstYear) ||
            trustedGame.Releases?.Any(release => release.Year is { } year && years.Contains(year)) == true)
            return null;

        var original = contenders.Single(c => c.Game.Year == firstYear);
        if (!original.Eligible || original.Conflicts.Count != 0 || ProviderIdentityNames.Normalize(original.Game.Name) != title)
            return null;
        if (contenders.All(c => c.Eligible && c.Conflicts.Count == 0 && ProviderIdentityNames.Normalize(c.Game.Name) == title))
            return new(original, years.Order().ToArray());

        // A later gallery under a regional or shortened name could belong to a remake.
        // This only selects the pair for exact IGDB lookups. The alias itself proves no relationship.
        var other = contenders.Where(c => c != original).Select(c => c.Game).ToArray();
        if (other is not [var rival] || rival.Year <= firstYear || DatedSystems(trustedGame) is null)
            return null;
        var alias = ProviderIdentityNames.Normalize(rival.Name);
        return alias != title && alias.Contains(' ') && aliases.Contains(alias) ? new(original, [rival.Year!.Value], rival) : null;
    }

    internal static ProviderGame? FindCorroboratedAlternateTitle(IdentityFacts facts,
        IReadOnlyList<ProviderIdentityCandidate> candidates, DatFamilySearchEvidence? datFamily,
        ProviderGame trustedGame, IReadOnlyList<int> trustedSystemYears)
    {
        var title = ProviderIdentityNames.Normalize(facts.Name);
        if (trustedGame.Year is not { } firstYear || !trustedSystemYears.Contains(firstYear) ||
            SelectYear(facts, trustedSystemYears, firstYear) != firstYear ||
            ProviderIdentityNames.Normalize(trustedGame.Name) != title ||
            datFamily is not { RequiresReview: false } || !datFamily.CorroboratesRetailTitle(title))
            return null;

        var aliases = (trustedGame.Aliases ?? []).Select(ProviderIdentityNames.Normalize).ToHashSet(StringComparer.Ordinal);
        var contenders = PlausibleTitles(candidates, aliases).Take(2).ToArray();
        if (contenders is not [var candidate] || candidate.Game.Year != firstYear)
            return null;

        var name = ProviderIdentityNames.Normalize(candidate.Game.Name);
        return name != title && name.Contains(' ') && aliases.Contains(name) ? candidate.Game : null;
    }

    internal static ProviderGame[] FindEditionConflicts(ProviderGame artwork, ProviderIdentityLink? igdb)
    {
        if (artwork.Year is not { } year || igdb?.Decision is not { } source)
            return [];

        var title = ProviderIdentityNames.Normalize(artwork.Name);
        return source.Candidates.Select(candidate => candidate.Game).Where(game => game.Id != igdb.GameId &&
            (ProviderIdentityNames.Normalize(game.Name) == title ||
                game.Aliases?.Any(alias => ProviderIdentityNames.Normalize(alias) == title) == true) &&
            (game.Year is null || game.Year == year || game.Releases?.Any(release => release.Year == year) == true)).Take(2).ToArray();
    }

    internal static bool HasOnlyLaterReleasesElsewhere(ProviderGame rival, int artworkYear, ProviderIdentitySnapshot snapshot)
    {
        if (rival.Year <= artworkYear || DatedSystems(rival) is not { } datedSystems ||
            rival.Releases!.Any(r => r.Year <= artworkYear))
            return false;
        var localSystems = snapshot.Facts.Platforms.Concat(snapshot.ArtworkPlatformAliases.Select(a => a.Name))
            .Select(ArtworkIdentityMatcher.Normalize).ToHashSet(StringComparer.Ordinal);
        return localSystems.Count > 0 && !datedSystems.Overlaps(localSystems);
    }

    private static HashSet<string>? DatedSystems(ProviderGame game)
    {
        if (game.Platforms is not { Count: > 0 } platforms || game.Releases is not { Count: > 0 } releases ||
            releases.Any(r => string.IsNullOrWhiteSpace(r.Platform) || r.Year is not (>= 1900 and <= 2200)))
            return null;
        var dated = releases.Select(r => ArtworkIdentityMatcher.Normalize(r.Platform!)).ToHashSet(StringComparer.Ordinal);
        // An unaccounted platform could still have a release in the artwork year.
        return dated.SetEquals(platforms.Select(ArtworkIdentityMatcher.Normalize)) ? dated : null;
    }

    internal static ProviderGame? FindUniqueIgdbTitle(ProviderGameSearchResult search, string title)
    {
        if (search.Completeness != ProviderGameSearchCompleteness.Complete || search.Items.Count >= search.Limit)
            return null;

        var name = ProviderIdentityNames.Normalize(title);
        var matches = search.Items.Where(game => ProviderIdentityNames.Normalize(game.Name) == name ||
            game.Aliases?.Any(alias => ProviderIdentityNames.Normalize(alias) == name) == true).Take(2).ToArray();
        return matches is [var match] ? match : null;
    }

    internal static bool HasDistinctIgdbEditions(ProviderGameSearchResult search, ProviderGame trustedGame,
        SameTitleEditions editions, IEnumerable<string> localPlatforms)
    {
        if (search.Completeness != ProviderGameSearchCompleteness.Complete || search.Items.Count >= search.Limit)
            return false;

        var name = ProviderIdentityNames.Normalize(trustedGame.Name);
        var sameTitle = search.Items.Where(game => ProviderIdentityNames.Normalize(game.Name) == name ||
            game.Aliases?.Any(alias => ProviderIdentityNames.Normalize(alias) == name) == true).ToArray();
        // SteamGridDB provides no platform for these results. Another IGDB identity
        // with the same title and year would make that SteamGridDB entry ambiguous.
        if (trustedGame.Year is not { } firstYear || sameTitle.Any(game => game.Year is null) ||
            EditionsInYear(sameTitle, firstYear) is not [var original] || original.Id != trustedGame.Id)
            return false;

        var platforms = localPlatforms.Select(ArtworkIdentityMatcher.Normalize).ToHashSet(StringComparer.Ordinal);
        return editions.OtherYears.All(year => EditionsInYear(sameTitle, year) is [var rival] && rival.Id != trustedGame.Id &&
            rival.Year == year && ProviderIdentityNames.Normalize(rival.Name) == name &&
            rival.Platforms is { Count: > 0 } && rival.Platforms.All(platform => !platforms.Contains(ArtworkIdentityMatcher.Normalize(platform))) &&
            rival.Releases is { Count: > 0 } && rival.Releases.Any(release => release.Year == year) &&
            rival.Releases.All(release => release.Platform is { } platform && !platforms.Contains(ArtworkIdentityMatcher.Normalize(platform))));
    }

    private static ProviderGame[] EditionsInYear(IEnumerable<ProviderGame> games, int year) =>
        games.Where(game => game.Year == year || game.Releases?.Any(release => release.Year == year) == true).Take(2).ToArray();

    private static IEnumerable<ProviderIdentityCandidate> PlausibleTitles(
        IReadOnlyList<ProviderIdentityCandidate> candidates, IReadOnlySet<string> trustedAliases) =>
        candidates.Where(candidate => candidate.Conflicts.Count == 0 ||
            trustedAliases.Contains(ProviderIdentityNames.Normalize(candidate.Game.Name)));

    private static int? SelectYear(IdentityFacts facts, IReadOnlyList<int> trustedPlatformYears, int? trustedFirstReleaseYear)
    {
        var years = facts.Years.Count == 0 ? trustedPlatformYears :
            trustedPlatformYears.Count == 0 ? facts.Years : facts.Years.Intersect(trustedPlatformYears).ToArray();
        // A platform can have several dated releases. Use the original year when that same platform corroborates it.
        return years.Count == 1 ? years[0] :
            facts.Years.Count == 0 && trustedFirstReleaseYear is { } first && years.Contains(first) ? first : null;
    }
}
