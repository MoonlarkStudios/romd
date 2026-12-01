using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Hashing;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed class ImportSourceIndex(RomdDbContext db) : IImportSourceIndex
{
    /// <summary>Sources per statement.</summary>
    public const int BatchSize = 500;

    public async Task<IReadOnlyDictionary<string, ImportSourceMatch>> FindUnchangedAsync(
        IReadOnlyCollection<ImportSourceProbe> sources, CancellationToken ct)
    {
        var keyed = Keyed(sources, source => source.AbsolutePath);
        var matches = new Dictionary<string, ImportSourceMatch>(StringComparer.Ordinal);
        foreach (var batch in keyed.Chunk(BatchSize))
        {
            var keys = batch.Select(source => source.Key).ToArray();
            // One statement reads each entry with its ROM rows, so the count below sees one snapshot. Both
            // tables are filtered by the same keys, so each is read through its path-key index. An entry
            // whose ROMs are all gone has no row here and cannot match.
            var rows = await (
                from entry in db.Set<ImportSourceEntryEntity>().Where(entry => keys.Contains(entry.PathKey))
                join rom in db.Set<ImportSourceEntryRomEntity>().Where(rom => keys.Contains(rom.PathKey))
                    on entry.PathKey equals rom.PathKey
                select new
                {
                    entry.PathKey,
                    entry.SizeBytes,
                    entry.LastWriteTicks,
                    entry.Inode,
                    entry.ChangeTimeNanoseconds,
                    entry.RomCount,
                    entry.TrackingApplied,
                    entry.JobId,
                    rom.RomId
                }).ToListAsync(ct);
            var entries = rows.GroupBy(row => row.PathKey).ToDictionary(
                produced => produced.Key,
                produced => (Entry: produced.First(), RomIds: produced.Select(row => row.RomId).Order().ToArray()));

            foreach (var (key, source) in batch)
            {
                var fingerprint = source.Fingerprint;
                if (entries.TryGetValue(key, out var indexed)
                    && indexed.Entry.SizeBytes == fingerprint.SizeBytes
                    && indexed.Entry.LastWriteTicks == fingerprint.LastWriteTimeUtc.Ticks
                    && indexed.Entry.Inode == StoredInode(fingerprint.Inode)
                    && indexed.Entry.ChangeTimeNanoseconds == fingerprint.ChangeTimeNanoseconds
                    // A deleted ROM takes its row with it, so fewer rows than the count means a recorded ROM is gone.
                    && indexed.RomIds.Length == indexed.Entry.RomCount)
                    matches.Add(source.AbsolutePath, new(indexed.RomIds, indexed.Entry.TrackingApplied, indexed.Entry.JobId));
            }
        }

        return matches;
    }

    public async Task RecordAsync(Guid jobId, IReadOnlyCollection<ImportSourceRecord> sources, CancellationToken ct)
    {
        // Every source is checked before the first batch is written.
        var recorded = Keyed(sources, source => source.AbsolutePath)
            .Select(source => (source.Key, Source: source.Value, RomIds: ProducedRomIds(source.Value)))
            .ToArray();
        foreach (var batch in recorded.Chunk(BatchSize))
        {
            var roms = batch.SelectMany(source => source.RomIds.Select(romId => (source.Key, RomId: romId))).ToArray();
            var keys = batch.Select(source => source.Key.ToArray()).ToArray();
            var relativePaths = batch.Select(source => source.Source.RelativePath).ToArray();
            var sizes = batch.Select(source => source.Source.Fingerprint.SizeBytes).ToArray();
            var lastWrites = batch.Select(source => source.Source.Fingerprint.LastWriteTimeUtc.Ticks).ToArray();
            var inodes = batch.Select(source => StoredInode(source.Source.Fingerprint.Inode)).ToArray();
            var changeTimes = batch.Select(source => source.Source.Fingerprint.ChangeTimeNanoseconds).ToArray();
            var romCounts = batch.Select(source => source.RomIds.Length).ToArray();
            var tracking = batch.Select(source => source.Source.TrackingApplied).ToArray();
            var romKeys = roms.Select(rom => rom.Key.ToArray()).ToArray();
            var romIds = roms.Select(rom => rom.RomId).ToArray();

            // One statement per batch, so an entry and its ROM rows change together. The two ROM changes
            // touch different rows: rows this import no longer produced are deleted, and rows it produced
            // are inserted unless they are already there. The key-share lock keeps each ROM from being
            // deleted until the statement's transaction ends; a ROM deleted first is left out, and its
            // entry then has fewer rows than its count.
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                WITH source AS (
                    SELECT * FROM unnest({keys}, {relativePaths}, {sizes}, {lastWrites}, {inodes}, {changeTimes}, {romCounts}, {tracking})
                        AS source(path_key, relative_path, size_bytes, last_write_ticks, inode, change_time, rom_count, tracking_applied)
                ), produced AS (
                    SELECT * FROM unnest({romKeys}, {romIds}) AS produced(path_key, rom_id)
                ), entry AS (
                    INSERT INTO romd."ImportSourceEntries" ("PathKey", "RelativePath", "SizeBytes", "LastWriteTicks", "Inode",
                        "ChangeTimeNanoseconds", "RomCount", "TrackingApplied", "JobId")
                    SELECT path_key, relative_path, size_bytes, last_write_ticks, inode, change_time, rom_count,
                        tracking_applied, {jobId}
                    FROM source
                    ON CONFLICT ("PathKey") DO UPDATE SET
                        "RelativePath" = EXCLUDED."RelativePath", "SizeBytes" = EXCLUDED."SizeBytes",
                        "LastWriteTicks" = EXCLUDED."LastWriteTicks", "Inode" = EXCLUDED."Inode",
                        "ChangeTimeNanoseconds" = EXCLUDED."ChangeTimeNanoseconds", "RomCount" = EXCLUDED."RomCount",
                        "TrackingApplied" = EXCLUDED."TrackingApplied", "JobId" = EXCLUDED."JobId"
                ), stale AS (
                    DELETE FROM romd."ImportSourceEntryRoms" AS existing
                    USING source
                    WHERE existing."PathKey" = source.path_key
                        AND NOT EXISTS (
                            SELECT 1 FROM produced
                            WHERE produced.path_key = existing."PathKey" AND produced.rom_id = existing."RomId")
                )
                INSERT INTO romd."ImportSourceEntryRoms" ("PathKey", "RomId")
                (SELECT produced.path_key, produced.rom_id
                    FROM produced
                    JOIN romd."Roms" AS rom ON rom."Id" = produced.rom_id
                    FOR KEY SHARE OF rom)
                ON CONFLICT DO NOTHING
                """, ct);
        }
    }

    // Two spellings of one path share a key. A lookup could not say which probe matched, and an upsert
    // cannot write one row twice in a statement, so a repeated source is a caller error.
    private static (Sha256 Key, T Value)[] Keyed<T>(IReadOnlyCollection<T> sources, Func<T, string> absolutePath)
    {
        var keyed = sources.Select(source => (Key: ImportSourcePathKey.Of(absolutePath(source)).Value, Value: source)).ToArray();
        if (keyed.DistinctBy(source => source.Key).Count() != keyed.Length)
            throw new ArgumentException("Each import source may appear once.", nameof(sources));
        return keyed;
    }

    private static int[] ProducedRomIds(ImportSourceRecord source)
    {
        int[] romIds = source.RomIds.Distinct().ToArray();
        return romIds.Length > 0
            ? romIds
            : throw new ArgumentException($"The import source '{source.RelativePath}' produced no ROM.", nameof(source));
    }

    // PostgreSQL has no unsigned 64-bit integer; the inode's bits are stored and compared as a signed one.
    private static long StoredInode(ulong inode) => unchecked((long)inode);
}
