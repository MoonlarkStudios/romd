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

    public LibraryDraftEvaluator(RomdDbContext context, ILibraryRepository libraries,
        ILibraryCandidateReader dataProvider, ICatalogProjectionService catalog)
        : this(context, libraries, dataProvider, catalog, DefaultTitleBatchSize) { }

    // The harness compares bounded scopes without exposing a runtime policy/configuration knob.
    internal LibraryDraftEvaluator(RomdDbContext context, ILibraryRepository libraries,
        ILibraryCandidateReader dataProvider, ICatalogProjectionService catalog, int titleBatchSize)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(titleBatchSize);
        this.context = context;
        this.libraries = libraries;
        this.dataProvider = dataProvider;
        this.catalog = catalog;
        this.titleBatchSize = titleBatchSize;
    }

    public async Task<ErrorOr<LibraryTitleVisibility>> GetTitleVisibilityAsync(int libraryId, int titleId, CancellationToken ct)
    {
        var library = await libraries.GetByIdAsync(libraryId, ct);
        if (library is null)
            return LibraryErrors.NotFound();
        if (!library.HasValidConfiguration)
            return Error.Conflict("Libraries.InvalidBaseline", "Repair the saved library rules before inspecting game visibility.");

        var title = await context.Titles.AsNoTracking().Where(title => title.Id == titleId)
            .Select(title => new EvaluationTitle(title.Id, title.Name, title.PlatformId, title.Genre,
                context.TrackedTitles.Any(tracked => tracked.TitleId == title.Id)))
            .SingleOrDefaultAsync(ct);
        if (title is null)
            return CatalogErrors.TitleNotFound();
        if ((await catalog.GetPlatformIdsNeedingRebuildAsync(ct)).Contains(title.PlatformId))
            return Error.Conflict("Libraries.CatalogUpdating", "This system's catalog is updating. Try inspecting again when it finishes.");

        var loaded = await dataProvider.GetCandidatesAsync(ReadScope([titleId]), ct);
        var candidate = loaded.SingleOrDefault();
        if (candidate is null)
        {
            var ratings = await context.TitleContentRatings.AsNoTracking()
                .Where(rating => rating.TitleId == titleId).ToListAsync(ct);
            candidate = new(titleId, title.PlatformId, title.Genre, ratings.Select(rating => rating.ToDomain()).ToArray(),
                [], title.IsTracked);
        }

        var configuration = library.Configuration;
        candidate = (await context.WithSourceMembershipAsync([candidate], configuration.SourceLibraryId, ct)).Single();
        var projected = MaterializedLibraryProjectionBuilder.Build(libraryId, [candidate], configuration).Titles.SingleOrDefault();
        var basis = ContentRatingPolicyEvaluator.Evaluate(configuration.ContentRatingPolicy, candidate.ContentRatings).Basis;
        var isPublished = await context.MaterializedLibraryTitles.AsNoTracking()
            .AnyAsync(item => item.LibraryId == libraryId && item.TitleId == titleId && item.IsOwned, ct);
        return new LibraryTitleVisibility(IdCoder.Encode(titleId), title.Name, library.LastMaterializedAt is not null,
            isPublished, library.NeedsRefresh, projected is not null, projected?.IsOwned ?? false,
            projected is null ? MaterializedLibraryProjectionBuilder.GetExclusionReason(candidate, configuration) : null,
            basis?.Board.ToString(), basis?.Code, basis?.MinimumAge);
    }

    private static LibraryConfiguration ReadScope(IReadOnlyList<int> titleIds) => new()
    {
        IncludeUntrackedTitles = true,
        TitleSelectionMode = Romd.Domain.Libraries.LibraryTitleSelectionMode.IncludeOnly,
        IncludeTitleIds = titleIds
    };

    public async Task<ErrorOr<LibraryEvaluation>> EvaluateAsync(int libraryId,
        LibraryConfiguration configuration, string view, string? search, int afterId, CancellationToken ct, string? cursor = null, int limit = 48)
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
        long? sourceGeneration = configuration.SourceLibraryId is int sourceId
            ? await context.PublishedLibraries().Where(l => l.Id == sourceId)
                .Select(l => (long?)l.MaterializationGeneration).SingleOrDefaultAsync(ct)
            : null;
        string fingerprint = KeysetCursor.Fingerprint("admin.library.configuration.preview", libraryId,
            library.MaterializationRevision, configuration, sourceGeneration, view, search?.Trim().ToLowerInvariant(), "id:asc");
        var decoded = KeysetCursor.Decode<IntegerPosition>(cursor, fingerprint, p => p.IsValid);
        if (decoded.IsError)
            return FieldErrors.Validation("Libraries.InvalidCursor", "The cursor is invalid for this configuration preview.", "cursor");
        afterId = decoded.Value?.Id ?? afterId;
        if (!library.HasValidConfiguration)
            return Error.Conflict("Libraries.InvalidBaseline", "Repair the saved library rules before comparing changes.");
        if (configuration.SourceLibraryId is int proposedSource &&
            !await libraries.CanUseSourceAsync(libraryId, proposedSource, ct))
            return LibraryErrors.SourceUnavailable();
        if (await libraries.ValidateConfigurationReferencesAsync(configuration, ct, libraryId) is not null)
            return LibraryErrors.InvalidConfiguration();
        var dirtyPlatforms = await catalog.GetPlatformIdsNeedingRebuildAsync(ct);
        // Exclusion inspection spans the whole catalog, so do not serve partial explanations.
        if (dirtyPlatforms.Count > 0)
            return Error.Conflict("Libraries.CatalogUpdating", "The catalog is updating. Try evaluating again when it finishes.");

        var evaluatedAt = DateTimeOffset.UtcNow;
        int savedCount = 0, matchingCount = 0, addedCount = 0, removedCount = 0;
        var removalReasons = new Dictionary<string, int>(StringComparer.Ordinal);
        var filtered = new List<(TitleCandidates Title, string Name, bool WasEligible, string? Reason)>(limit);
        bool hasNextPage = false;
        string? term = search?.Trim();
        // When both rules allow missing games, only the displayed eligible titles
        // need ROM ownership. Counts depend on active DAT sources alone.
        bool deferOwnership = library.Configuration.ShowMissingGames && configuration.ShowMissingGames;
        var projected = new Dictionary<int, MaterializedLibraryTitle>();

        // Exact counts need both policies for every title. Only eligible rows on the
        // requested page need a full projection for ownership and playability.
        await foreach (var batch in ReadPreviewBatchesAsync(library.Configuration, configuration, deferOwnership, ct))
        {
            // A title blocked by both policies needs no game lookup, even in the
            // excluded view. Its rating and the first applicable reason are already known.
            var gameIds = deferOwnership ? [] : batch
                .Where(row => row.SavedBlock is null || row.DraftBlock is null)
                .Select(row => row.Id).ToArray();
            var games = gameIds.Length == 0 ? null : await dataProvider.GetPreviewGamesAsync(gameIds, ct);

            foreach (var title in batch)
            {
                var releases = games?.GetValueOrDefault(title.Id) ?? [];
                string? ReleaseReason(LibraryConfiguration policy) => deferOwnership
                    ? MaterializedLibraryProjectionBuilder.GetSourceExclusionReason(title.SourceDatIds, policy)
                    : MaterializedLibraryProjectionBuilder.GetReleaseExclusionReason(releases, policy);

                bool wasEligible = title.SavedBlock is null && ReleaseReason(library.Configuration) is null;
                string? reason = title.DraftBlock ?? ReleaseReason(configuration);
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
                    var candidate = title.Metadata with { Candidates = releases };
                    projected.Add(title.Id, MaterializedLibraryProjectionBuilder.Build(libraryId, [candidate], configuration).Titles.Single());
                }
                filtered.Add((title.Metadata, title.Name, wasEligible, reason));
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
                release?.IsPlayable ?? false, r.Reason, basis?.Board.ToString(), basis?.Code, basis?.MinimumAge, detail.Collections);
        }).ToList();
        return new LibraryEvaluation(evaluatedAt, savedCount, matchingCount, addedCount, removedCount,
            removalReasons.Select(reason => new LibraryEvaluationReason(reason.Key, reason.Value))
                .OrderByDescending(reason => reason.Count).ToList(),
            new Page<LibraryEvaluationTitle>
            {
                Items = items,
                HasNextPage = hasNextPage,
                NextCursor = hasNextPage ? KeysetCursor.Encode(new IntegerPosition(filtered[^1].Title.TitleId), fingerprint) : null
            });
    }

    private async IAsyncEnumerable<PreviewTitle[]> ReadPreviewBatchesAsync(
        LibraryConfiguration saved, LibraryConfiguration draft, bool deferOwnership,
        [EnumeratorCancellation] CancellationToken ct)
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

        var savedSource = context.PublishedTitleIds(saved.SourceLibraryId);
        var draftSource = context.PublishedTitleIds(draft.SourceLibraryId);
        while (true)
        {
            // Limit titles before joining their ratings. Keep games separate so multiple
            // boards and multiple sources never multiply each other's rows.
            var metadata = await context.Titles.AsNoTracking().AsSingleQuery()
                .Where(title => title.Id > lastTitleId).OrderBy(title => title.Id)
                .Take(windowSize)
                .Select(title => new
                {
                    title.Id,
                    title.Name,
                    title.PlatformId,
                    title.Genre,
                    InSaved = saved.SourceLibraryId != null && savedSource.Contains(title.Id),
                    InDraft = draft.SourceLibraryId != null && draft.SourceLibraryId != saved.SourceLibraryId &&
                        draftSource.Contains(title.Id),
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

            // Close the metadata reader before issuing game queries on the same snapshot.
            // Only prepare policy decisions and candidates for one bounded batch at a time.
            for (int offset = 0; offset < metadata.Count; offset += titleBatchSize)
            {
                ct.ThrowIfCancellationRequested();
                var batch = new PreviewTitle[Math.Min(titleBatchSize, metadata.Count - offset)];
                for (int i = 0; i < batch.Length; i++)
                {
                    var title = metadata[offset + i];
                    var facts = new TitleCandidates(title.Id, title.PlatformId, title.Genre, title.Ratings, [], title.IsTracked);
                    var savedFacts = title.InSaved ? facts with { PublishedSourceId = saved.SourceLibraryId } : facts;
                    var draftFacts = saved.SourceLibraryId == draft.SourceLibraryId ? savedFacts
                        : title.InDraft ? facts with { PublishedSourceId = draft.SourceLibraryId } : facts;
                    batch[i] = new PreviewTitle(title.Name, draftFacts, title.SourceDatIds ?? [],
                        MaterializedLibraryProjectionBuilder.GetTitleBlockReason(savedFacts, saved),
                        MaterializedLibraryProjectionBuilder.GetTitleBlockReason(draftFacts, draft));
                }
                yield return batch;
            }

            if (metadata.Count < windowSize)
                yield break;
            lastTitleId = metadata[^1].Id;
        }
    }

    private readonly record struct PreviewTitle(string Name, TitleCandidates Metadata, int[] SourceDatIds,
        string? SavedBlock, string? DraftBlock)
    {
        public int Id => Metadata.TitleId;
    }

    private sealed record EvaluationTitle(int Id, string Name, int PlatformId, string? Genre, bool IsTracked);
}
