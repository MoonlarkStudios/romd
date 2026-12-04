using ErrorOr;
using Romd.Domain.Catalog;

namespace Romd.Admin.Application.MetadataProviders;

public sealed partial class ProviderIdentityService
{
    private async Task<ErrorOr<bool>> VerifyElidedArtworkYearAsync(ProviderIdentitySnapshot snapshot,
        ProviderIdentityLink source, ProviderGame trustedGame, IReadOnlyList<string> variants, CancellationToken ct)
    {
        var adapter = adapters.SingleOrDefault(a => a.Id == "igdb");
        if (adapter is null || await adapter.GetAvailabilityAsync(ct) is not { Enabled: true, Configured: true })
            return false;

        var names = variants.Select(ProviderIdentityNames.Normalize).ToHashSet(StringComparer.Ordinal);
        var systems = snapshot.Facts.Platforms.Concat(snapshot.ArtworkPlatformAliases.Select(alias => alias.Name))
            .Select(ArtworkIdentityMatcher.Normalize).ToHashSet(StringComparer.Ordinal);
        var games = new Dictionary<string, ProviderGame>(StringComparer.Ordinal);
        foreach (var variant in variants)
        {
            var result = await adapter.SearchExactTitleAsync(variant, ct);
            if (result.IsError)
                return result.Errors;
            if (!Exhausted(result.Value))
                return false;

            foreach (var game in result.Value.Items)
            {
                if (!games.TryAdd(game.Id, game) && !SameSearchEvidence(games[game.Id], game))
                    return false;
            }
        }
        if (!games.TryGetValue(trustedGame.Id, out var current) || !SameEvidence(current, trustedGame))
            return false;

        // SteamGridDB supplies no system. Even a rival rejected by the IGDB platform check can own this artwork.
        var rivals = games.Values.Concat(source.Decision?.Candidates.Select(candidate => candidate.Game) ?? [])
            .Where(game => game.Id != trustedGame.Id && names.Any(name => HasFullTitle(game, name)));
        return rivals.All(game => game.Year > trustedGame.Year && IgdbRetailPunctuation.OnDifferentSystem(game, systems) &&
            game.Releases is { Count: > 0 } releases && releases.Any(r => r.Year == game.Year) &&
            releases.All(r => r.Platform is not null && r.Year > trustedGame.Year));
    }
}
