using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Hashing;
using Romd.Persistence.Queries;
using Romd.Persistence;
using Romd.Persistence.Entities;

namespace Romd.Infrastructure.Catalog;

public sealed class RomCatalogOwnershipReader(RomdDbContext context) :
    IRomCatalogMatchReader,
    IImportSourceCatalogMatchReader,
    IRomOwnershipImpactReader,
    IRomPayloadAssertionImpactReader
{
    public async Task<RomCatalogMatch> ReadAsync(
        Sha1 sha1,
        CancellationToken cancellationToken = default)
    {
        var titleIds = await GetTitleIdsBySha1Async(sha1, cancellationToken);
        var titlePlatformIds = titleIds.Count == 0
            ? []
            : await GetTitlePlatformIdsBySha1Async(sha1, cancellationToken);
        var biosPlatformIds = await GetBiosPlatformIdsBySha1Async(sha1, cancellationToken);

        return new RomCatalogMatch(titleIds, titlePlatformIds, biosPlatformIds);
    }

    async Task<IReadOnlySet<Sha1>> IImportSourceCatalogMatchReader.ReadIdentifiedAsync(
        IReadOnlyCollection<Sha1> hashes, CancellationToken ct)
    {
        var identified = new HashSet<Sha1>();
        foreach (var batch in hashes.Distinct().Select(hash => (Sha1?)hash).Chunk(500))
        {
            var datRoms = context.DatRoms.Where(rom => rom.Sha1 != null && batch.Contains(rom.Sha1));
            var inCatalog = TitleMatches(datRoms).Select(match => match.Sha1)
                .Union(BiosMatches(datRoms).Select(match => match.Sha1));
            identified.UnionWith((await inCatalog.ToListAsync(ct)).Select(hash => hash!.Value));
        }
        return identified;
    }

    async Task<IReadOnlyDictionary<Sha1, IReadOnlyList<int>>> IImportSourceCatalogMatchReader.ReadCurrentMatchesAsync(
        IReadOnlyCollection<Sha1> hashes, CancellationToken ct)
    {
        var matches = new Dictionary<Sha1, IReadOnlyList<int>>();
        foreach (var batch in hashes.Distinct().Select(hash => (Sha1?)hash).Chunk(500))
        {
            var datRoms = context.DatRoms.Where(rom => rom.Sha1 != null && batch.Contains(rom.Sha1));
            var candidates = TitleMatches(datRoms).Select(match => new { match.Sha1, TitleId = (int?)match.TitleId })
                .Union(BiosMatches(datRoms).Select(match => new { match.Sha1, TitleId = (int?)null }));
            foreach (var group in (await candidates.ToListAsync(ct)).GroupBy(match => match.Sha1!.Value))
                matches.Add(group.Key, group.Where(match => match.TitleId.HasValue).Select(match => match.TitleId!.Value).ToArray());
        }
        return matches;
    }

    public async Task<IReadOnlyList<int>> ReadTitlePlatformIdsAsync(
        int romFileId,
        CancellationToken cancellationToken = default)
    {
        return await GetTitlePlatformIdQuery(context.DatRoms.Where(rom => rom.RomFileId == romFileId))
            .ToListAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<int>> ReadSourceEntryIdsByRomFileIdAsync(
        int romFileId,
        CancellationToken cancellationToken = default)
    {
        return await context.DatRoms
            .AsNoTracking()
            .Where(rom => rom.RomFileId == romFileId)
            .Join(
                context.DatGames,
                rom => rom.DatGameId,
                game => game.Id,
                (_, game) => game.SourceEntryId)
            .Distinct()
            .ToListAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<int>> ReadSourceEntryIdsBySha1Async(
        Sha1 sha1,
        CancellationToken cancellationToken = default)
    {
        return await context.DatRoms
            .AsNoTracking()
            .Where(rom => rom.Sha1 == sha1)
            .Join(
                context.DatGames,
                rom => rom.DatGameId,
                game => game.Id,
                (_, game) => game.SourceEntryId)
            .Distinct()
            .ToListAsync(cancellationToken);
    }

    private async Task<IReadOnlyList<int>> GetTitleIdsBySha1Async(
        Sha1 sha1,
        CancellationToken cancellationToken)
    {
        return await TitleMatches(context.DatRoms.Where(rom => rom.Sha1 == sha1))
            .Select(match => match.TitleId).Distinct().ToListAsync(cancellationToken);
    }

    private IQueryable<TitleMatch> TitleMatches(IQueryable<DatRomEntity> datRoms) =>
        from rom in datRoms.AsNoTracking()
        join game in context.DatGames on rom.DatGameId equals game.Id
        join link in context.EffectiveTitleSourceLinks() on game.SourceEntryId equals link.SourceEntryId
        select new TitleMatch { Sha1 = rom.Sha1, TitleId = link.TitleId };

    private async Task<IReadOnlyList<int>> GetTitlePlatformIdsBySha1Async(
        Sha1 sha1,
        CancellationToken cancellationToken)
    {
        return await GetTitlePlatformIdQuery(context.DatRoms.Where(rom => rom.Sha1 == sha1))
            .ToListAsync(cancellationToken);
    }

    private async Task<IReadOnlyList<int>> GetBiosPlatformIdsBySha1Async(
        Sha1 sha1,
        CancellationToken cancellationToken) =>
        await BiosMatches(context.DatRoms.Where(rom => rom.Sha1 == sha1)).Select(match => match.PlatformId)
            .Distinct().ToListAsync(cancellationToken);

    // BIOS matching honors source status through the game's entry.
    private IQueryable<BiosMatch> BiosMatches(IQueryable<DatRomEntity> datRoms) =>
        from rom in datRoms.AsNoTracking()
        join game in context.DatGames.AsNoTracking() on rom.DatGameId equals game.Id
        join entry in context.EffectiveSourceEntries() on game.SourceEntryId equals entry.Id
        join mapping in context.BiosGameMappings.AsNoTracking() on rom.DatGameId equals mapping.DatGameId
        join bios in context.Bios.AsNoTracking() on mapping.BiosId equals bios.Id
        select new BiosMatch { Sha1 = rom.Sha1, PlatformId = bios.PlatformId };

    private sealed class TitleMatch
    {
        public Sha1? Sha1 { get; init; }
        public int TitleId { get; init; }
    }

    private sealed class BiosMatch
    {
        public Sha1? Sha1 { get; init; }
        public int PlatformId { get; init; }
    }

    private IQueryable<int> GetTitlePlatformIdQuery(IQueryable<DatRomEntity> datRoms)
    {
        return datRoms
            .AsNoTracking()
            .Join(
                context.DatGames,
                rom => rom.DatGameId,
                game => game.Id,
                (_, game) => game.SourceEntryId)
            .Join(
                context.EffectiveTitleSourceLinks(),
                sourceEntryId => sourceEntryId,
                link => link.SourceEntryId,
                (_, link) => link.TitleId)
            .Join(
                context.Titles,
                titleId => titleId,
                title => title.Id,
                (_, title) => title.PlatformId)
            .Distinct();
    }
}
