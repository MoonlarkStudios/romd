using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Artwork.Providers;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Catalog;
namespace Romd.Admin.Application.MetadataProviders;

/// <summary>One identity decision path for metadata and artwork. Providers only supply evidence.</summary>
public sealed partial class ProviderIdentityService(IProviderIdentityStore store, IEnumerable<IProviderIdentityAdapter> adapters,
    IEnumerable<IArtworkIdentityBridge> bridges, TimeProvider clock, IUnitOfWork unitOfWork,
    ILogger<ProviderIdentityService> logger) : IProviderIdentityService
{
    private const string TrustedPlatformYearEvidence = "Release year matches the trusted IGDB game on the local platform.";

    public async Task<string?> ResolveTrustedAsync(int titleId, string providerId, CancellationToken ct)
    {
        await DiscoverAsync(titleId, null, ct);
        return await GetTrustedAsync(titleId, providerId, ct);
    }
    public Task<string?> GetTrustedAsync(int titleId, string providerId, CancellationToken ct) =>
        store.ReadTrustedAsync(titleId, providerId, ct);
    public Task<ProviderIdentityDiscoveryResult> DiscoverAsync(int titleId, JobContext? owner, CancellationToken ct) =>
        DiscoverAsync(titleId, owner, refreshMetadata: true, ct);
    public Task<ProviderIdentityDiscoveryResult> DiscoverArtworkAsync(int titleId, JobContext? owner, CancellationToken ct) =>
        DiscoverAsync(titleId, owner, refreshMetadata: false, ct);

    private async Task<ProviderIdentityDiscoveryResult> DiscoverAsync(int titleId, JobContext? owner, bool refreshMetadata,
        CancellationToken ct)
    {
        var retryAfterByProvider = new Dictionary<string, DateTimeOffset>(StringComparer.Ordinal);
        var throttlesByProvider = new Dictionary<string, ProviderThrottle>(StringComparer.Ordinal);
        // Metadata-capable identities are resolved before optional cross-provider bridges.
        foreach (var adapter in adapters.OrderByDescending(x => x.Capabilities.Contains("metadata")).ThenBy(x => x.Id, StringComparer.Ordinal))
        {
            var snapshot = await store.ReadAsync(titleId, ct);
            if (snapshot is null)
                break;
            var link = snapshot.Links.SingleOrDefault(x => x.ProviderId == adapter.Id);
            if (link is { Confirmed: true } or { Suppressed: true } || link is { Trusted: true } &&
                !RequiresPolicyRecheck(snapshot, link))
                continue;
            var available = await adapter.GetAvailabilityAsync(ct);
            if (!available.Enabled || !available.Configured)
                continue;
            bool datRequiresReview = snapshot.DatFamily?.RequiresReview == true;
            bool steamGridDb = adapter.Id == "steamgriddb";
            bool igdbMetadata = adapter.Id == "igdb";
            bool hasIgdbRetailTitleEvidence = igdbMetadata && snapshot.DatFamily is { RequiresReview: false } retailFamily &&
                retailFamily.CorroboratesRetailTitle(ProviderIdentityNames.Normalize(snapshot.Facts.Name));
            bool requiresIgdbRetailEvidence = igdbMetadata && link?.Decision?.RequiresIgdbRetailEvidence == true;
            var parent = steamGridDb && !datRequiresReview ? snapshot.DatParent : null;
            var igdb = steamGridDb && !datRequiresReview
                ? snapshot.Links.SingleOrDefault(x => x is { ProviderId: "igdb", Trusted: true, Suppressed: false, GameId: not null })
                : null;
            var igdbDependency = igdb?.GameId is { } igdbGameId
                ? new ProviderIdentityDependency(igdb.ProviderId, igdbGameId, igdb.Revision)
                : null;
            var cachedIgdbDependency = link?.Decision?.Dependencies?.FirstOrDefault(x => x.ProviderId == "igdb");
            var delay = link?.Decision?.State == "Unavailable" ? TimeSpan.FromMinutes(1) : TimeSpan.FromHours(6);
            var provisionalPolicyVersion = steamGridDb ? ProvisionalProviderMatchPolicy.Version :
                igdbMetadata ? ProvisionalProviderMatchPolicy.MetadataVersion : null;
            var needsPolicyEvaluation = link?.Decision is { State: "NeedsReview" or "NoMatch" } priorDecision &&
                (provisionalPolicyVersion is not null && priorDecision.ProvisionalPolicyVersion != provisionalPolicyVersion ||
                    refreshMetadata && igdbMetadata && priorDecision.IgdbRetailPolicyVersion != IgdbRetailMatchPolicy.Version ||
                    steamGridDb && priorDecision.ArtworkReleasePolicyVersion != ArtworkReleaseMatchPolicy.Version);
            if (!needsPolicyEvaluation && link is not { Trusted: true } && link?.Decision?.State != "AutoAccepted" && link?.InputFingerprint == snapshot.Fingerprint
                && link.LastAttempt > clock.GetUtcNow() - delay &&
                (!steamGridDb || igdbDependency == cachedIgdbDependency && link.Decision?.EvaluatedDatParent == parent?.Match &&
                    (link.Decision?.EvaluatedArtworkPlatformAliases ?? []).SequenceEqual(snapshot.ArtworkPlatformAliases)))
                continue;
            ArtworkBridgeMatch? bridged = null;
            List<Error>? sourceBridgeThrottles = null;
            ProviderIdentityDependency? dependency = igdbDependency;
            foreach (var bridge in bridges.Where(x => !datRequiresReview && x.TargetProviderId == adapter.Id))
            {
                var source = snapshot.Links.SingleOrDefault(x => x.ProviderId == bridge.SourceProviderId && x.Trusted && !x.Suppressed);
                if (source?.GameId is null)
                    continue;
                var resolved = await bridge.ResolveAsync(source.GameId, ct);
                if (resolved.IsError)
                {
                    // A source-provider wait limits just this bridge. The target can still identify the game independently.
                    var sourceWaits = resolved.Errors.Where(error =>
                        ArtworkProviderErrors.GetThrottle(error)?.ProviderId == bridge.SourceProviderId).ToArray();
                    if (sourceWaits.Length > 0)
                    {
                        (sourceBridgeThrottles ??= []).AddRange(sourceWaits);
                        // Metadata still needs the source even if the target identifies the game independently.
                        if (refreshMetadata)
                            RememberThrottle(bridge.SourceProviderId, sourceWaits);
                    }
                    var targetErrors = sourceWaits.Length == 0 ? resolved.Errors : resolved.Errors.Except(sourceWaits).ToList();
                    if (RememberThrottle(adapter.Id, targetErrors))
                        break;
                    continue;
                }
                bridged = resolved.Value;
                if (bridged is not null)
                { dependency = new(source.ProviderId, source.GameId, source.Revision); break; }
            }
            if (retryAfterByProvider.ContainsKey(adapter.Id))
                continue;
            var facts = snapshot.Facts;
            DatParentMatch? inherited = null;
            if (bridged is null && parent is not null)
            {
                var resolved = await adapter.ResolveAsync(parent.Match.GameId, ct);
                if (resolved.IsError && RememberThrottle(adapter.Id, resolved.Errors))
                    continue;
                if (!resolved.IsError && resolved.Value.Id == parent.Match.GameId)
                {
                    inherited = parent.Match;
                    dependency = null;
                    facts = new(facts.Name, [.. facts.Names, parent.TitleName], facts.Years, facts.Platforms, facts.Provenance);
                    bridged = new(resolved.Value,
                        $"The hash-verified DAT clone inherits the trusted SteamGridDB match for {parent.TitleName} via {parent.ReleaseName}.");
                }
            }
            bool artworkSearch = steamGridDb && bridged is null;
            var trustedGame = artworkSearch && igdb?.TrustedGame is { } sourceGame && sourceGame.Id == igdb.GameId
                ? sourceGame
                : null;
            var arcadeYears = IgdbReleaseYears.ArcadeYearsOnAnotherSystem(trustedGame, snapshot.Facts.Platforms);
            var trustedPlatformYears = trustedGame is not null
                ? IgdbReleaseYears.OnPlatform(trustedGame, snapshot.Facts.Platforms).Except(arcadeYears).ToArray()
                : [];
            var aliasReleases = trustedGame?.Releases?.Where(release => release.Year is >= 1900 and <= 2200 &&
                !arcadeYears.Contains(release.Year.Value) && !trustedPlatformYears.Contains(release.Year.Value) && snapshot.ArtworkPlatformAliases.Any(alias =>
                    string.Equals(alias.Name, release.Platform, StringComparison.OrdinalIgnoreCase))).ToArray() ?? [];
            var artworkYears = trustedPlatformYears.Concat(aliasReleases.Select(release => release.Year!.Value)).Distinct().ToArray();
            var elidedTitles = ArtworkReleaseMatchPolicy.ElidedRetailTitles(snapshot, trustedGame, artworkYears);
            var found = bridged is not null ? ErrorOr.ErrorOrFactory.From(new SearchEvidence([bridged.Game], true, true, [])) :
                await SearchCandidatesAsync(adapter, snapshot, trustedGame, artworkYears, steamGridDb || hasIgdbRetailTitleEvidence, elidedTitles, ct);
            if (found.IsError && RememberThrottle(adapter.Id, found.Errors))
                continue;
            ProviderIdentityDecision decision;
            ProviderGame? accepted = null;
            if (found.IsError)
                decision = new("Unavailable", "Provider search temporarily unavailable.", snapshot.Facts.Provenance, snapshot.Fingerprint,
                    [], dependency is null ? null : [dependency]);
            else
            {
                string[] corroboratingTitles = artworkYears.Length > 0 && trustedGame is not null
                    ? [trustedGame.Name, .. found.Value.ArtworkAliases] : [];
                var candidates = found.Value.Games.Select(game => new IdentityCandidate(game.Id, game.Name, game.Aliases ?? [],
                    igdbMetadata ? IgdbReleaseYears.ComparableYears(game, snapshot.Facts.Platforms) :
                        RelevantYears(game, snapshot.Facts.Platforms), game.Platforms ?? [])).ToArray();
                // Bridge and title evidence are tied to the source game and its association revision.
                var evidence = new IdentitySearchEvidence(candidates, found.Value.Complete,
                    bridged is null ? null : new TrustedIdentityBridgeEvidence(bridged.Game.Id, bridged.Evidence), corroboratingTitles);
                var evaluation = ProviderIdentityPolicy.Decide(facts, evidence, adapter.IdentityScope);
                if (!datRequiresReview && !artworkSearch && evaluation is IdentityDecision.AutoAccepted match)
                    accepted = found.Value.Games.Single(x => x.Id == match.CandidateId);
                var ranked = evaluation.Candidates.Select(x => new ProviderIdentityCandidate(
                    found.Value.Games.Single(g => g.Id == x.CandidateId), x.Score, x.Eligible, x.Evidence, x.Conflicts)).ToArray();
                if (artworkYears.Length > 0)
                    ranked = RankArtworkReviewByPlatformYear(ranked, artworkYears);
                decision = new(evaluation.State, evaluation.Explanation, snapshot.Facts.Provenance, snapshot.Fingerprint,
                    ranked, dependency is null ? [] : [dependency]);
                bool knownEditionConflict = false;
                if (datRequiresReview)
                    decision = decision with
                    {
                        State = "NeedsReview",
                        Explanation = "The stored ROM matches do not identify a single resolved clone family in an active DAT. Confirm a provider game identity."
                    };
                else if (elidedTitles.Count > 0 && trustedGame is not null && igdb is not null)
                {
                    var artwork = found.Value.Consistent && found.Value.ArtworkAliases.Count == 0
                        ? ArtworkReleaseMatchPolicy.SelectElidedArtwork(facts.Name, elidedTitles, trustedGame, ranked) : null;
                    if (artwork is not null)
                    {
                        var verified = await VerifyElidedArtworkYearAsync(snapshot, igdb, trustedGame, elidedTitles, ct);
                        if (verified.IsError && RememberThrottle(adapter.Id, verified.Errors, sourceBridgeThrottles))
                            continue;
                        if (!verified.IsError && verified.Value)
                        {
                            accepted = artwork.Game;
                            decision = decision with { Candidates = [artwork, .. ranked.Where(c => c.Game.Id != artwork.Game.Id)] };
                        }
                    }
                    decision = decision with
                    {
                        State = accepted is null ? "NeedsReview" : "AutoAccepted",
                        Explanation = accepted is null ? "The title spellings and release evidence do not identify a single artwork game." :
                            $"The SteamGridDB title matches the hash-verified DAT title. Exact IGDB spelling lookups verify the original {accepted.Year} release on the local system.",
                        ArtworkPlatformAliases = accepted is not null && aliasReleases.Length > 0 ? snapshot.ArtworkPlatformAliases : null
                    };
                }
                else if (artworkSearch)
                {
                    var release = found.Value is { Complete: true, Consistent: true, ArtworkAliases.Count: 0 }
                        ? ArtworkReleaseMatchPolicy.Select(snapshot.Facts, ranked, artworkYears, trustedGame?.Year, corroboratingTitles)
                        : null;
                    var corroboratedRelease = release is null && found.Value is { Consistent: true, ArtworkAliases.Count: 0 }
                        ? ArtworkReleaseMatchPolicy.SelectCorroboratedTitle(snapshot.Facts, ranked, snapshot.DatFamily, trustedGame, artworkYears,
                            igdb?.Decision?.VerifiedRetailSpelling == true)
                        : null;
                    release ??= corroboratedRelease;
                    var editions = release is null && found.Value is { Consistent: true, ArtworkAliases.Count: 0 } && trustedGame is not null
                        ? ArtworkReleaseMatchPolicy.FindSameTitleEditions(snapshot.Facts, ranked, snapshot.DatFamily, trustedGame, artworkYears)
                        : null;
                    bool distinctEditions = false;
                    if (editions is not null && trustedGame is not null)
                    {
                        var verified = await VerifySameTitleEditionsAsync(snapshot, trustedGame, editions, ct);
                        if (verified.IsError && RememberThrottle(adapter.Id, verified.Errors, sourceBridgeThrottles))
                            continue;
                        distinctEditions = !verified.IsError && verified.Value;
                        if (distinctEditions)
                            release = editions.Local;
                    }
                    ProviderIdentityCandidate? alternateRelease = null;
                    if (release is null && found.Value.Consistent && trustedGame is not null)
                    {
                        var verified = await VerifyAlternateArtworkTitleAsync(snapshot, candidates, ranked, trustedGame, artworkYears, ct);
                        if (verified.IsError && RememberThrottle(adapter.Id, verified.Errors, sourceBridgeThrottles))
                            continue;
                        alternateRelease = verified.IsError ? null : verified.Value;
                    }
                    release ??= alternateRelease;
                    var rivals = release is null ? [] : ArtworkReleaseMatchPolicy.FindEditionConflicts(release.Game, igdb);
                    knownEditionConflict = rivals.Length > 0;
                    string? excludedEdition = null;
                    if (rivals is [var rival] && release?.Game.Year is { } artworkYear && trustedGame is not null &&
                        artworkYears.Contains(artworkYear) && ArtworkReleaseMatchPolicy.HasOnlyLaterReleasesElsewhere(rival, artworkYear, snapshot))
                    {
                        var verified = await VerifyLaterEditionAsync(rival, trustedGame.Id, ct);
                        if (verified.IsError && RememberThrottle(adapter.Id, verified.Errors, sourceBridgeThrottles))
                            continue;
                        excludedEdition = verified.IsError ? null : verified.Value;
                        knownEditionConflict = excludedEdition is null;
                    }
                    ConsoleReleaseProof? exactRelease = null;
                    if ((knownEditionConflict || release is null && arcadeYears.Count > 0) && trustedGame is not null && igdb is not null &&
                        found.Value is { Consistent: true, ArtworkAliases.Count: 0 })
                    {
                        var verified = await VerifyConsoleReleaseDayAsync(snapshot, ranked, trustedGame, igdb, adapter, ct);
                        if (verified.IsError)
                        {
                            // This proof reads both providers. Keep an earlier bridge rejection only for an IGDB wait.
                            var sourceWaits = verified.Errors.Any(error =>
                                ArtworkProviderErrors.GetThrottle(error)?.ProviderId == igdb.ProviderId) ? sourceBridgeThrottles : null;
                            if (RememberThrottle(adapter.Id, verified.Errors, sourceWaits))
                                continue;
                        }
                        else if (verified.Value is { } proof)
                        {
                            exactRelease = proof;
                            release = proof.Candidate;
                            knownEditionConflict = false;
                        }
                    }
                    if (knownEditionConflict)
                        decision = decision with
                        {
                            State = "NeedsReview",
                            Explanation = "Another IGDB game shares this artwork title and could match its release year. SteamGridDB supplies no platform to distinguish the editions."
                        };
                    else if (release is not null)
                    {
                        accepted = release.Game;
                        var alias = aliasReleases.FirstOrDefault(entry => entry.Year == release.Game.Year)?.Platform;
                        var igdbYearSource = alias is not null ? $"the trusted IGDB release on {alias}, a ROMD system alias" :
                            "the trusted IGDB release on the local platform";
                        var yearSource = alias is null && snapshot.Facts.Years.Count > 0 ? "local catalog evidence" : igdbYearSource;
                        var explanation = $"SteamGridDB returned a single matching title for {accepted.Year}, supported by {yearSource}.";
                        if (distinctEditions)
                            explanation = $"SteamGridDB matches the original {accepted.Year} release from {igdbYearSource}. IGDB identifies the other same-title results as separate games on different systems.";
                        if (distinctEditions && editions?.Remake is { } remake)
                            explanation = $"The full retail title and {accepted.Year} release match {igdbYearSource}. Exact IGDB lookups identify the other gallery as a {remake.Year} remake of this game on another system.";
                        if (alternateRelease is not null)
                            explanation = $"A separate IGDB lookup verified the SteamGridDB title as a unique alias of the trusted game. Its release year ({accepted.Year}) matches {igdbYearSource}.";
                        if (corroboratedRelease is not null)
                        {
                            var titleEvidence = ProviderIdentityNames.Normalize(accepted.Name) == ProviderIdentityNames.Normalize(snapshot.Facts.Name)
                                ? "The hash-verified retail DAT title agrees with the SteamGridDB and IGDB titles."
                                : igdb?.Decision?.VerifiedRetailSpelling == true
                                    ? "SteamGridDB matches the trusted IGDB title whose alternate spellings verify the hash-matched retail DAT title."
                                    : "SteamGridDB matches the trusted IGDB title, whose explicit alias agrees with the hash-verified retail DAT title.";
                            explanation = $"{titleEvidence} SteamGridDB's release year ({accepted.Year}) matches {igdbYearSource}.";
                        }
                        if (exactRelease is not null)
                            explanation = $"The hash-verified retail title identifies one SteamGridDB gallery. Its release date ({exactRelease.Day:yyyy-MM-dd}) matches the trusted IGDB release on {exactRelease.Platform}. An exact IGDB title search ruled out competing editions.";
                        if (excludedEdition is not null)
                            explanation += $" {excludedEdition}";
                        decision = decision with
                        {
                            State = "AutoAccepted",
                            Explanation = explanation,
                            Candidates = [release, .. ranked.Where(candidate => candidate.Game.Id != release.Game.Id)],
                            Dependencies = artworkYears.Length == 0 && exactRelease is null ? [] : decision.Dependencies,
                            ArtworkPlatformAliases = aliasReleases.Length > 0 || exactRelease is not null && snapshot.ArtworkPlatformAliases.Count > 0
                                ? snapshot.ArtworkPlatformAliases : null
                        };
                    }
                    else if (evaluation is IdentityDecision.AutoAccepted)
                        decision = decision with
                        {
                            State = "NeedsReview",
                            Explanation = "SteamGridDB title search did not establish a unique match with a corroborated release year."
                        };
                }
                if (artworkSearch)
                {
                    var provisionalGameId = decision.State == "NeedsReview" && found.Value.Consistent && link?.GameId is null &&
                        snapshot.DatFamily is { RequiresReview: false }
                        ? ProvisionalProviderMatchPolicy.SelectGame(snapshot.Facts, decision.Candidates, artworkYears, corroboratingTitles)
                        : null;
                    var lead = decision.Candidates.FirstOrDefault();
                    var provisionalGame = provisionalGameId is not null ? lead?.Game : null;
                    var provisionalAlias = provisionalGame is not null
                        ? aliasReleases.FirstOrDefault(release => release.Year == provisionalGame.Year)?.Platform
                        : null;
                    var yearSource = provisionalAlias is not null
                        ? $"the trusted IGDB release on {provisionalAlias}, a ROMD system alias"
                        : "the trusted IGDB release on the local platform";
                    bool matchesAlternateTitle = provisionalGame is not null && found.Value.ArtworkAliases.Any(alias =>
                        ProviderIdentityNames.Normalize(alias) == ProviderIdentityNames.Normalize(provisionalGame.Name));
                    var titleEvidence = matchesAlternateTitle ? "The title matches a trusted IGDB alias" : "The title matches";
                    var explanation = decision.Explanation;
                    if (provisionalGameId is not null && knownEditionConflict)
                        explanation = $"ROMD can use this artwork provisionally. {decision.Explanation}";
                    else if (provisionalGameId is not null)
                        explanation = $"ROMD can use this artwork provisionally. {titleEvidence} and the year agrees with {yearSource}. You can confirm, replace, or reject the match.";
                    else if (decision.State == "NeedsReview" && lead?.Game.Year is { } leadYear && arcadeYears.Contains(leadYear))
                        explanation = $"{decision.Explanation} IGDB does not distinguish {leadYear} from its arcade release. Verify the local release year.";
                    else if (decision.State == "NeedsReview" && found.Value.Consistent && artworkYears.Length > 0 &&
                        lead is { Eligible: true, Conflicts.Count: 0, Game.Year: null })
                        explanation = "The leading SteamGridDB game has no release year to compare with the trusted IGDB release. Verify the game to apply its artwork.";
                    decision = decision with
                    {
                        ProvisionalGameId = provisionalGameId,
                        ProvisionalPolicyVersion = ProvisionalProviderMatchPolicy.Version,
                        ArtworkPlatformAliases = provisionalAlias is not null ? snapshot.ArtworkPlatformAliases : decision.ArtworkPlatformAliases,
                        Explanation = explanation
                    };
                }
            }
            if (igdbMetadata && bridged is null && !found.IsError)
            {
                string? provisionalGameId = null;
                string? provisionalReviewReason = null;
                bool needsRetailProof = accepted is not null && snapshot.Facts.Years.Count == 0;
                bool canVerifyRetail = hasIgdbRetailTitleEvidence && found.Value is { Complete: true, Consistent: true } &&
                    (refreshMetadata || requiresIgdbRetailEvidence);
                RetailMatch? retail = null;
                if (canVerifyRetail && decision.State == "NeedsReview")
                {
                    var verified = await VerifyRetailCandidateAsync(adapter, snapshot.Facts, decision.Candidates, ct);
                    if (verified.IsError && RememberThrottle(adapter.Id, verified.Errors))
                        continue;
                    retail = verified.IsError ? null : verified.Value;
                }
                if (canVerifyRetail && retail is null && decision.State is "NeedsReview" or "NoMatch" &&
                    IgdbRetailPunctuation.Queries(snapshot.Facts.Name) is { Count: > 0 } spellings)
                {
                    var punctuation = await VerifyRetailPunctuationAsync(adapter, snapshot.Facts, decision, spellings, ct);
                    if (punctuation.IsError)
                    {
                        if (RememberThrottle(adapter.Id, punctuation.Errors))
                            continue;
                        decision = decision with { State = "Unavailable", Explanation = "The IGDB punctuation lookup could not be verified." };
                    }
                    else
                        (decision, retail) = punctuation.Value;
                }
                if (canVerifyRetail && decision.State == "NoMatch" && decision.Candidates.Count == 0 &&
                    IgdbRetailBundle.TryParse(snapshot.Facts.Name) is { } bundle)
                {
                    var verified = await bundle.VerifyAsync(adapter, snapshot.Facts, ct);
                    if (verified.IsError)
                    {
                        if (RememberThrottle(adapter.Id, verified.Errors))
                            continue;
                        decision = decision with { State = "Unavailable", Explanation = "IGDB could not verify the bundle and its contents." };
                    }
                    else if (verified.Value is { } candidate)
                        retail = new(candidate, "The hash-verified retail pack names both games. IGDB verifies the dated bundle on the local system and exactly those two members.");
                }
                if (retail is not null)
                {
                    accepted = retail.Candidate.Game;
                    requiresIgdbRetailEvidence = true;
                    decision = decision with
                    {
                        State = "AutoAccepted",
                        Explanation = retail.Explanation,
                        VerifiedRetailSpelling = retail.WitnessedSpelling,
                        Candidates = [retail.Candidate with { Eligible = true },
                            .. decision.Candidates.Where(candidate => candidate.Game.Id != accepted.Id)]
                    };
                }
                else if (found.Value.Consistent && snapshot.DatFamily is { RequiresReview: false } datFamily &&
                    (needsRetailProof || link?.GameId is null && decision.State == "NeedsReview"))
                {
                    var datedGameId = ProvisionalProviderMatchPolicy.SelectMetadataGame(snapshot.Facts, decision.Candidates);
                    var reviewReason = !found.Value.Complete ? "The IGDB search returned incomplete results." :
                        accepted is null || accepted.Id != datedGameId ? decision.Explanation :
                        IgdbRetailMatchPolicy.GetReviewReason(snapshot.Facts, datFamily, decision.Candidates, accepted);
                    // Artwork-only work can revalidate established trust. Leave provisional text available
                    // until an enrichment run can fetch the trusted metadata.
                    if (reviewReason is null && (refreshMetadata || requiresIgdbRetailEvidence))
                    {
                        requiresIgdbRetailEvidence = true;
                        needsRetailProof = false;
                        decision = decision with
                        {
                            Explanation = "The exact title and IGDB platform release agree with a hash-verified retail release in the active DAT."
                        };
                    }
                    else if (link?.GameId is null && datedGameId is not null)
                    {
                        provisionalGameId = datedGameId;
                        provisionalReviewReason = reviewReason ?? "A full metadata enrichment run can confirm this match and fetch its metadata.";
                    }
                }
                if (needsRetailProof && (requiresIgdbRetailEvidence || hasIgdbRetailTitleEvidence))
                {
                    accepted = null;
                    decision = decision with
                    {
                        State = "NeedsReview",
                        Explanation = requiresIgdbRetailEvidence
                            ? "The current evidence no longer verifies the dated IGDB game against the active DAT retail release."
                            : "Automatic IGDB matching needs a dated release on the local system and agreement with the active retail DAT."
                    };
                }
                decision = decision with
                {
                    ProvisionalGameId = provisionalGameId,
                    ProvisionalPolicyVersion = ProvisionalProviderMatchPolicy.MetadataVersion
                };
                if (provisionalGameId is not null)
                {
                    accepted = null;
                    decision = decision with
                    {
                        State = "NeedsReview",
                        Explanation = $"ROMD can use this metadata provisionally. {provisionalReviewReason} Confirm the provider identity to apply it to library rules."
                    };
                }
            }
            if (accepted is null && sourceBridgeThrottles is not null && RememberThrottle(adapter.Id, sourceBridgeThrottles))
                continue;
            decision = decision with
            {
                LocalEvidence = new(snapshot.Facts.Name, snapshot.Facts.Names, snapshot.Facts.Years, snapshot.Facts.Platforms),
                ArtworkReleasePolicyVersion = steamGridDb ? ArtworkReleaseMatchPolicy.Version : null,
                IgdbRetailPolicyVersion = igdbMetadata && (refreshMetadata || accepted is not null) ? IgdbRetailMatchPolicy.Version : null,
                RequiresIgdbRetailEvidence = requiresIgdbRetailEvidence,
                DatParentMatch = accepted is not null ? inherited : null,
                EvaluatedDatParent = parent?.Match,
                EvaluatedArtworkPlatformAliases = steamGridDb && snapshot.ArtworkPlatformAliases.Count > 0
                    ? snapshot.ArtworkPlatformAliases : null
            };
            await PersistDecisionAsync(snapshot, adapter.Id, link?.Revision ?? Guid.Empty, decision, accepted, owner, ct);
        }
        return retryAfterByProvider.Count == 0 ? ProviderIdentityDiscoveryResult.Empty :
            new(new System.Collections.ObjectModel.ReadOnlyDictionary<string, DateTimeOffset>(retryAfterByProvider))
            {
                ThrottlesByProvider = new System.Collections.ObjectModel.ReadOnlyDictionary<string, ProviderThrottle>(throttlesByProvider)
            };

        bool RememberThrottle(string providerId, IReadOnlyList<Error> errors, IReadOnlyList<Error>? sourceBridgeThrottles = null)
        {
            var now = clock.GetUtcNow();
            if (ArtworkProviderRetryPolicy.GetDeferredUntil(errors, now) is not { } due)
                return false;
            if (sourceBridgeThrottles is not null)
            {
                errors = [.. errors, .. sourceBridgeThrottles];
                due = ArtworkProviderRetryPolicy.GetDeferredUntil(errors, now) ?? due;
            }
            retryAfterByProvider[providerId] = due;
            foreach (var error in errors)
                if (ArtworkProviderErrors.GetThrottle(error) is { } throttle)
                    throttlesByProvider[providerId] = throttlesByProvider.TryGetValue(providerId, out var existing)
                        ? existing.Merge(throttle with { RetryAt = due })
                        : throttle with { RetryAt = due };
            // Do not cache throttling as identity evidence or stop independent providers.
            // The caller determines whether its work actually needs this provider.
            return true;
        }
    }

    private sealed record RetailMatch(ProviderIdentityCandidate Candidate, string Explanation, bool WitnessedSpelling = false);

    private static async Task<ErrorOr<RetailMatch?>> VerifyRetailCandidateAsync(IProviderIdentityAdapter adapter, IdentityFacts facts,
        IReadOnlyList<ProviderIdentityCandidate> candidates, CancellationToken ct)
    {
        if (IgdbRetailMatchPolicy.SelectDatedAlias(facts, candidates) is { } alias)
            return new RetailMatch(alias, "The IGDB alias and dated platform release agree with a hash-verified retail release in the active DAT.");

        var parent = IgdbRetailMatchPolicy.SelectRetailParent(facts, candidates);
        var match = parent ?? IgdbRetailMatchPolicy.SelectWitnessedSpelling(facts, candidates);
        if (match is null)
            return (RetailMatch?)null;

        var canonical = await SearchExactWithThrottleAsync(adapter, match.Game.Name, ct);
        if (canonical.IsError)
            return canonical.Errors;
        if (canonical.Value is not { } exact || !Exhausted(exact) ||
            !exact.Items.Any(game => game.Id == match.Game.Id && SameSearchEvidence(game, match.Game)))
            return (RetailMatch?)null;
        if (parent is not null)
        {
            // Every exact-name result must already have been assessed, including other platforms and mods.
            if (exact.Items.Any(game => !candidates.Any(c => c.Game.Id == game.Id && SameSearchEvidence(c.Game, game))))
                return (RetailMatch?)null;
            return new RetailMatch(parent, "The hash-verified retail DAT title matches the dated IGDB main game. IGDB identifies every other plausible candidate as a mod of this game.");
        }
        if (exact.Items.Count != 1)
            return (RetailMatch?)null;
        var plain = await SearchExactWithThrottleAsync(adapter, ProviderIdentityNames.Normalize(facts.Name), ct);
        if (plain.IsError)
            return plain.Errors;
        if (plain.Value is not { } normalized || !Exhausted(normalized) ||
            normalized.Items.Any(game => game.Id != match.Game.Id || !SameSearchEvidence(game, match.Game)))
            return (RetailMatch?)null;
        return new RetailMatch(match, "Two alternate names on the same IGDB game verify the retail DAT spelling. The complete edition title and dated platform release agree.", true);
    }

    private static bool Exhausted(ProviderGameSearchResult search) =>
        search.Completeness == ProviderGameSearchCompleteness.Complete && search.Items.Count < search.Limit;

    private static bool SameSearchEvidence(ProviderGame first, ProviderGame next) =>
        first.GameType == next.GameType && first.ParentGameId == next.ParentGameId && SameEvidence(first, next);

    private async Task<ErrorOr<string?>> VerifyLaterEditionAsync(ProviderGame rival, string sourceId, CancellationToken ct)
    {
        var adapter = adapters.SingleOrDefault(a => a.Id == "igdb");
        if (adapter is null || await adapter.GetAvailabilityAsync(ct) is not { Enabled: true, Configured: true })
            return (string?)null;

        var result = await adapter.ResolveAsync(rival.Id, ct);
        if (result.IsError)
            return result.Errors;

        var current = result.Value;
        // Older snapshots lack status or type. Verify the rival and its release evidence before using its current classification.
        if (current.Id != rival.Id || !SameEvidence(rival, current) ||
            rival.GameStatus is not null && current.GameStatus != rival.GameStatus ||
            rival.GameType is not null && current.GameType != rival.GameType ||
            rival.ParentGameId is not null && current.ParentGameId != rival.ParentGameId)
            return (string?)null;

        var edition = current.GameStatus == "Cancelled" ? "a cancelled project" :
            current.GameType == "Mod" && current.ParentGameId == sourceId ? $"a mod of IGDB game {sourceId}" : null;
        return edition is null ? null : $"IGDB game {current.Id} is {edition}. All its listed releases are later and on other systems.";
    }

    private async Task<ErrorOr<bool>> VerifySameTitleEditionsAsync(ProviderIdentitySnapshot snapshot, ProviderGame trustedGame,
        ArtworkReleaseMatchPolicy.SameTitleEditions editions, CancellationToken ct)
    {
        var igdb = adapters.SingleOrDefault(adapter => adapter.Id == "igdb");
        if (igdb is null || await igdb.GetAvailabilityAsync(ct) is not { Enabled: true, Configured: true })
            return false;
        if (editions.Remake is { } gallery)
        {
            var canonical = await igdb.SearchExactTitleAsync(trustedGame.Name, ct);
            if (canonical.IsError)
                return canonical.Errors;
            if (!Exhausted(canonical.Value) || canonical.Value.Items is not [var original] ||
                original.Id != trustedGame.Id || original.GameType != "Main Game" || !SameEvidence(original, trustedGame))
                return false;

            var alternate = await igdb.SearchExactTitleAsync(gallery.Name, ct);
            if (alternate.IsError)
                return alternate.Errors;
            if (!Exhausted(alternate.Value) || alternate.Value.Items.Count != 2 ||
                !alternate.Value.Items.Any(g => g.Id == original.Id && SameSearchEvidence(original, g)))
                return false;
            var others = alternate.Value.Items.Where(g => g.Id != original.Id).ToArray();
            return others is [var remake] && remake.GameType == "Remake" && remake.ParentGameId == original.Id &&
                ProviderIdentityNames.Normalize(remake.Name) == ProviderIdentityNames.Normalize(gallery.Name) &&
                remake.Year == gallery.Year && remake.Releases?.Any(r => r.Year == remake.Year) == true &&
                ArtworkReleaseMatchPolicy.HasOnlyLaterReleasesElsewhere(remake, editions.Local.Game.Year!.Value, snapshot);
        }

        var search = await igdb.SearchAsync(trustedGame.Name, ct);
        if (search.IsError)
            return search.Errors;
        return ArtworkReleaseMatchPolicy.HasDistinctIgdbEditions(search.Value, trustedGame, editions,
                snapshot.Facts.Platforms.Concat(snapshot.ArtworkPlatformAliases.Select(alias => alias.Name))) &&
            search.Value.Items.Any(game => game.Id == trustedGame.Id && SameEvidence(trustedGame, game));
    }

    private async Task<ErrorOr<ProviderIdentityCandidate?>> VerifyAlternateArtworkTitleAsync(ProviderIdentitySnapshot snapshot,
        IReadOnlyList<IdentityCandidate> candidates, IReadOnlyList<ProviderIdentityCandidate> ranked,
        ProviderGame trustedGame, IReadOnlyList<int> artworkYears, CancellationToken ct)
    {
        var alternate = ArtworkReleaseMatchPolicy.FindCorroboratedAlternateTitle(snapshot.Facts, ranked,
            snapshot.DatFamily, trustedGame, artworkYears);
        if (alternate is null)
            return (ProviderIdentityCandidate?)null;

        var candidate = candidates.Single(game => game.Id == alternate.Id);
        var searchEvidence = new IdentitySearchEvidence([candidate], complete: false, corroboratingArtworkTitles: [alternate.Name]);
        var assessment = ProviderIdentityPolicy.Decide(snapshot.Facts, searchEvidence, ProviderIdentityScope.CrossPlatformArtwork)
            .Candidates.Single();
        if (!assessment.Eligible || assessment.Conflicts.Count != 0)
            return (ProviderIdentityCandidate?)null;

        var search = await SearchExactIgdbAsync(alternate.Name, ct);
        if (search.IsError)
            return search.Errors;
        if (search.Value is not { } exact || ArtworkReleaseMatchPolicy.FindUniqueIgdbTitle(exact, alternate.Name) is not { } verified ||
            verified.Id != trustedGame.Id || !SameEvidence(trustedGame, verified))
            return (ProviderIdentityCandidate?)null;

        return new ProviderIdentityCandidate(alternate, assessment.Score, assessment.Eligible, assessment.Evidence, assessment.Conflicts);
    }

    private async Task<ErrorOr<ProviderGameSearchResult?>> SearchExactIgdbAsync(string query, CancellationToken ct)
    {
        var igdbAdapter = adapters.SingleOrDefault(adapter => adapter.Id == "igdb");
        if (igdbAdapter is null || await igdbAdapter.GetAvailabilityAsync(ct) is not { Enabled: true, Configured: true })
            return (ProviderGameSearchResult?)null;

        return await SearchExactWithThrottleAsync(igdbAdapter, query, ct);
    }

    private static async Task<ErrorOr<ProviderGameSearchResult?>> SearchExactWithThrottleAsync(IProviderIdentityAdapter adapter,
        string query, CancellationToken ct)
    {
        var result = await adapter.SearchExactTitleAsync(query, ct);
        if (!result.IsError)
            return result.Value;

        var throttles = result.Errors.Where(error => ArtworkProviderErrors.GetThrottle(error) is not null).ToList();
        return throttles.Count > 0 ? throttles : (ProviderGameSearchResult?)null;
    }

    private async Task PersistDecisionAsync(ProviderIdentitySnapshot snapshot, string providerId, Guid expectedRevision,
        ProviderIdentityDecision decision, ProviderGame? accepted, JobContext? owner, CancellationToken ct)
    {
        IStagedProviderIdentityDecision? staged = null;
        Exception? primaryFailure = null;
        bool completed = false;
        async Task Stage(CancellationToken token)
        {
            staged = await store.StageDecisionAsync(snapshot, providerId, expectedRevision, decision, accepted, token);
        }
        try
        {
            if (owner is not null)
                await owner.ExecuteOwnedMutationAsync(Stage, ct);
            else
                await unitOfWork.ExecuteInTransactionAsync<Success>(async token =>
                {
                    await Stage(token);
                    // Rejected stale evidence is still a completed conditional attempt. Preserve
                    // the owner's commit/no-op behavior instead of converting Applied=false to an error.
                    return Result.Success;
                }, logger, ct);
            completed = true;
        }
        catch (Exception error)
        {
            primaryFailure = error;
            throw;
        }
        finally
        {
            try
            { staged?.Dispose(); }
            catch (Exception error) when (completed || primaryFailure is not null)
            {
                logger.LogWarning(error, "Provider identity decision tracking cleanup failed for title {TitleId}, provider {ProviderId}",
                    snapshot.TitleId, providerId);
            }
        }
    }

    private sealed record SearchEvidence(IReadOnlyList<ProviderGame> Games, bool Complete, bool Consistent,
        IReadOnlyList<string> ArtworkAliases);

    private static async Task<ErrorOr.ErrorOr<SearchEvidence>> SearchCandidatesAsync(
        IProviderIdentityAdapter adapter, ProviderIdentitySnapshot snapshot, ProviderGame? trustedGame,
        IReadOnlyList<int> artworkYears, bool reuseDatLookups, IReadOnlyList<string> elidedTitles, CancellationToken ct)
    {
        const int defaultBudget = 6;
        // Bound provider load and make the query set independent of evidence enumeration order.
        // Gather the whole set before deciding, so an alias cannot hide a plausible alternative.
        var facts = snapshot.Facts;
        var names = (snapshot.DatFamily?.Names ?? []).Concat(facts.Names.Order(StringComparer.Ordinal));
        if (reuseDatLookups)
        {
            // DAT annotations can share a lookup when the underlying title is the same.
            // The full names still participate in match evaluation and review.
            var primaryName = ProviderIdentityNames.Normalize(facts.Name);
            names = names.Select(name => snapshot.DatLookupNames.TryGetValue(name, out var lookupName) &&
                ProviderIdentityNames.Normalize(lookupName) == primaryName ? lookupName : name);
        }
        if (trustedGame is not null)
            names = names.Prepend(trustedGame.Name);
        var queries = TitleQueries(names.Prepend(facts.Name).Concat(elidedTitles)).Take(defaultBudget + 2).ToArray();
        int queryBudget = defaultBudget;
        // The DAT spelling, the IGDB spelling and their shared normalized title can take three queries for one identity.
        // Allow the extra spelling only if that single request completes the full primary search.
        if (queries.Length == defaultBudget + 1 && trustedGame is not null &&
            snapshot.DatFamily is { RequiresReview: false } family && family.CorroboratesRetailTitle(ProviderIdentityNames.Normalize(facts.Name)) &&
            ProviderIdentityNames.Normalize(trustedGame.Name) == ProviderIdentityNames.Normalize(facts.Name) &&
            TitleQueries([facts.Name, trustedGame.Name]).Count() == 3)
            queryBudget++;
        var complete = queries.Length > 0 && queries.Length <= queryBudget;
        var consistent = complete;
        var games = new Dictionary<string, ProviderGame>(StringComparer.Ordinal);
        IReadOnlyList<string> artworkAliases = [];
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(30));
        try
        {
            var primary = await SearchAsync(queries.Take(queryBudget));
            if (primary.IsError)
                return primary.Errors;

            if (consistent && trustedGame is not null && snapshot.DatFamily is { RequiresReview: false })
            {
                var alternatives = ArtworkReleaseMatchPolicy.FindAlternateTitles(facts, trustedGame, artworkYears, games.Values);
                int remaining = queryBudget - queries.Length;
                var alternateQueries = TitleQueries(alternatives).Except(queries, StringComparer.Ordinal).Take(remaining + 1).ToArray();
                // Search the whole set of alternate titles or keep the primary review evidence.
                if (alternatives.Count > 0 && alternateQueries.Length <= remaining)
                {
                    var alternate = await SearchAsync(alternateQueries);
                    if (alternate.IsError)
                        return alternate.Errors;
                    artworkAliases = alternatives;
                }
            }
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return ProviderMatchErrors.Unavailable; }
        return new SearchEvidence(games.Values.ToArray(), complete, consistent, artworkAliases);

        async Task<ErrorOr.ErrorOr<Success>> SearchAsync(IEnumerable<string> searchQueries)
        {
            foreach (var query in searchQueries)
            {
                var result = await adapter.SearchAsync(query, deadline.Token);
                // A failure is retryable, and rate limiting must retain its deferred-until metadata.
                if (result.IsError)
                    return result.Errors;
                complete &= result.Value.Completeness == ProviderGameSearchCompleteness.Complete;
                consistent &= result.Value.Completeness != ProviderGameSearchCompleteness.BudgetLimited &&
                    result.Value.Items.Count < result.Value.Limit;
                foreach (var game in result.Value.Items)
                    if (!games.TryAdd(game.Id, game) && !SameSearchEvidence(games[game.Id], game))
                        complete = consistent = false;
            }
            return Result.Success;
        }
    }

    private static IEnumerable<string> TitleQueries(IEnumerable<string> names) =>
        names.SelectMany(name => new[] { ArtworkIdentityMatcher.Normalize(name), ProviderIdentityNames.Normalize(name) })
            .Where(query => query.Length > 0).Distinct(StringComparer.Ordinal);

    private static bool SameEvidence(ProviderGame first, ProviderGame next) =>
        first.Name == next.Name && first.Year == next.Year &&
        (first.Platforms ?? []).ToHashSet(StringComparer.Ordinal).SetEquals(next.Platforms ?? []) &&
        (first.Aliases ?? []).ToHashSet(StringComparer.Ordinal).SetEquals(next.Aliases ?? []) &&
        (first.Releases ?? []).Select(x => (x.Year, x.Platform)).ToHashSet()
            .SetEquals((next.Releases ?? []).Select(x => (x.Year, x.Platform)));

    private static ProviderIdentityCandidate[] RankArtworkReviewByPlatformYear(
        ProviderIdentityCandidate[] candidates, IReadOnlyList<int> trustedPlatformYears)
    {
        // Keep identity scores intact. Year evidence breaks ties among review candidates.
        return candidates.Select(candidate => (Candidate: candidate,
                YearMatches: candidate.Conflicts.Count == 0 && candidate.Game.Year is { } year && trustedPlatformYears.Contains(year)))
            .OrderByDescending(result => result.Candidate.Score)
            .ThenByDescending(result => result.YearMatches)
            .Select(result => result.YearMatches
                ? result.Candidate with
                {
                    Evidence = [.. result.Candidate.Evidence, TrustedPlatformYearEvidence]
                }
                : result.Candidate)
            .ToArray();
    }

    private static IReadOnlyList<int> RelevantYears(ProviderGame game, IReadOnlyList<string> platforms)
    {
        var releases = IgdbReleaseYears.OnPlatform(game, platforms);
        return releases.Length > 0 ? releases : game.Year is { } year ? [year] : [];
    }

    private static bool RequiresPolicyRecheck(ProviderIdentitySnapshot snapshot, ProviderIdentityLink link)
    {
        if (link.ProviderId == "steamgriddb")
            return link.Decision?.ArtworkReleasePolicyVersion != ArtworkReleaseMatchPolicy.Version;

        return link.ProviderId == "igdb" && link.Decision is { State: "AutoAccepted" } prior &&
            prior.IgdbRetailPolicyVersion != IgdbRetailMatchPolicy.Version && link.TrustedGame is { } game &&
            RelevantYears(game, snapshot.Facts.Platforms).Intersect(snapshot.Facts.Years).Any() &&
            !IgdbReleaseYears.ComparableYears(game, snapshot.Facts.Platforms).Intersect(snapshot.Facts.Years).Any();
    }
}
