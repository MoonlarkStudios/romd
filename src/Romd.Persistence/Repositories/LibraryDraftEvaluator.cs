using Romd.Application.Common.Pagination;
using Romd.Application.Common.Validation;
using Romd.Contracts.Common.Models;
using System.Data;
using System.Runtime.CompilerServices;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Libraries;
using Romd.Persistence;
using Romd.Persistence.Queries;

using LibraryConfiguration = Romd.Domain.Libraries.LibraryConfiguration;

namespace Romd.Persistence.Repositories;

/// <summary>Compares two policies in a PostgreSQL snapshot after claiming the saved revision for the first page.</summary>
public sealed partial class LibraryDraftEvaluator : ILibraryDraftEvaluator
{
    internal const int DefaultTitleBatchSize = 2048;
    private const int OwnershipBatchesPerRead = 4;
    private readonly RomdDbContext context;
    private readonly ILibraryRepository libraries;
    private readonly ILibraryCandidateReader dataProvider;
    private readonly ICatalogProjectionService catalog;
    private readonly int titleBatchSize;
    private readonly TimeProvider clock;

    public LibraryDraftEvaluator(RomdDbContext context, ILibraryRepository libraries,
        ILibraryCandidateReader dataProvider, ICatalogProjectionService catalog, TimeProvider? clock = null)
        : this(context, libraries, dataProvider, catalog, DefaultTitleBatchSize, clock) { }

    // The harness compares bounded scopes without exposing a runtime policy/configuration knob.
    internal LibraryDraftEvaluator(RomdDbContext context, ILibraryRepository libraries,
        ILibraryCandidateReader dataProvider, ICatalogProjectionService catalog, int titleBatchSize, TimeProvider? clock = null)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(titleBatchSize);
        this.context = context;
        this.libraries = libraries;
        this.dataProvider = dataProvider;
        this.catalog = catalog;
        this.titleBatchSize = titleBatchSize;
        this.clock = clock ?? TimeProvider.System;
    }

    public async Task<ErrorOr<LibraryEvaluation>> EvaluateAsync(int libraryId,
        LibraryConfiguration configuration, string view, string? search, int afterId, CancellationToken ct, string? cursor = null, int limit = 48, CollectionChange? change = null, bool useSavedChoices = false)
    {
        if (LibraryConfigurationValidator.Validate(configuration) is not null ||
            view is not ("matching" or "added" or "removed" or "excluded" or "all") ||
            search?.Length > 200 || afterId < 0)
            return LibraryErrors.InvalidConfiguration();
        if (limit is < 1 or > 100)
            return FieldErrors.Validation("Libraries.InvalidLimit", "Use a limit between 1 and 100.", "limit");

        Guid? claimedRevision = null;
        if (cursor is null)
        {
            var claim = await libraries.ClaimMaterializationRevisionAsync(libraryId, ct);
            if (claim.IsError)
                return claim.Errors;
            claimedRevision = claim.Value;
        }

        await using var transaction = await context.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
        var library = await libraries.GetByIdAsync(libraryId, ct);
        if (library is null)
            return LibraryErrors.NotFound();
        if (claimedRevision is { } revision && library.MaterializationRevision != revision)
            return LibraryErrors.MaterializationInputsChanging();
        // A continuation uses the revision claimed by its first page. It only reads this snapshot.
        // An unsaved source selection is not yet covered by child revision invalidation.
        var saved = library.Configuration;
        // An impact preview isolates one prospective shared edit against current saved policies.
        configuration = change is not null ? saved : configuration with { CatalogRules = saved.CatalogRules };
        if (useSavedChoices)
        {
            if (change is not null)
                return LibraryErrors.InvalidConfiguration();
            var merged = LibrarySetup.Resolve(library, configuration);
            if (merged.IsError)
                return merged.Errors;
            configuration = merged.Value;
        }
        if (!await LibraryRepository.BundlesMatchAsync(context, configuration, ct))
            return Error.Conflict("Libraries.BundleChanged", "A bundle changed. Review its collections again.");
        var savedSource = await LibrarySourcePlan.ResolveAsync(context, libraryId, saved, ct);
        var draftSource = saved.SourceLibraryId == configuration.SourceLibraryId && saved.SourceMode == configuration.SourceMode &&
            saved.LibraryInputs.SequenceEqual(configuration.LibraryInputs)
            ? savedSource
            : await LibrarySourcePlan.ResolveAsync(context, libraryId, configuration, ct);
        if (draftSource is null)
            return LibraryErrors.SourceUnavailable();
        if (change is not null && !draftSource.CollectionInputs(configuration).Contains(change.CollectionId))
            return LibraryErrors.SourceUnavailable();
        var collectionIds = draftSource.CollectionInputs(configuration).Distinct().ToArray();
        var versions = collectionIds.Length == 0 ? [] : await context.Collections
            .Where(c => collectionIds.Contains(c.Id)).OrderBy(c => c.Id)
            .Select(c => new { c.Id, c.MembershipRevision }).ToArrayAsync(ct);
        string fingerprint = KeysetCursor.Fingerprint("admin.library.configuration.preview", libraryId, versions, change, useSavedChoices,
            library.MaterializationRevision, configuration, configuration.SourceCollectionIds, configuration.Bundles, configuration.RequiredCollectionIds,
            configuration.ExcludedCollectionIds, savedSource?.Inputs, draftSource.Inputs, view, search?.Trim().ToLowerInvariant(), "id:asc");
        var decoded = KeysetCursor.Decode<IntegerPosition>(cursor, fingerprint, p => p.IsValid);
        if (decoded.IsError)
            return FieldErrors.Validation("Libraries.InvalidCursor", "The cursor is invalid for this configuration preview.", "cursor");
        afterId = decoded.Value?.Id ?? afterId;
        if (!library.HasValidConfiguration)
            return Error.Conflict("Libraries.InvalidBaseline", "Repair the saved library rules before comparing changes.");
        var newSources = configuration.Inputs().Except(saved.Inputs()).Select(i => i.LibraryId).Distinct().ToArray();
        if (newSources.Length > 0 && await LibraryRepository.WouldCreateCycleAsync(context, libraryId, newSources, ct))
            return LibraryErrors.SourceUnavailable();
        if (await libraries.ValidateConfigurationReferencesAsync(configuration, ct, libraryId) is not null)
            return LibraryErrors.InvalidConfiguration();
        var dirtyPlatforms = await catalog.GetPlatformIdsNeedingRebuildAsync(ct);
        // Exclusion inspection spans the whole catalog, so do not serve partial explanations.
        if (dirtyPlatforms.Count > 0)
            return Error.Conflict("Libraries.CatalogUpdating", "The catalog is updating. Try evaluating again when it finishes.");

        var evaluatedAt = clock.GetUtcNow();
        int savedCount = 0, matchingCount = 0, addedCount = 0, removedCount = 0;
        var removalReasons = new Dictionary<string, int>(StringComparer.Ordinal);
        var filtered = new List<(TitleCandidates Title, string Name, bool WasEligible, string? Reason)>(limit);
        bool hasNextPage = false;
        string? term = search?.Trim();
        // When both rules allow missing games, only the displayed eligible titles
        // need ROM ownership. Counts depend on active DAT sources alone.
        // A live source may enforce different ownership or DAT filters. Use the same
        // bounded release batch for both policies and each of their source levels.
        // Setup also needs distinct owned and playable counts across all pages.
        int owned = 0, playable = 0;
        var eligibleByCollection = useSavedChoices
            ? configuration.IncludedCollections().ToDictionary(id => id, _ => 0)
            : null;
        bool deferOwnership = !useSavedChoices && saved.ShowMissingGames && configuration.ShowMissingGames &&
            savedSource is { UsesRules: false } && !draftSource.UsesRules;
        var projected = new Dictionary<int, MaterializedLibraryTitle>();

        // Count each eligible game once in the library and once in each supplying
        // collection. Keep full projections only for the requested page.
        await foreach (var batch in ReadPreviewBatchesAsync(saved, configuration, savedSource, draftSource, deferOwnership, change, ct))
        {
            // A draft source can still fail its ownership check before the child's
            // rating or genre block. Preserve the first applicable exclusion reason.
            var gameIds = deferOwnership ? [] : batch
                .Where(row => row.SavedBlock is null || row.CheckDraftReleases)
                .Select(row => row.Id).ToArray();
            var games = gameIds.Length == 0 ? null : await dataProvider.GetPreviewGamesAsync(gameIds, ct);

            foreach (var title in batch)
            {
                var releases = games?.GetValueOrDefault(title.Id) ?? [];
                string? ReleaseReason(LibraryConfiguration policy) => deferOwnership
                    ? MaterializedLibraryProjectionBuilder.GetSourceExclusionReason(title.SourceDatIds, policy)
                    : MaterializedLibraryProjectionBuilder.GetReleaseExclusionReason(releases, policy);

                var facts = title.Metadata with { Candidates = releases };
                var savedFacts = savedSource?.Apply(facts);
                var draftFacts = ReferenceEquals(savedSource, draftSource) && change is null ? savedFacts!
                    : draftSource.Apply(ChangeMembership(facts, change));
                bool wasEligible = savedFacts is not null && title.SavedBlock is null &&
                    (!savedSource!.UsesRules || MaterializedLibraryProjectionBuilder.GetTitleBlockReason(savedFacts, saved) is null) &&
                    ReleaseReason(saved) is null;
                string? reason = (draftSource.UsesRules
                    ? MaterializedLibraryProjectionBuilder.GetTitleBlockReason(draftFacts, configuration)
                    : title.DraftBlock) ?? ReleaseReason(configuration);
                bool isEligible = reason is null;
                if (wasEligible)
                    savedCount++;
                if (isEligible)
                    matchingCount++;
                if (isEligible && !wasEligible)
                    addedCount++;
                if (wasEligible && reason is not null)
                {
                    removedCount++;
                    removalReasons[reason] = removalReasons.GetValueOrDefault(reason) + 1;
                }

                MaterializedLibraryTitle? result = null;
                if (useSavedChoices && isEligible)
                {
                    result = MaterializedLibraryProjectionBuilder.Build(libraryId, [draftFacts], configuration).Titles.Single();
                    foreach (int source in draftFacts.CollectionIds)
                        if (eligibleByCollection!.TryGetValue(source, out int count))
                            eligibleByCollection[source] = count + 1;
                    if (result.IsOwned)
                        owned++;
                    if (result.IsPlayable)
                        playable++;
                }
                if (hasNextPage || title.Id <= afterId)
                    continue;
                bool matchesView = view switch
                {
                    "matching" => isEligible,
                    "added" => isEligible && !wasEligible,
                    "removed" => wasEligible && !isEligible,
                    "excluded" => !isEligible,
                    _ => true
                };
                if (!matchesView || !string.IsNullOrEmpty(term) && !title.Name.Contains(term, StringComparison.OrdinalIgnoreCase))
                    continue;
                if (filtered.Count == limit)
                {
                    hasNextPage = true;
                    continue;
                }

                if (isEligible && !deferOwnership)
                {
                    projected.Add(title.Id, result ?? MaterializedLibraryProjectionBuilder.Build(libraryId, [draftFacts], configuration).Titles.Single());
                }
                filtered.Add((draftFacts with { Candidates = [] }, title.Name, wasEligible, reason));
            }
        }

        if (deferOwnership)
        {
            var eligible = filtered.Where(row => row.Reason is null).Select(row => row.Title);
            foreach (var batch in eligible.Chunk(titleBatchSize))
            {
                var games = await dataProvider.GetPreviewGamesAsync(batch.Select(title => title.TitleId).ToArray(), ct);
                var candidates = batch.Select(title => title with { Candidates = games[title.TitleId] });
                foreach (var title in MaterializedLibraryProjectionBuilder.Build(libraryId, candidates, configuration).Titles)
                    projected.Add(title.TitleId, title);
            }
        }

        var pageIds = filtered.Select(r => r.Title.TitleId).ToArray();
        var pageMetadata = await context.Titles.Where(t => pageIds.Contains(t.Id)).Select(t => new
        {
            t.Id,
            PlatformName = context.Platforms.Where(p => p.Id == t.PlatformId).Select(p => p.Name).First(),
            Collections = context.CollectionItems.Count(i => i.TitleId == t.Id &&
                context.LibraryCollections.Any(a => a.LibraryId == libraryId && a.CollectionId == i.CollectionId))
        }).ToDictionaryAsync(t => t.Id, ct);
        var posters = await new ArtworkReader(context).ResolvePosterUrlsAsync(pageIds, ct);
        var items = filtered.Select(r =>
        {
            int id = r.Title.TitleId;
            var detail = pageMetadata[id];
            var release = r.Reason is null ? projected[id] : null;
            var basis = ContentRatingPolicyEvaluator.Evaluate(configuration.ContentRatingPolicy, r.Title.ContentRatings).Basis;
            return new LibraryEvaluationTitle(IdCoder.Encode(id), r.Name, detail.PlatformName,
                posters.GetValueOrDefault(id), r.WasEligible, r.Reason is null, release?.IsOwned ?? false,
                release?.IsPlayable ?? false, r.Reason, basis?.Board.ToString(), basis?.Code, basis?.MinimumAge, detail.Collections)
            {
                FromAllTrackedGames = configuration.IncludeAllTrackedGames && r.Title.IsTracked,
                RuleMatched = MaterializedLibraryProjectionBuilder.MatchesRule(r.Title, configuration),
                AudienceBlocks = MaterializedLibraryProjectionBuilder.AudienceBlocks(r.Title, configuration).ToArray(),
                MatchedInputs = r.Title.MatchedInputs.Select(input => new Romd.Contracts.Management.Libraries.LibraryInput(
                    IdCoder.Encode(input.LibraryId), input.Mode.ToContract(), input.Role.ToContract())).ToArray(),
                SourceCollectionIds = r.Title.CollectionIds.Where(configuration.CollectionInputs().Contains)
                    .Select(IdCoder.Encode).ToArray()
            };
        }).ToList();
        return new LibraryEvaluation(evaluatedAt, savedCount, matchingCount, addedCount, removedCount,
            removalReasons.Select(reason => new LibraryEvaluationReason(reason.Key, reason.Value))
                .OrderByDescending(reason => reason.Count).ToList(),
            new Page<LibraryEvaluationTitle>
            {
                Items = items,
                HasNextPage = hasNextPage,
                NextCursor = hasNextPage ? KeysetCursor.Encode(new IntegerPosition(filtered[^1].Title.TitleId), fingerprint) : null
            }, !useSavedChoices ? null : owned, !useSavedChoices ? null : playable,
            useSavedChoices ? library.MaterializationRevision.ToString() : null,
            eligibleByCollection?.ToDictionary(entry => IdCoder.Encode(entry.Key), entry => entry.Value));
    }

    private async IAsyncEnumerable<PreviewTitle[]> ReadPreviewBatchesAsync(
        LibraryConfiguration saved, LibraryConfiguration draft, LibrarySourcePlan? baseline, LibrarySourcePlan proposed,
        bool deferOwnership, CollectionChange? change,
        [EnumeratorCancellation] CancellationToken ct, int[]? selection = null)
    {
        // Source summaries have variable fanout. Only prefetch extra batches when
        // this query returns just title metadata and ratings.
        int windowSize = deferOwnership
            ? titleBatchSize
            : Math.Min(titleBatchSize, DefaultTitleBatchSize) * OwnershipBatchesPerRead;
        int lastTitleId = 0;
        var sources = from link in context.EffectiveTitleSourceLinks()
                      join game in context.DatGames on link.SourceEntryId equals game.SourceEntryId
                      select new { link.TitleId, game.DatFileId };

        var inputs = proposed.CollectionInputs(draft).Concat(baseline?.CollectionInputs(saved) ?? [])
            .Distinct().ToArray();
        while (true)
        {
            // Limit titles before joining their ratings. Keep games separate so multiple
            // boards and multiple sources never multiply each other's rows.
            var titles = context.Titles.AsNoTracking();
            if (change is not null)
                titles = titles.Where(t => change.TitleIds.Contains(t.Id));
            else if (selection is not null)
                titles = titles.Where(t => selection.Contains(t.Id));
            var metadata = await titles.AsSingleQuery()
                .Where(title => title.Id > lastTitleId).OrderBy(title => title.Id)
                .Take(windowSize)
                .Select(title => new
                {
                    title.Id,
                    title.Name,
                    title.PlatformId,
                    title.Genre,
                    title.HasLocalPayload,
                    // Probe the unique index instead of hashing all tracked titles per batch.
                    IsTracked = context.TrackedTitles.Where(tracked => tracked.TitleId == title.Id)
                        .Select(tracked => (int?)tracked.TitleId).FirstOrDefault() != null,
                    SourceDatIds = deferOwnership
                        ? sources.Where(source => source.TitleId == title.Id)
                            .GroupBy(source => source.TitleId)
                            .Select(group => EF.Functions.ArrayAgg(group.Select(source => source.DatFileId).Distinct()))
                            .FirstOrDefault()
                        : null,
                    Ratings = title.ContentRatings.Select(rating => new ContentRating
                    {
                        Board = (RatingBoard)rating.Board,
                        Code = rating.Code,
                        Designation = (RatingDesignation)rating.Designation,
                        MinimumAge = rating.MinimumAge,
                        SourceId = rating.SourceId
                    }).ToArray()
                }).ToListAsync(ct);

            var keys = metadata.Select(t => t.Id).ToArray();
            var memberships = await LibrarySourcePlan.ReadMembershipsAsync(context, inputs, keys, ct);
            var published = await proposed.ReadPublishedMembersAsync(context, keys, ct, baseline);
            var genres = await LibrarySourcePlan.ReadRuleGenresAsync(context,
                proposed.UsesCatalogGenre(draft) || baseline?.UsesCatalogGenre(saved) == true, keys, ct);
            // Close the metadata reader before issuing game queries on the same snapshot.
            // Only prepare policy decisions and candidates for one bounded batch at a time.
            for (int offset = 0; offset < metadata.Count; offset += titleBatchSize)
            {
                ct.ThrowIfCancellationRequested();
                var batch = new PreviewTitle[Math.Min(titleBatchSize, metadata.Count - offset)];
                for (int i = 0; i < batch.Length; i++)
                {
                    var title = metadata[offset + i];
                    var facts = new TitleCandidates(title.Id, title.PlatformId, title.Genre, title.Ratings, [], title.IsTracked)
                    {
                        HasLocalPayload = title.HasLocalPayload,
                        CatalogGenre = genres.GetValueOrDefault(title.Id),
                        CollectionIds = memberships.GetValueOrDefault(title.Id) ?? [],
                        PublishedLibraryIds = published.GetValueOrDefault(title.Id) ?? []
                    };
                    var savedFacts = baseline?.Apply(facts, metadataOnly: true);
                    var draftFacts = ReferenceEquals(baseline, proposed) && change is null ? savedFacts!
                        : proposed.Apply(ChangeMembership(facts, change), metadataOnly: true);
                    string? draftBlock = MaterializedLibraryProjectionBuilder.GetTitleBlockReason(draftFacts, draft);
                    batch[i] = new PreviewTitle(title.Name, facts, title.SourceDatIds ?? [],
                        savedFacts is null ? "OutsideSourceLibrary" : baseline!.NeedsFullEvaluation ? null : MaterializedLibraryProjectionBuilder.GetTitleBlockReason(savedFacts, saved),
                        draftBlock, proposed.NeedsReleases(draftFacts, draft, draftBlock, countSelection: false));
                }
                yield return batch;
            }

            if (metadata.Count < windowSize)
                yield break;
            lastTitleId = metadata[^1].Id;
        }
    }

    private static TitleCandidates ChangeMembership(TitleCandidates facts, CollectionChange? change) =>
        change is null ? facts : facts with
        {
            CollectionIds = change.Adding
                ? facts.CollectionIds.Union([change.CollectionId]).ToArray()
                : facts.CollectionIds.Where(id => id != change.CollectionId).ToArray()
        };

    private readonly record struct PreviewTitle(string Name, TitleCandidates Metadata, int[] SourceDatIds,
        string? SavedBlock, string? DraftBlock, bool CheckDraftReleases)
    {
        public int Id => Metadata.TitleId;
    }
}
