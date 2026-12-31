using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;
using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Libraries;
using Romd.Persistence.Queries;

namespace Romd.Persistence.Libraries;

public sealed class MaterializationDataProvider(RomdDbContext context) : IMaterializationDataProvider
{
    public async Task<IReadOnlyDictionary<int, IReadOnlyList<GameCandidate>>> GetPreviewGamesAsync(
        IReadOnlyList<int> titleIds,
        CancellationToken ct = default)
    {
        var rows = await (
            from link in context.EffectiveTitleSourceLinks()
            where titleIds.Contains(link.TitleId)
            join game in context.DatGames on link.SourceEntryId equals game.SourceEntryId
            join releaseSource in context.CatalogReleaseSources
                on new { game.SourceEntryId, ProviderClaimKey = game.Id.ToString() }
                equals new { releaseSource.SourceEntryId, releaseSource.ProviderClaimKey }
                into releaseSourceJoin
            from releaseSource in releaseSourceJoin.DefaultIfEmpty()
            select new
            {
                link.TitleId,
                game.Id,
                game.DatFileId,
                game.Revision,
                CatalogReleaseId = (int?)releaseSource.CatalogReleaseId,
                // Keep probes local to each game. PostgreSQL can otherwise hash the
                // entire owned and missing ROM sets again for every preview batch.
                HasOwned = context.DatRoms.Where(rom => rom.DatGameId == game.Id && rom.RomFileId != null)
                    .Select(rom => (int?)rom.DatGameId).FirstOrDefault() != null,
                HasMissing = context.DatRoms.Where(rom => rom.DatGameId == game.Id && rom.RomFileId == null)
                    .Select(rom => (int?)rom.DatGameId).FirstOrDefault() != null
            }).ToListAsync(ct);

        return rows.GroupBy(row => row.TitleId).ToDictionary(
            group => group.Key,
            group => (IReadOnlyList<GameCandidate>)group.Select(row => new GameCandidate(
                row.Id, row.CatalogReleaseId, row.DatFileId, row.Revision,
                row.HasOwned, row.HasOwned && !row.HasMissing, [row.DatFileId], [], [])).ToArray());
    }

    public async Task<IReadOnlyList<TitleCandidates>> GetCandidatesAsync(
        LibraryConfiguration config,
        CancellationToken ct = default) =>
        await ReadCandidatesAsync(null, config, ct) ?? [];

    public Task<IReadOnlyList<TitleCandidates>?> GetSourceCandidatesAsync(
        int libraryId, LibraryConfiguration config, CancellationToken ct) =>
        ReadCandidatesAsync(libraryId, config, ct);

    private async Task<IReadOnlyList<TitleCandidates>?> ReadCandidatesAsync(
        int? libraryId, LibraryConfiguration config, CancellationToken ct)
    {
        var titlesQuery = context.Titles.AsNoTracking().AsQueryable();
        var allowances = config.TitleSelectionMode == LibraryTitleSelectionMode.Builder
            ? config.IncludeTitleIds.ToArray() : [];

        if (!config.IncludeUntrackedTitles && allowances.Length > 0)
            titlesQuery = titlesQuery.Where(t => allowances.Contains(t.Id) || context.TrackedTitles.Any(s => s.TitleId == t.Id));
        else if (!config.IncludeUntrackedTitles)
        {
            // TitleId is unique in TrackedTitles. An explicit early join keeps this selective
            // relation inside PostgreSQL's join search before the child aggregate joins.
            titlesQuery = from tracked in context.TrackedTitles
                          join title in titlesQuery on tracked.TitleId equals title.Id
                          select title;
        }

        if (config.TitleSelectionMode != LibraryTitleSelectionMode.IncludeOnly &&
            config.AllowedPlatformIds.Count > 0)
        {
            var platformIds = config.AllowedPlatformIds.ToList();
            titlesQuery = titlesQuery.Where(t => platformIds.Contains(t.PlatformId) || allowances.Contains(t.Id));
        }

        if (config.CanBoundSelection())
        {
            var selected = LibrarySourcePlan.ExplicitTitles(context, config);
            titlesQuery = titlesQuery.Where(t => selected.Contains(t.Id));
        }
        else if (config.TitleSelectionMode == LibraryTitleSelectionMode.IncludeOnly && !config.HasOpenSelection())
        {
            var titleIds = config.IncludeTitleIds.ToList();
            titlesQuery = titlesQuery.Where(t => titleIds.Contains(t.Id));
        }

        var plan = await LibrarySourcePlan.ResolveAsync(context, libraryId, config, ct);
        if (plan is null)
            return null;
        titlesQuery = plan.Restrict(context, titlesQuery, config);

        // Scope all child aggregates before grouping, so a small tracked library does not
        // aggregate ROM/region/language facts for the entire catalog.
        var candidateGameIds =
            from title in titlesQuery
            join link in context.EffectiveTitleSourceLinks() on title.Id equals link.TitleId
            join game in context.DatGames on link.SourceEntryId equals game.SourceEntryId
            select game.Id;

        var roms = context.DatRoms.AsNoTracking();
        var regions = context.DatGameRegions.AsNoTracking();
        var languages = context.DatGameLanguages.AsNoTracking();
        if (config.SourceLibraryId.HasValue || !config.IncludeUntrackedTitles ||
            config.TitleSelectionMode != LibraryTitleSelectionMode.Rules ||
            config.AllowedPlatformIds.Count > 0)
        {
            roms = roms.Where(r => candidateGameIds.Contains(r.DatGameId));
            regions = regions.Where(r => candidateGameIds.Contains(r.DatGameId));
            languages = languages.Where(l => candidateGameIds.Contains(l.DatGameId));
        }
        // An unrestricted opt-in library benefits from whole-table aggregation; do not
        // repeat the complete catalog join in each aggregate when there is no title scope.
        var romFactsQuery = roms.GroupBy(r => r.DatGameId)
            .Select(g => new
            {
                DatGameId = g.Key,
                TotalRomCount = (int?)g.Count(),
                OwnedRomCount = (int?)g.Count(r => r.RomFileId != null)
            });

        var regionIdsQuery = regions.GroupBy(dr => dr.DatGameId)
            .Select(g => new
            {
                DatGameId = g.Key,
                RegionIdsCsv = string.Join(",", g.Select(dr => dr.RegionId))
            });

        var languageIdsQuery = languages.GroupBy(dl => dl.DatGameId)
            .Select(g => new
            {
                DatGameId = g.Key,
                LanguageIdsCsv = string.Join(",", g.Select(dl => dl.GameLanguageId))
            });

        var candidateRows = await (
                from title in titlesQuery
                join link in context.EffectiveTitleSourceLinks().AsNoTracking()
                    on title.Id equals link.TitleId
                join game in context.DatGames.AsNoTracking()
                    on link.SourceEntryId equals game.SourceEntryId
                join romFacts in romFactsQuery
                    on game.Id equals romFacts.DatGameId into romFactsJoin
                from romFacts in romFactsJoin.DefaultIfEmpty()
                join regionIds in regionIdsQuery
                    on game.Id equals regionIds.DatGameId into regionIdsJoin
                from regionIds in regionIdsJoin.DefaultIfEmpty()
                join languageIds in languageIdsQuery
                    on game.Id equals languageIds.DatGameId into languageIdsJoin
                from languageIds in languageIdsJoin.DefaultIfEmpty()
                join releaseSource in context.CatalogReleaseSources.AsNoTracking()
                    on new { game.SourceEntryId, ProviderClaimKey = game.Id.ToString() }
                    equals new { releaseSource.SourceEntryId, releaseSource.ProviderClaimKey }
                    into releaseSourceJoin
                from releaseSource in releaseSourceJoin.DefaultIfEmpty()
                select new CandidateRow(
                    title.Id,
                    title.PlatformId,
                    title.Genre,
                    title.HasLocalPayload,
                    game.Id,
                    releaseSource != null ? (int?)releaseSource.CatalogReleaseId : null,
                    game.DatFileId,
                    game.Revision,
                    romFacts.OwnedRomCount > 0,
                    romFacts.TotalRomCount > 0 && romFacts.OwnedRomCount == romFacts.TotalRomCount,
                    regionIds.RegionIdsCsv,
                    languageIds.LanguageIdsCsv,
                    context.TrackedTitles.Any(tracked => tracked.TitleId == title.Id)))
            .ToListAsync(ct);

        if (candidateRows.Count == 0)
            return [];

        var candidateTitleIds = candidateRows
            .Select(r => r.TitleId)
            .Distinct()
            .ToList();
        var ratingsByTitleId = await context.TitleContentRatings
            .AsNoTracking()
            .Where(r => candidateTitleIds.Contains(r.TitleId))
            .ToListAsync(ct);
        var ratingsLookup = ratingsByTitleId
            .GroupBy(r => r.TitleId)
            .ToDictionary(
                g => g.Key,
                g => g.Select(r => r.ToDomain()).ToList());

        var memberships = await LibrarySourcePlan.ReadMembershipsAsync(context, plan.CollectionInputs(config),
            candidateTitleIds.ToArray(), ct);
        var members = await plan.ReadPublishedMembersAsync(context, candidateTitleIds.ToArray(), ct);
        var genres = await LibrarySourcePlan.ReadRuleGenresAsync(context, plan.UsesCatalogGenre(config),
            candidateTitleIds.ToArray(), ct);
        var titles = candidateRows
            .GroupBy(r => r.TitleId)
            .Select(g =>
            {
                var first = g.First();

                var candidates = g.Select(r => new GameCandidate(
                    r.DatGameId,
                    r.CatalogReleaseId,
                    r.DatFileId,
                    r.Revision,
                    r.HasOwnedRoms,
                    r.IsComplete,
                    [r.DatFileId],
                    ParseIds(r.RegionIdsCsv),
                    ParseIds(r.LanguageIdsCsv)
                )).ToList();

                var facts = new TitleCandidates(
                    first.TitleId,
                    first.PlatformId,
                    first.Genre,
                    ratingsLookup.GetValueOrDefault(first.TitleId) ?? [],
                    candidates,
                    first.IsTracked)
                {
                    HasLocalPayload = first.HasLocalPayload,
                    CatalogGenre = genres.GetValueOrDefault(first.TitleId),
                    CollectionIds = memberships.GetValueOrDefault(first.TitleId) ?? []
                };
                return plan.Apply(facts with { PublishedLibraryIds = members.GetValueOrDefault(first.TitleId) ?? [] });
            })
            .ToList();
        return titles;
    }

    private static IReadOnlyList<int> ParseIds(string? idsCsv) =>
        string.IsNullOrWhiteSpace(idsCsv)
            ? []
            : idsCsv.Split(',').Select(int.Parse).ToList();

    private sealed record CandidateRow(
        int TitleId,
        int PlatformId,
        string? Genre,
        bool HasLocalPayload,
        int DatGameId,
        int? CatalogReleaseId,
        int DatFileId,
        string? Revision,
        bool HasOwnedRoms,
        bool IsComplete,
        string? RegionIdsCsv,
        string? LanguageIdsCsv,
        bool IsTracked);
}
