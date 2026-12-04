using ErrorOr;
using Romd.Domain.Catalog;

namespace Romd.Admin.Application.MetadataProviders;

public sealed partial class ProviderIdentityService
{
    private sealed record ConsoleReleaseProof(ProviderIdentityCandidate Candidate, DateOnly Day, string Platform);

    private async Task<ErrorOr<ConsoleReleaseProof?>> VerifyConsoleReleaseDayAsync(ProviderIdentitySnapshot snapshot,
        ProviderIdentityCandidate[] ranked, ProviderGame trustedGame, ProviderIdentityLink source, IProviderIdentityAdapter artwork,
        CancellationToken ct)
    {
        var title = ProviderIdentityNames.Normalize(trustedGame.Name);
        var platforms = snapshot.Facts.Platforms.Concat(snapshot.ArtworkPlatformAliases.Select(a => a.Name)).ToArray();
        var candidate = ArtworkReleaseMatchPolicy.SelectCorroboratedTitle(snapshot.Facts, ranked, snapshot.DatFamily,
            trustedGame, IgdbReleaseYears.OnPlatform(trustedGame, platforms), verifiedRetailSpelling: false);
        if (candidate?.Game.Year is not { } year || ProviderIdentityNames.Normalize(snapshot.Facts.Name) != title)
            return (ConsoleReleaseProof?)null;

        var local = platforms.Select(ArtworkIdentityMatcher.Normalize).ToHashSet(StringComparer.Ordinal);
        bool DistinctEdition(ProviderGame game)
        {
            if (game.Id == trustedGame.Id || ProviderIdentityNames.Normalize(game.Name) != title &&
                game.Aliases?.Any(alias => ProviderIdentityNames.Normalize(alias) == title) != true)
                return true;
            if (game.Year > year && game.Releases?.All(r => r.Year > year) == true)
                return true;
            // An undated alias on a different system cannot explain this locally dated primary title.
            return game.Year is null && ProviderIdentityNames.Normalize(game.Name) != title &&
                game.Platforms is { Count: > 0 } systems && systems.All(Elsewhere) &&
                game.Releases?.All(r => r.Year is null && Elsewhere(r.Platform)) == true;
        }
        bool Elsewhere(string? platform) => !string.IsNullOrWhiteSpace(platform) && !local.Contains(ArtworkIdentityMatcher.Normalize(platform));

        if (source.Decision?.Candidates.Any(c => !DistinctEdition(c.Game)) == true)
            return (ConsoleReleaseProof?)null;
        var igdb = adapters.SingleOrDefault(a => a.Id == "igdb");
        if (igdb is null || await igdb.GetAvailabilityAsync(ct) is not { Enabled: true, Configured: true })
            return (ConsoleReleaseProof?)null;
        var exact = await igdb.SearchExactTitleAsync(trustedGame.Name, ct);
        if (exact.IsError)
            return exact.Errors;
        var currentGame = exact.Value.Items.SingleOrDefault(g => g.Id == trustedGame.Id);
        if (!Exhausted(exact.Value) || currentGame is null || ProviderIdentityNames.Normalize(currentGame.Name) != title ||
            !exact.Value.Items.All(DistinctEdition))
            return (ConsoleReleaseProof?)null;

        var gallery = await artwork.ResolveAsync(candidate.Game.Id, ct);
        if (gallery.IsError)
            return gallery.Errors;
        if (gallery.Value.Id != candidate.Game.Id || gallery.Value.ReleaseDay is not { } day || day.Year != year ||
            ProviderIdentityNames.Normalize(gallery.Value.Name) != title)
            return (ConsoleReleaseProof?)null;
        var resolved = await igdb.ResolveAsync(trustedGame.Id, ct);
        if (resolved.IsError)
            return resolved.Errors;
        if (resolved.Value.Id != trustedGame.Id || !SameEvidence(resolved.Value, currentGame) || resolved.Value.Releases is not { } releases ||
            releases.Any(r => r.ReleaseDay == day && string.Equals(r.Platform, "Arcade", StringComparison.OrdinalIgnoreCase)))
            return (ConsoleReleaseProof?)null;
        var console = releases.FirstOrDefault(r => r.Year == year && r.ReleaseDay == day &&
            r.Platform is not null && local.Contains(ArtworkIdentityMatcher.Normalize(r.Platform)));
        return console?.Platform is { } platform ? new ConsoleReleaseProof(candidate, day, platform) : null;
    }
}
