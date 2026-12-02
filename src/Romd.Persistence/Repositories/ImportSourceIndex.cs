using System.Data;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Hashing;
using Romd.Domain.Jobs;
using Romd.Persistence.Catalog;

namespace Romd.Persistence.Repositories;

public sealed class ImportSourceIndex(RomdDbContext db) : IImportSourceIndex
{
    /// <summary>Sources per statement.</summary>
    public const int BatchSize = 500;

    private const int MaxLookupMembers = 100_000;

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
        int remainingMembers = MaxLookupMembers;
        foreach (var batch in keyed.Chunk(BatchSize))
        {
            if (remainingMembers == 0)
                break;
            var keys = batch.Select(source => source.Key.ToArray()).ToArray();
            var sizes = batch.Select(source => source.Value.Fingerprint.SizeBytes).ToArray();
            var writes = batch.Select(source => source.Value.Fingerprint.LastWriteTimeUtc.Ticks).ToArray();
            var devices = batch.Select(source => StoredFileIdentity(source.Value.Fingerprint.Device)).ToArray();
            var inodes = batch.Select(source => StoredFileIdentity(source.Value.Fingerprint.Inode)).ToArray();
            var changes = batch.Select(source => source.Value.Fingerprint.ChangeTimeNanoseconds).ToArray();
            var witnesses = batch.Select(source => source.Value.Fingerprint.Witness(source.Value.AbsolutePath).ToArray()).ToArray();
            var requiresTracking = batch.Select(source => source.Value.RequiresTracking).ToArray();
            // Read indexed and pending CD evidence in one snapshot. Promotion moves the latter to the
            // index in one transaction. Either side of that commit must retain the ordinary proof.
            var rows = await db.Database.SqlQuery<MemberRow>($"""
                WITH probes AS MATERIALIZED (
                    SELECT path, size, mtime, device, inode, ctime, witness, requires_tracking,
                        (ordinal - 1)::integer AS "ProbeIndex"
                    FROM unnest({keys}, {sizes}, {writes}, {devices}, {inodes}, {changes}, {witnesses}, {requiresTracking})
                        WITH ORDINALITY AS probe(path, size, mtime, device, inode, ctime, witness, requires_tracking, ordinal)
                ), matched AS MATERIALIZED (
                    SELECT probe."ProbeIndex", entry."PathKey", entry."MemberCount", entry."TrackingApplied", entry."JobId", entry."CdProof"
                    FROM probes probe
                    CROSS JOIN LATERAL (
                        SELECT e."PathKey", e."MemberCount", e."TrackingApplied", e."JobId", e."CdProof"
                        FROM romd."ImportSourceEntries" AS e
                        WHERE e."PathKey" = probe.path AND e."SizeBytes" = probe.size AND e."LastWriteTicks" = probe.mtime
                            AND e."Device" = probe.device AND e."Inode" = probe.inode AND e."ChangeTimeNanoseconds" = probe.ctime
                        OFFSET 0
                    ) AS entry
                ), indexed AS MATERIALIZED (
                    SELECT entry."ProbeIndex", entry."MemberCount", entry."TrackingApplied", entry."JobId", entry."CdProof"::text AS "CdProof",
                        member."MemberIndex", member."MemberPath", member."RomId"
                    FROM matched AS entry
                    CROSS JOIN LATERAL (
                        SELECT m."MemberIndex", m."MemberPath", m."RomId"
                        FROM romd."ImportSourceEntryRoms" AS m WHERE m."PathKey" = entry."PathKey"
                        OFFSET 0
                    ) AS member
                    WHERE (SELECT sum("MemberCount") FROM matched) <= {remainingMembers}
                ), complete_entries AS (
                    SELECT "ProbeIndex", "JobId", ("CdProof" IS NOT NULL) AS compound
                    FROM indexed
                    GROUP BY "ProbeIndex", "JobId", "MemberCount", ("CdProof" IS NOT NULL)
                    HAVING count(*) = "MemberCount"
                )
                SELECT "ProbeIndex", "MemberCount", "TrackingApplied", "JobId", "CdProof", "MemberIndex", "MemberPath", "RomId",
                    NULL::text AS "PendingCd", NULL::boolean AS "PendingArchiveOnly"
                FROM indexed
                UNION ALL
                SELECT probe."ProbeIndex", NULL::integer, NULL::boolean, prior."JobId", NULL::text, NULL::integer, NULL::text,
                    NULL::integer, prior."CdSource"::text, prior."ArchiveOnly"
                FROM probes probe
                LEFT JOIN complete_entries entry ON entry."ProbeIndex" = probe."ProbeIndex"
                CROSS JOIN LATERAL (
                    SELECT recovery."JobId", recovery."CdSource", recovery."ArchiveOnly"
                    FROM romd."ImportSourceCdRecoveries" recovery
                    WHERE (entry."ProbeIndex" IS NULL OR entry.compound) AND recovery."SourceWitness" = probe.witness
                        AND recovery."JobId" IS DISTINCT FROM entry."JobId"
                        AND (NOT probe.requires_tracking OR NOT recovery."ArchiveOnly")
                    ORDER BY recovery."CreatedAt" DESC, recovery."ArchiveOnly"
                    LIMIT 1
                ) AS prior
                """).ToListAsync(ct);
            var indexedRows = rows.Where(row => row.MemberIndex.HasValue).ToLookup(row => row.ProbeIndex);
            var pendingRows = rows.Where(row => row.PendingCd is not null).ToDictionary(row => row.ProbeIndex);
            remainingMembers -= rows.Count - pendingRows.Count;
            for (int index = 0; index < batch.Length; index++)
            {
                ImportSourceMatch? match = null;
                var indexed = indexedRows[index].OrderBy(row => row.MemberIndex).ToArray();
                // A deleted ROM takes its rows with it, so only complete entries supply a match.
                if (indexed is [var first, ..] && indexed.Length == first.MemberCount)
                    match = new(indexed.Select(row => new ImportSourceMember(row.MemberPath!, row.RomId!.Value)).ToArray(),
                        first.TrackingApplied == true, first.JobId)
                    {
                        CdProof = first.CdProof is { } proof ? JsonSerializer.Deserialize<ImportSourceCdProof>(proof) : null
                    };

                if (remainingMembers > 0 && pendingRows.TryGetValue(index, out var pending))
                {
                    var cd = JsonSerializer.Deserialize<ImportSourceCd>(pending.PendingCd!)
                        ?? throw new InvalidDataException("The committed CD source receipt has no proof.");
                    if (cd.Members.Count <= remainingMembers)
                    {
                        var recovery = new ImportSourceCdRecovery(pending.JobId, cd, TrackingApplied: pending.PendingArchiveOnly == false);
                        match = (match ?? new([], TrackingApplied: false, pending.JobId)) with { CdRecovery = recovery };
                        remainingMembers -= cd.Members.Count;
                    }
                }

                if (match is not null)
                    matches.Add(batch[index].Value.AbsolutePath, match);
            }
        }

        return matches;
    }

    public Task<IReadOnlyList<ImportSourceRom>> LockLiveRomsStagedAsync(int[] romIds, CancellationToken ct) =>
        LockLiveRomsStagedAsync(db, romIds, ct);

    internal static async Task<IReadOnlyList<ImportSourceRom>> LockLiveRomsStagedAsync(RomdDbContext db, int[] romIds, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Import outcome ROMs require the caller's transaction.");
        var rows = await db.Database.SqlQuery<LockedRomRow>($"""
            SELECT "Id", "Sha1" FROM romd."Roms"
            WHERE "Id" = ANY({romIds})
            ORDER BY "Id" FOR KEY SHARE SKIP LOCKED
            """).ToListAsync(ct);
        return rows.Select(row => new ImportSourceRom(row.Id, Sha1.FromBytes(row.Sha1))).ToArray();
    }

    public async Task<IReadOnlyDictionary<ImportSourceArchiveOutcome, long>> ReadArchiveOutcomeSizesStagedAsync(
        IReadOnlyCollection<ImportSourceArchiveOutcome> members, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Archive member outcome evidence requires the caller's transaction.");

        // Reuse the lookup bound so one prior job's pairs always fit in the same statement.
        if (members.Count > MaxLookupMembers)
            return new Dictionary<ImportSourceArchiveOutcome, long>();
        var sizes = new ImportSourceArchiveOutcomeSizes(members);
        foreach (var groupedJobs in sizes.Pairs.GroupBy(pair => pair.JobId).Chunk(BatchSize))
        {
            var pairs = groupedJobs.SelectMany(job => job).ToArray();
            var jobs = pairs.Select(pair => pair.JobId).ToArray();
            var roms = pairs.Select(pair => pair.RomId).ToArray();
            var jobIds = groupedJobs.Select(job => job.Key).ToArray();

            // Keep every pair from one historical job in the same statement so its journal
            // is not scanned for each batch of ROMs. The job ID predicate can use its index.
            var rows = db.Database.SqlQuery<PriorArchiveOutcome>($"""
                SELECT item."JobId", item."RomFileId" AS "RomId", item."FileName", item."SizeBytes"
                FROM unnest({jobs}, {roms}) AS request(job_id, rom_id)
                JOIN romd."JobItems" item ON item."JobId" = request.job_id AND item."RomFileId" = request.rom_id
                WHERE item."JobId" = ANY({jobIds})
                    AND item."Kind" = {(int)JobItemKind.Rom}
                    AND item."Outcome" IN ({(int)JobItemOutcome.Ingested}, {(int)JobItemOutcome.Deduplicated})
                    AND item."Reason" IS DISTINCT FROM {(int)JobItemReason.UnchangedSource}
                """).AsAsyncEnumerable();
            await foreach (var row in rows.WithCancellation(ct))
                sizes.Observe(row.JobId, row.RomId, row.FileName, row.SizeBytes);
        }
        return sizes.Confirmed();
    }

    public async Task<IReadOnlyDictionary<string, IReadOnlySet<int>>> ReadLooseTrackingCoverageStagedAsync(
        IReadOnlyCollection<ImportSourceTrackingProbe> probes, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Loose tracking evidence requires the caller's transaction.");

        var covered = new Dictionary<string, IReadOnlySet<int>>(StringComparer.Ordinal);
        foreach (var batch in Keyed(probes, probe => probe.Source.AbsolutePath).Chunk(BatchSize))
        {
            var keys = batch.Select(probe => probe.Key.ToArray()).ToArray();
            var fingerprints = batch.Select(probe => probe.Value.Source.Fingerprint).ToArray();
            var paths = batch.ToDictionary(probe => probe.Key, probe => probe.Value.Source.AbsolutePath);
            var sizes = fingerprints.Select(value => value.SizeBytes).ToArray();
            var writes = fingerprints.Select(value => value.LastWriteTimeUtc.Ticks).ToArray();
            var devices = fingerprints.Select(value => StoredFileIdentity(value.Device)).ToArray();
            var inodes = fingerprints.Select(value => StoredFileIdentity(value.Inode)).ToArray();
            var changes = fingerprints.Select(value => value.ChangeTimeNanoseconds).ToArray();
            var roms = batch.Select(probe => probe.Value.RomId).ToArray();
            var current = batch.Select(probe => JsonSerializer.Serialize(probe.Value.CurrentTitles)).ToArray();
            var rows = db.Database.SqlQuery<TrackingCoverageRow>($"""
                SELECT entry."PathKey", ARRAY(
                    SELECT title_id FROM unnest(entry."TrackingTitleIds") AS covered(title_id)
                    INTERSECT
                    SELECT value::integer FROM jsonb_array_elements_text(probe.current_titles::jsonb) AS wanted(value)
                ) AS "TitleIds"
                FROM unnest({keys}, {sizes}, {writes}, {devices}, {inodes}, {changes}, {roms}, {current})
                    AS probe(path_key, size, mtime, device, inode, ctime, rom_id, current_titles)
                JOIN romd."ImportSourceEntries" entry ON entry."PathKey" = probe.path_key
                JOIN romd."ImportSourceEntryRoms" member ON member."PathKey" = entry."PathKey"
                    AND member."MemberIndex" = 0 AND member."MemberPath" = '' AND member."RomId" = probe.rom_id
                WHERE (entry."SizeBytes", entry."LastWriteTicks", entry."Device", entry."Inode", entry."ChangeTimeNanoseconds")
                    = (probe.size, probe.mtime, probe.device, probe.inode, probe.ctime)
                    AND entry."MemberCount" = 1 AND entry."TrackingApplied" AND entry."TrackingTitleIds" IS NOT NULL
                """).AsAsyncEnumerable();
            await foreach (var row in rows.WithCancellation(ct))
                covered.Add(paths[Sha256.FromSpan(row.PathKey)], row.TitleIds.ToHashSet());
        }
        return covered;
    }

    public async Task<IReadOnlyDictionary<ImportSourcePriorRom, IReadOnlySet<int>>> ReadPriorTrackedTitlesStagedAsync(
        IReadOnlyCollection<ImportSourcePriorRom> roms, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Prior tracking evidence requires the caller's transaction.");

        var covered = new Dictionary<ImportSourcePriorRom, IReadOnlySet<int>>();
        if (roms.Count > MaxLookupMembers)
            return covered;

        // An older journal is read once, even if it recorded thousands of relevant ROMs.
        foreach (var groupedJobs in roms.Distinct().GroupBy(pair => pair.JobId).Chunk(BatchSize))
        {
            var pairs = groupedJobs.SelectMany(job => job).ToArray();
            var jobs = pairs.Select(pair => pair.JobId).ToArray();
            var romIds = pairs.Select(pair => pair.RomId).ToArray();
            var jobIds = groupedJobs.Select(job => job.Key).ToArray();
            var rows = db.Database.SqlQuery<PriorTrackingOutcome>($"""
                SELECT item."JobId", item."RomFileId" AS "RomId", item."MatchedTitleIdsJson"
                FROM unnest({jobs}, {romIds}) AS request(job_id, rom_id)
                JOIN romd."JobItems" item ON item."JobId" = request.job_id AND item."RomFileId" = request.rom_id
                WHERE item."JobId" = ANY({jobIds})
                    AND item."Kind" = {(int)JobItemKind.Rom}
                    AND item."Outcome" IN ({(int)JobItemOutcome.Ingested}, {(int)JobItemOutcome.Deduplicated})
                    AND item."ArchiveOnly" IS FALSE
                    AND (item."Reason" IS NULL OR item."Reason" = {(int)JobItemReason.KeptWithoutMatch})
                """).AsAsyncEnumerable();
            var titlesByRom = new Dictionary<ImportSourcePriorRom, HashSet<int>>();
            await foreach (var row in rows.WithCancellation(ct))
            {
                int[]? ids;
                try
                {
                    ids = JsonSerializer.Deserialize<int[]>(row.MatchedTitleIdsJson);
                }
                catch (JsonException)
                {
                    // Invalid history cannot prove prior tracking.
                    continue;
                }
                if (ids is null)
                    continue;
                var key = new ImportSourcePriorRom(row.JobId, row.RomId);
                if (!titlesByRom.TryGetValue(key, out var titles))
                    titlesByRom.Add(key, titles = []);
                titles.UnionWith(ids);
            }
            foreach (var (key, titles) in titlesByRom)
                covered.Add(key, titles);
        }
        return covered;
    }

    private sealed record PriorArchiveOutcome(Guid JobId, int RomId, string FileName, long SizeBytes);

    private sealed record PriorTrackingOutcome(Guid JobId, int RomId, string MatchedTitleIdsJson);

    private sealed record TrackingCoverageRow(byte[] PathKey, int[] TitleIds);

    private sealed record MemberRow(int ProbeIndex, int? MemberCount, bool? TrackingApplied, Guid JobId,
        string? CdProof, int? MemberIndex, string? MemberPath, int? RomId, string? PendingCd, bool? PendingArchiveOnly);

    private sealed record LockedRomRow(int Id, byte[] Sha1);

    public async Task<ImportSourceRecordingResult> RecordAsync(Guid jobId, IReadOnlyCollection<ImportSourceRecord> sources, CancellationToken ct)
    {
        // Each batch commits on its own, and its later statements must see what another import committed
        // while the first one waited for it. A caller's transaction could give neither.
        if (db.Database.CurrentTransaction is not null)
            throw new InvalidOperationException("Recording import sources requires its own transactions.");
        // Every source is checked before the first batch is written.
        var recorded = Keyed(sources, source => source.AbsolutePath)
            .Select(source => (source.Key, Source: source.Value, Members: OrderedMembers(source.Value)))
            .ToArray();
        var result = ImportSourceRecordingResult.Finished;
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
            var coverage = batch.Select(source => source.Source.TrackingApplied &&
                    source.Members is [{ MemberPath.Length: 0 }] ? CoverageJson(source.Source.TrackingTitleIds) : null).ToArray();
            var cdProofs = batch.Select(source => source.Source.CdProof is { } proof ? JsonSerializer.Serialize(proof) : null).ToArray();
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
                    "ChangeTimeNanoseconds", "MemberCount", "TrackingApplied", "JobId", "TrackingTitleIds", "CdProof")
                SELECT path_key, relative_path, size_bytes, last_write_ticks, device, inode, change_time, member_count,
                    tracking_applied, {jobId},
                    CASE WHEN covered IS NOT NULL THEN
                        ARRAY(SELECT value::integer FROM jsonb_array_elements_text(covered::jsonb) AS title(value)) END,
                    cd_proof::jsonb
                FROM unnest({keys}, {relativePaths}, {sizes}, {lastWrites}, {devices}, {inodes}, {changeTimes},
                    {memberCounts}, {tracking}, {coverage}, {cdProofs})
                    AS source(path_key, relative_path, size_bytes, last_write_ticks, device, inode, change_time,
                        member_count, tracking_applied, covered, cd_proof)
                ORDER BY path_key
                ON CONFLICT ("PathKey") DO UPDATE SET
                    "RelativePath" = EXCLUDED."RelativePath", "SizeBytes" = EXCLUDED."SizeBytes",
                    "LastWriteTicks" = EXCLUDED."LastWriteTicks", "Device" = EXCLUDED."Device", "Inode" = EXCLUDED."Inode",
                    "ChangeTimeNanoseconds" = EXCLUDED."ChangeTimeNanoseconds", "MemberCount" = EXCLUDED."MemberCount",
                    "TrackingApplied" = EXCLUDED."TrackingApplied", "JobId" = EXCLUDED."JobId",
                    "TrackingTitleIds" = EXCLUDED."TrackingTitleIds", "CdProof" = EXCLUDED."CdProof"
                RETURNING new."PathKey", COALESCE(old."MemberCount", 0) AS "MemberCount",
                    old."TrackingApplied" IS TRUE AND (NOT new."TrackingApplied" OR
                        new."TrackingTitleIds" IS NOT NULL OR old."TrackingTitleIds" IS NOT NULL)
                        AND (old."SizeBytes", old."LastWriteTicks", old."Device", old."Inode", old."ChangeTimeNanoseconds", old."MemberCount")
                          = (new."SizeBytes", new."LastWriteTicks", new."Device", new."Inode", new."ChangeTimeNanoseconds", new."MemberCount")
                        AND old."CdProof" IS NOT DISTINCT FROM new."CdProof"
                        AS "CanCarryTracking", old."JobId" AS "PriorJobId", old."TrackingTitleIds" AS "PriorTrackingTitleIds"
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
            // The tentative upsert serializes promotions for this path. Keep the nonwaiting
            // catalog and graph locks through commit, or roll back if this receipt lost authority.
            var cdSource = batch is [{ Source.CdProof: { } proof, Members: var cdMembers }]
                ? new ImportSourceCd(proof, cdMembers) : null;
            if (cdSource is not null)
            {
                var reuse = await new ImportSourceCdReader(db, new RomCdImportCatalogReader(db))
                    .LockCurrentBindingStagedAsync(cdSource, ct);
                if (reuse == ImportSourceCdReuse.Busy)
                    result = ImportSourceRecordingResult.CdProofBusy;
                if (reuse != ImportSourceCdReuse.Reusable)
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
                if (cdSource is not null)
                    result = ImportSourceRecordingResult.CdProofBusy;
                continue;
            }
            var trackingCandidates = previous.Where(source => source.CanCarryTracking && source.PriorJobId.HasValue).ToArray();
            if (trackingCandidates.Length > 0)
            {
                // Count and compare exact paths and live ROM IDs under the locks that protect replacement.
                // A loose source retains its prior tracking receipt. Archives retain the latest member-size receipts.
                var trackingKeys = trackingCandidates.Select(source => source.PathKey).ToArray();
                var trackingJobs = trackingCandidates.Select(source => source.PriorJobId!.Value).ToArray();
                var trackingCoverage = await ReadCarriedTrackingCoverageAsync(batch, trackingCandidates, ct);
                await db.Database.ExecuteSqlInterpolatedAsync($"""
                    WITH candidates AS (
                        SELECT prior.path_key, prior.job_id, CASE WHEN prior.covered IS NOT NULL THEN
                            ARRAY(SELECT value::integer FROM jsonb_array_elements_text(prior.covered::jsonb) AS title(value)) END AS covered
                        FROM unnest({trackingKeys}, {trackingJobs}, {trackingCoverage}) AS prior(path_key, job_id, covered)
                    ), matching AS (
                        SELECT incoming.path_key, bool_and(incoming.member_path = '') AS loose
                        FROM unnest({memberKeys}, {memberIndexes}, {memberPaths}, {memberRomIds})
                            AS incoming(path_key, member_index, member_path, rom_id)
                        LEFT JOIN romd."ImportSourceEntryRoms" AS existing
                            ON existing."PathKey" = incoming.path_key AND existing."MemberIndex" = incoming.member_index
                        WHERE incoming.path_key = ANY({trackingKeys})
                        GROUP BY incoming.path_key
                        HAVING bool_and(existing."MemberPath" COLLATE "C" IS NOT DISTINCT FROM incoming.member_path
                            AND existing."RomId" IS NOT DISTINCT FROM incoming.rom_id)
                    ), carried AS (
                        SELECT entry."PathKey", matching.loose, candidates.job_id,
                            CASE WHEN matching.loose AND candidates.covered IS NOT NULL THEN
                                ARRAY(SELECT DISTINCT id FROM unnest(entry."TrackingTitleIds" || candidates.covered) AS title(id) ORDER BY id)
                            ELSE entry."TrackingTitleIds" END AS covered
                        FROM matching JOIN candidates ON candidates.path_key = matching.path_key
                        JOIN romd."ImportSourceEntries" entry ON entry."PathKey" = matching.path_key
                        WHERE entry."MemberCount" = (SELECT count(*) FROM romd."ImportSourceEntryRoms" AS member
                            WHERE member."PathKey" = matching.path_key)
                    )
                    UPDATE romd."ImportSourceEntries" AS entry SET "TrackingApplied" = TRUE,
                        "JobId" = CASE WHEN carried.loose AND NOT entry."TrackingApplied" THEN carried.job_id ELSE entry."JobId" END,
                        "TrackingTitleIds" = carried.covered
                    FROM carried WHERE entry."PathKey" = carried."PathKey"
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
            if (cdSource is not null)
            {
                var source = batch[0].Source;
                byte[] witness = source.Fingerprint.Witness(source.AbsolutePath).ToArray();
                await db.Database.ExecuteSqlInterpolatedAsync($"""
                    WITH promoted AS (
                        SELECT "SourceWitness", "ArchiveOnly" FROM romd."ImportSourceCdRecoveries"
                        WHERE "SourceWitness" = {witness} AND "ArchiveOnly" = {!source.TrackingApplied} AND "JobId" = {jobId}
                        FOR UPDATE SKIP LOCKED
                    )
                    DELETE FROM romd."ImportSourceCdRecoveries" pending USING promoted
                    WHERE pending."SourceWitness" = promoted."SourceWitness" AND pending."ArchiveOnly" = promoted."ArchiveOnly"
                    """, ct);
            }
            await transaction.CommitAsync(ct);
        }
        return result;
    }

    private async Task<string?[]> ReadCarriedTrackingCoverageAsync(
        (Sha256 Key, ImportSourceRecord Source, ImportSourceMember[] Members)[] batch,
        IReadOnlyList<PreviousSource> candidates, CancellationToken ct)
    {
        var looseRoms = batch.Where(source => source.Members is [{ MemberPath.Length: 0 }])
            .ToDictionary(source => source.Key, source => source.Members[0].RomId);
        ImportSourcePriorRom? LegacyReceipt(PreviousSource source) =>
            source.PriorTrackingTitleIds is null && looseRoms.TryGetValue(Sha256.FromSpan(source.PathKey), out int rom)
                ? new(source.PriorJobId!.Value, rom) : null;
        var history = await ReadPriorTrackedTitlesStagedAsync(
            candidates.Select(LegacyReceipt).OfType<ImportSourcePriorRom>().Distinct().ToArray(), ct);
        return candidates.Select(source =>
            source.PriorTrackingTitleIds is { } covered ? CoverageJson(covered) :
            LegacyReceipt(source) is { } receipt && history.TryGetValue(receipt, out var audited) ? CoverageJson(audited) : null).ToArray();
    }

    private static string? CoverageJson(IEnumerable<int>? titleIds) =>
        titleIds is null ? null : JsonSerializer.Serialize(titleIds.Distinct());

    private sealed record PreviousSource(
        byte[] PathKey, int MemberCount, bool CanCarryTracking, Guid? PriorJobId, int[]? PriorTrackingTitleIds);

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
        if (source.CdProof is { } cd && (cd.Binding is not { FileId: > 0, ReleaseId: > 0 } || cd.TitleId <= 0 ||
            cd.PlatformKeys.Count is < 1 or > 32 || members.Length > 99 || cd.TrackPaths.Count != members.Length ||
            !Sha256.TryParse(cd.LayoutFingerprint, out _) ||
            members.Any(member => member.MemberPath.Length == 0 || member.RomId <= 0)))
            throw new ArgumentException($"The import source '{source.RelativePath}' has invalid CD proof.", nameof(source));
        return members;
    }

    private static IEnumerable<(Sha256 Key, ImportSourceRecord Source, ImportSourceMember[] Members)[]> WriteBatches(
        (Sha256 Key, ImportSourceRecord Source, ImportSourceMember[] Members)[] sources)
    {
        var batch = new List<(Sha256 Key, ImportSourceRecord Source, ImportSourceMember[] Members)>(BatchSize);
        int members = 0;
        foreach (var source in sources.Where(source => source.Source.CdProof is null))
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

        // A CD proof can be busy or stale independently of other sources in the same delivery.
        foreach (var source in sources.Where(source => source.Source.CdProof is not null))
            yield return [source];
    }

    // PostgreSQL bigint stores the unsigned device and inode numbers' bits as signed integers.
    private static long StoredFileIdentity(ulong value) => unchecked((long)value);
}
