using Romd.Domain.Catalog;

namespace Romd.Admin.Application.MetadataProviders;

internal static class IgdbReleaseYears
{
    // Release snapshots expose calendar years. A year also attributed to an arcade release
    // cannot distinguish a console port, even when IGDB repeats it under the console.
    internal static HashSet<int> ArcadeYearsOnAnotherSystem(ProviderGame? game, IReadOnlyList<string> localPlatforms)
    {
        static bool IsArcade(string? platform) => string.Equals(platform, "Arcade", StringComparison.OrdinalIgnoreCase);
        if (game is null || localPlatforms.Any(IsArcade))
            return [];

        var arcade = (game.Releases ?? []).Where(r => IsArcade(r.Platform)).ToArray();
        var years = arcade.Where(r => r.Year.HasValue).Select(r => r.Year!.Value).ToHashSet();
        if (game.Year is { } first && (arcade.Any(r => r.Year is null) ||
            arcade.Length == 0 && game.Platforms?.Any(IsArcade) == true))
            years.Add(first);
        return years;
    }

    internal static int[] OnPlatform(ProviderGame game, IReadOnlyList<string> platforms)
    {
        var names = platforms.Select(ArtworkIdentityMatcher.Normalize).ToHashSet(StringComparer.Ordinal);
        return (game.Releases ?? []).Where(r => r.Year is >= 1900 and <= 2200 && r.Platform is not null &&
            names.Contains(ArtworkIdentityMatcher.Normalize(r.Platform))).Select(r => r.Year!.Value).Distinct().ToArray();
    }

    internal static IReadOnlyList<int> ComparableYears(ProviderGame game, IReadOnlyList<string> platforms)
    {
        // A game-wide first release has no platform provenance.
        return OnPlatform(game, platforms).Except(ArcadeYearsOnAnotherSystem(game, platforms)).ToArray();
    }
}
