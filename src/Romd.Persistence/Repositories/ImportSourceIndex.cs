using System.Data;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Hashing;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed class ImportSourceIndex(RomdDbContext db) : IImportSourceIndex
{
    /// <summary>Sources per statement.</summary>
    public const int BatchSize = 500;

    /// <summary>
    ///     Total old and new member rows per write. A source with more rows than this is written alone,
    ///     because its rows change together.
    /// </summary>
    public const int MaxMembersPerBatch = 5000;

    public async Task<IReadOnlyDictionary<string, ImportSourceMatch>> FindUnchangedAsync(
        IReadOnlyCollection<ImportSourceProbe> sources, CancellationToken ct)
    {
        var keyed = Keyed(sources, source => source.AbsolutePath);
        var matches = new Dictionary<string, ImportSourceMatch>(StringComparer.Ordinal);
        foreach (var batch in keyed.Chunk(BatchSize))
        {
            var keys = batch.Select(source => source.Key).ToArray();
            // One statement reads each entry with its member rows, so the count below sees one snapshot;
            // that is why a batch is bounded by sources and not by the rows they recorded. Both tables are
            // filtered by the same keys, so each is read through its path-key index. An entry whose ROMs
            // are all gone has no row here and cannot match.
            var rows = await (
                from entry in db.Set<ImportSourceEntryEntity>().Where(entry => keys.Contains(entry.PathKey))
                join member in db.Set<ImportSourceEntryRomEntity>().Where(member => keys.Contains(member.PathKey))
                    on entry.PathKey equals member.PathKey
                select new
                {
                    entry.PathKey,
                    entry.SizeBytes,
                    entry.LastWriteTicks,
                    entry.Device,
                    entry.Inode,
                    entry.ChangeTimeNanoseconds,
                    entry.MemberCount,
                    entry.TrackingApplied,
                    entry.JobId,
                    member.MemberIndex,
                    member.MemberPath,
                    member.RomId
                }).ToListAsync(ct);
            var entries = rows.GroupBy(row => row.PathKey).ToDictionary(
                recorded => recorded.Key,
                recorded => (Entry: recorded.First(), Members: recorded.OrderBy(row => row.MemberIndex)
                    .Select(row => new ImportSourceMember(row.MemberPath, row.RomId)).ToArray()));

            foreach (var (key, source) in batch)
            {
                var fingerprint = source.Fingerprint;
                if (entries.TryGetValue(key, out var indexed)
                    && indexed.Entry.SizeBytes == fingerprint.SizeBytes
                    && indexed.Entry.LastWriteTicks == fingerprint.LastWriteTimeUtc.Ticks
                    && indexed.Entry.Device == StoredFileIdentity(fingerprint.Device)
                    && indexed.Entry.Inode == StoredFileIdentity(fingerprint.Inode)
                    && indexed.Entry.ChangeTimeNanoseconds == fingerprint.ChangeTimeNanoseconds
                    // A deleted ROM takes its rows with it, so fewer rows than the count means a recorded ROM is gone.
                    && indexed.Members.Length == indexed.Entry.MemberCount)
                    matches.Add(source.AbsolutePath, new(indexed.Members, indexed.Entry.TrackingApplied, indexed.Entry.JobId));
            }
        }

        return matches;
    }

    public async Task RecordAsync(Guid jobId, IReadOnlyCollection<ImportSourceRecord> sources, CancellationToken ct)
    {
        // Each batch commits on its own, and its later statements must see what another import committed
        // while the first one waited for it. A caller's transaction could give neither.
        if (db.Database.CurrentTransaction is not null)
            throw new InvalidOperationException("Recording import sources requires its own transactions.");
        // Every source is checked before the first batch is written.
        var recorded = Keyed(sources, source => source.AbsolutePath)
            .Select(source => (source.Key, Source: source.Value, Members: OrderedMembers(source.Value)))
            .ToArray();
        var batches = new Stack<(Sha256 Key, ImportSourceRecord Source, ImportSourceMember[] Members)[]>(WriteBatches(recorded).Reverse());
        while (batches.TryPop(out var batch))
        {
            var members = batch.SelectMany(source => source.Members.Select((member, index) => (source.Key, Index: index, Member: member)))
                .ToArray();
            var keys = batch.Select(source => source.Key.ToArray()).ToArray();
            var relativePaths = batch.Select(source => source.Source.RelativePath).ToArray();
            var sizes = batch.Select(source => source.Source.Fingerprint.SizeBytes).ToArray();
            var lastWrites = batch.Select(source => source.Source.Fingerprint.LastWriteTimeUtc.Ticks).ToArray();
            var devices = batch.Select(source => StoredFileIdentity(source.Source.Fingerprint.Device)).ToArray();
            var inodes = batch.Select(source => StoredFileIdentity(source.Source.Fingerprint.Inode)).ToArray();
            var changeTimes = batch.Select(source => source.Source.Fingerprint.ChangeTimeNanoseconds).ToArray();
            var memberCounts = batch.Select(source => source.Members.Length).ToArray();
            var tracking = batch.Select(source => source.Source.TrackingApplied).ToArray();
            var memberKeys = members.Select(member => member.Key.ToArray()).ToArray();
            var memberIndexes = members.Select(member => member.Index).ToArray();
            var memberPaths = members.Select(member => member.Member.MemberPath).ToArray();
            var memberRomIds = members.Select(member => member.Member.RomId).ToArray();
            var romIds = memberRomIds.Distinct().ToArray();

            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
            // Locks follow one order: entries by key, then ROMs by ID, then member rows. The entry lock makes
            // imports that record one source take turns, so the statements after it see the earlier
            // import's rows and replace them.
            var previous = await db.Database.SqlQuery<PreviousSource>($"""
                INSERT INTO romd."ImportSourceEntries" ("PathKey", "RelativePath", "SizeBytes", "LastWriteTicks", "Device", "Inode",
                    "ChangeTimeNanoseconds", "MemberCount", "TrackingApplied", "JobId")
                SELECT path_key, relative_path, size_bytes, last_write_ticks, device, inode, change_time, member_count,
                    tracking_applied, {jobId}
                FROM unnest({keys}, {relativePaths}, {sizes}, {lastWrites}, {devices}, {inodes}, {changeTimes}, {memberCounts}, {tracking})
                    AS source(path_key, relative_path, size_bytes, last_write_ticks, device, inode, change_time, member_count, tracking_applied)
                ORDER BY path_key
                ON CONFLICT ("PathKey") DO UPDATE SET
                    "RelativePath" = EXCLUDED."RelativePath", "SizeBytes" = EXCLUDED."SizeBytes",
                    "LastWriteTicks" = EXCLUDED."LastWriteTicks", "Device" = EXCLUDED."Device", "Inode" = EXCLUDED."Inode",
                    "ChangeTimeNanoseconds" = EXCLUDED."ChangeTimeNanoseconds", "MemberCount" = EXCLUDED."MemberCount",
                    "TrackingApplied" = EXCLUDED."TrackingApplied", "JobId" = EXCLUDED."JobId"
                RETURNING new."PathKey", COALESCE(old."MemberCount", 0) AS "MemberCount",
                    old."TrackingApplied" IS TRUE AND NOT new."TrackingApplied"
                        AND (old."SizeBytes", old."LastWriteTicks", old."Device", old."Inode", old."ChangeTimeNanoseconds", old."MemberCount")
                          = (new."SizeBytes", new."LastWriteTicks", new."Device", new."Inode", new."ChangeTimeNanoseconds", new."MemberCount")
                        AS "CanCarryTracking"
                """).ToArrayAsync(ct);
            if (batch.Length > 1 && previous.Sum(source => (long)source.MemberCount) + members.LongLength > MaxMembersPerBatch)
            {
                // The locked upsert sees any concurrent writer's latest count. Roll it back before
                // retrying smaller batches, without locking or expanding any old member rows.
                int middle = batch.Length / 2;
                batches.Push(batch[middle..]);
                batches.Push(batch[..middle]);
                continue;
            }
            // Protect both old and new members before touching their rows, since a delete can cascade.
            // A bulk delete can lock ROMs in a different order. If a required lock is busy, dispose the
            // transaction to roll back this cache batch and release any locks taken before the conflict.
            try
            {
                await db.Database.ExecuteSqlInterpolatedAsync($"""
                    SELECT 1 FROM romd."Roms"
                    WHERE "Id" = ANY (ARRAY(SELECT "RomId" FROM romd."ImportSourceEntryRoms" WHERE "PathKey" = ANY({keys})) || {romIds})
                    ORDER BY "Id" FOR KEY SHARE NOWAIT
                    """, ct);
            }
            catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.LockNotAvailable)
            {
                ct.ThrowIfCancellationRequested();
                continue;
            }
            var trackingCandidates = previous.Where(source => source.CanCarryTracking).Select(source => source.PathKey).ToArray();
            if (trackingCandidates.Length > 0)
            {
                // Both archive maps count and compare their exact indexed paths and live ROM IDs under
                // the same locks that protect replacement. A restrictive replay retains this evidence.
                await db.Database.ExecuteSqlInterpolatedAsync($"""
                    WITH matching AS (
                        SELECT incoming.path_key
                        FROM unnest({memberKeys}, {memberIndexes}, {memberPaths}, {memberRomIds})
                            AS incoming(path_key, member_index, member_path, rom_id)
                        LEFT JOIN romd."ImportSourceEntryRoms" AS existing
                            ON existing."PathKey" = incoming.path_key AND existing."MemberIndex" = incoming.member_index
                        WHERE incoming.path_key = ANY({trackingCandidates})
                        GROUP BY incoming.path_key
                        HAVING bool_and(existing."MemberPath" COLLATE "C" IS NOT DISTINCT FROM incoming.member_path
                            AND existing."RomId" IS NOT DISTINCT FROM incoming.rom_id)
                    )
                    UPDATE romd."ImportSourceEntries" AS entry SET "TrackingApplied" = TRUE
                    FROM matching WHERE entry."PathKey" = matching.path_key
                        AND entry."MemberCount" = (SELECT count(*) FROM romd."ImportSourceEntryRoms" AS member
                            WHERE member."PathKey" = matching.path_key)
                    """, ct);
            }
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                DELETE FROM romd."ImportSourceEntryRoms" WHERE "PathKey" = ANY({keys})
                """, ct);
            // A member whose ROM was deleted first is left out, and its entry then has fewer rows than its count.
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO romd."ImportSourceEntryRoms" ("PathKey", "MemberIndex", "MemberPath", "RomId")
                SELECT member.path_key, member.member_index, member.member_path, member.rom_id
                FROM unnest({memberKeys}, {memberIndexes}, {memberPaths}, {memberRomIds})
                    AS member(path_key, member_index, member_path, rom_id)
                JOIN romd."Roms" AS rom ON rom."Id" = member.rom_id
                """, ct);
            await transaction.CommitAsync(ct);
        }
    }

    private sealed record PreviousSource(byte[] PathKey, int MemberCount, bool CanCarryTracking);

    // A path has one key, so a repeated source is a caller error: a lookup could not say which probe
    // matched, and an upsert cannot write one row twice in a statement.
    private static (Sha256 Key, T Value)[] Keyed<T>(IReadOnlyCollection<T> sources, Func<T, string> absolutePath)
    {
        var keyed = sources.Select(source => (Key: ImportSourcePathKey.Of(absolutePath(source)).Value, Value: source)).ToArray();
        if (keyed.DistinctBy(source => source.Key).Count() != keyed.Length)
            throw new ArgumentException("Each import source may appear once.", nameof(sources));
        return keyed;
    }

    // A member's position in this order is its row key, so recording the same members again writes the same rows.
    private static ImportSourceMember[] OrderedMembers(ImportSourceRecord source)
    {
        var members = source.Members.OrderBy(member => member.MemberPath, StringComparer.Ordinal).ToArray();
        if (members.Length == 0)
            throw new ArgumentException($"The import source '{source.RelativePath}' produced no ROM.", nameof(source));
        if (members.Zip(members.Skip(1)).Any(pair => pair.First.MemberPath == pair.Second.MemberPath))
            throw new ArgumentException($"The import source '{source.RelativePath}' names one member twice.", nameof(source));
        return members;
    }

    private static IEnumerable<(Sha256 Key, ImportSourceRecord Source, ImportSourceMember[] Members)[]> WriteBatches(
        (Sha256 Key, ImportSourceRecord Source, ImportSourceMember[] Members)[] sources)
    {
        var batch = new List<(Sha256 Key, ImportSourceRecord Source, ImportSourceMember[] Members)>(BatchSize);
        int members = 0;
        foreach (var source in sources)
        {
            if (batch.Count == BatchSize || (batch.Count > 0 && members + source.Members.Length > MaxMembersPerBatch))
            {
                yield return batch.ToArray();
                batch.Clear();
                members = 0;
            }

            batch.Add(source);
            members += source.Members.Length;
        }

        if (batch.Count > 0)
            yield return batch.ToArray();
    }

    // PostgreSQL bigint stores the unsigned device and inode numbers' bits as signed integers.
    private static long StoredFileIdentity(ulong value) => unchecked((long)value);
}
