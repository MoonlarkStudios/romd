using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Dat;
using Romd.Persistence.Entities;
using Romd.Persistence.Queries;

namespace Romd.Persistence.Repositories;

/// <summary>
///     Stores per-file upload provenance and resolves the snapshot ids (titles, platform) to
///     display names at read time.
/// </summary>
public sealed class JobItemRepository : IJobItemRepository
{
    private const int _exportCap = 100_000;

    private readonly RomdDbContext _context;

    public JobItemRepository(RomdDbContext context)
    {
        _context = context;
    }

    public async Task AddRangeStagedAsync(IReadOnlyList<JobItem> items, CancellationToken ct = default)
    {
        var batch = items.ToArray();
        if (batch.Length == 0)
            return;
        var transaction = _context.Database.CurrentTransaction
            ?? throw new InvalidOperationException("A provenance batch requires the caller's transaction.");
        if (JobExecutionFenceScope.Current is not { } fence
            || batch.Any(item => item.JobId != fence.JobId)
            || _context.LockedJobExecution is not { } locked
            || locked.TransactionId != transaction.TransactionId
            || locked.JobId != fence.JobId || locked.Token != fence.Token)
            throw new JobExecutionOwnershipLostException();

        // Transaction entry verified the lease and holds the execution row until commit. Do not
        // reject an owned batch merely because its lease elapsed while takeover was blocked.
        var existing = _context.ChangeTracker.Entries<JobItemEntity>()
            .Select(entry => entry.Entity.Id).ToHashSet();
        foreach (var ids in batch.Select(item => item.Id).Distinct().Chunk(1000))
            existing.UnionWith(await _context.JobItems.Where(item => ids.Contains(item.Id))
                .Select(item => item.Id).ToListAsync(ct));
        _context.JobItems.AddRange(batch.Where(item => existing.Add(item.Id)).Select(JobItemEntity.FromDomain));
    }

    public async Task<JobItemPageResult> GetByJobAsync(
        Guid jobId,
        JobItemOutcome? outcome,
        int limit,
        CancellationToken ct = default,
        JobItemPosition? cursor = null,
        string? search = null)
    {
        var query = _context.JobItems.Where(i => i.JobId == jobId);

        if (cursor is not null)
        {
            query = query.Where(i => i.CreatedAt > cursor.CreatedAt || (i.CreatedAt == cursor.CreatedAt && i.Id.CompareTo(cursor.Id) > 0));
        }
        if (!string.IsNullOrWhiteSpace(search))
        {
            string term = search.Trim().ToLowerInvariant();
            query = query.Where(i => i.FileName.ToLower().Contains(term));
        }

        if (outcome.HasValue)
        {
            int outcomeValue = (int)outcome.Value;
            query = query.Where(i => i.Outcome == outcomeValue);
        }

        var entities = await query
            .OrderBy(i => i.CreatedAt)
            .ThenBy(i => i.Id)
            .Take(limit + 1)
            .ToListAsync(ct);

        bool hasMore = entities.Count > limit;
        if (hasMore)
        {
            entities = entities.Take(limit).ToList();
        }

        var views = await ResolveAsync(entities, ct);
        return new JobItemPageResult(views, hasMore, hasMore ? new JobItemPosition(entities[^1].CreatedAt, entities[^1].Id) : null);
    }

    public async Task<JobItem?> FindOutcomeAsync(Guid jobId, JobItemKind kind, string fileName, CancellationToken ct = default)
    {
        var id = JobItem.UploadIdentity(jobId, kind, fileName);
        var row = await _context.JobItems.SingleOrDefaultAsync(
            item => item.Id == id && item.JobId == jobId && item.Kind == (int)kind && item.FileName == fileName, ct);
        return row?.ToDomain();
    }

    public async Task AddStagedAsync(JobItem item, CancellationToken ct = default, ImportSourceCdReceipt? cdReceipt = null)
    {
        if (_context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("An upload outcome requires the content transaction.");
        if (JobExecutionFenceScope.Current is not { } fence || fence.JobId != item.JobId)
            throw new JobExecutionOwnershipLostException();
        if (_context.LockedJobExecution is not { } locked
            || locked.TransactionId != _context.Database.CurrentTransaction.TransactionId
            || locked.JobId != fence.JobId || locked.Token != fence.Token)
            throw new JobExecutionOwnershipLostException();
        if (item.Id != JobItem.UploadIdentity(item.JobId, item.Kind, item.FileName))
            throw new InvalidOperationException("The outcome does not have its stable upload identity.");
        string expectedPhase = item.Kind == JobItemKind.Rom ? "IngestingRoms" : "IngestingDats";
        var now = fence.Clock.GetUtcNow();
        int owned = await _context.Jobs.OfType<UploadJobEntity>().Where(job => job.Id == fence.JobId
                && job.ExecutionFenceToken == fence.Token
                && job.CompletedAt == null && job.Phase == expectedPhase)
            .ExecuteUpdateAsync(setters => setters.SetProperty(job => job.UpdatedAt, now), ct);
        if (owned != 1)
            throw new JobExecutionOwnershipLostException();
        // Ownership was checked at transaction entry. Its row lock still prevents takeover,
        // even if a long import outlives the lease while blocking heartbeat renewal.
        if (await FindOutcomeAsync(item.JobId, item.Kind, item.FileName, ct) is not null)
            throw new InvalidOperationException("The upload member already has a durable outcome.");
        if (cdReceipt is not null && (item.Kind != JobItemKind.Rom || item.RomFileId is not null || item.Reason is not null ||
            item.Outcome is not (JobItemOutcome.Ingested or JobItemOutcome.Deduplicated) || cdReceipt.SourceWitness.IsEmpty))
            throw new InvalidOperationException("Compound source proof belongs to a successful ordinary CD outcome.");
        _context.JobItems.Add(JobItemEntity.FromDomain(item));
        if (cdReceipt is not null)
        {
            string source = JsonSerializer.Serialize(cdReceipt.Source);
            _context.Add(new ImportSourceCdReceiptEntity
            {
                JobItemId = item.Id,
                SourceWitness = cdReceipt.SourceWitness,
                CdSource = source
            });

            // Keep the exact proven source available even if the job journal is later purged.
            // This independent row does not need the source-index or promotion locks.
            await _context.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO romd."ImportSourceCdRecoveries" ("SourceWitness", "ArchiveOnly", "JobId", "CreatedAt", "CdSource")
                VALUES ({cdReceipt.SourceWitness.ToArray()}, {item.ArchiveOnly != false}, {item.JobId},
                    {item.CreatedAt.ToUnixTimeMilliseconds()}, {source}::jsonb)
                ON CONFLICT ("SourceWitness", "ArchiveOnly") DO UPDATE
                SET "JobId" = EXCLUDED."JobId", "CreatedAt" = EXCLUDED."CreatedAt", "CdSource" = EXCLUDED."CdSource"
                """, ct);
        }
    }

    public async Task<IReadOnlyList<JobItem>> GetOutcomesAsync(Guid jobId, CancellationToken ct = default)
    {
        var entities = await _context.JobItems.Where(item => item.JobId == jobId)
            .OrderBy(item => item.CreatedAt).ThenBy(item => item.Id).ToListAsync(ct);
        return entities.Select(item => item.ToDomain()).ToList();
    }

    public async Task<IReadOnlyList<JobItemView>> GetAllByJobAsync(Guid jobId, CancellationToken ct = default)
    {
        var entities = await _context.JobItems
            .Where(i => i.JobId == jobId)
            .OrderBy(i => i.CreatedAt)
            .Take(_exportCap)
            .ToListAsync(ct);

        return await ResolveAsync(entities, ct, includeCurrentStatus: false);
    }

    private async Task<IReadOnlyList<JobItemView>> ResolveAsync(
        List<JobItemEntity> entities,
        CancellationToken ct,
        bool includeCurrentStatus = true)
    {
        if (entities.Count == 0)
        {
            return [];
        }

        var domains = entities.Select(e => e.ToDomain()).ToList();
        var targets = includeCurrentStatus ? await ReadCurrentTargetsAsync(domains, ct) : null;

        var platformIds = domains
            .Where(d => d.PlatformId.HasValue)
            .Select(d => d.PlatformId!.Value);

        var titleIds = domains
            .SelectMany(d => d.MatchedTitleIds);

        var platformNames = new Dictionary<int, string>();
        foreach (int[] platformIdBatch in BoundedIdQuery.DistinctBatches(platformIds))
        {
            var names = await _context.Platforms
                .Where(p => platformIdBatch.Contains(p.Id))
                .Select(p => new { p.Id, p.ShortName, p.Name })
                .ToListAsync(ct);

            foreach (var platform in names)
            {
                platformNames.Add(
                    platform.Id,
                    string.IsNullOrEmpty(platform.ShortName) ? platform.Name : platform.ShortName);
            }
        }

        var titleNames = new Dictionary<int, string>();
        foreach (int[] titleIdBatch in BoundedIdQuery.DistinctBatches(titleIds))
        {
            var names = await _context.Titles
                .Where(t => titleIdBatch.Contains(t.Id))
                .Select(t => new { t.Id, t.Name })
                .ToListAsync(ct);

            foreach (var title in names)
            {
                titleNames.Add(title.Id, title.Name);
            }
        }

        return domains
            .OrderBy(d => d.CreatedAt)
            .ThenBy(d => d.Id)
            .Select(d =>
            {
                var targetId = d.RomFileId ?? d.DatFileId;
                var target = targetId is { } id && targets is not null
                    ? targets.GetValueOrDefault((d.Kind, id), new CurrentTarget("Unavailable"))
                    : null;
                return new JobItemView
                {
                    Id = d.Id,
                    JobId = d.JobId,
                    Kind = d.Kind,
                    FileName = d.FileName,
                    SizeBytes = d.SizeBytes,
                    Outcome = d.Outcome,
                    Reason = d.Reason,
                    CurrentStatus = target?.Status,
                    CurrentPlatformId = target?.PlatformId,
                    RomFileId = d.RomFileId,
                    DatFileId = d.DatFileId,
                    PlatformId = d.PlatformId,
                    PlatformName = d.PlatformId is { } pid && platformNames.TryGetValue(pid, out var name)
                        ? name
                        : null,
                    MatchedTitles = d.MatchedTitleIds
                        .Where(titleNames.ContainsKey)
                        .Select(id => new JobItemTitle(id, titleNames[id]))
                        .ToList(),
                    GameCount = d.GameCount,
                    ArchiveOnly = d.ArchiveOnly,
                    Error = d.Error,
                    CreatedAt = d.CreatedAt
                };
            })
            .ToList();
    }

    private async Task<Dictionary<(JobItemKind, int), CurrentTarget>> ReadCurrentTargetsAsync(
        IReadOnlyList<JobItem> items, CancellationToken ct)
    {
        var targets = new Dictionary<(JobItemKind, int), CurrentTarget>();
        var effectiveLinks = _context.EffectiveTitleSourceLinks();
        foreach (int[] ids in BoundedIdQuery.DistinctBatches(items.Select(item => item.RomFileId).OfType<int>()))
        {
            var rows = await _context.RomFiles.Where(rom => ids.Contains(rom.Id))
                .Select(rom => new
                {
                    rom.Id,
                    Identified = _context.DatRoms.Any(link => link.RomFileId == rom.Id),
                    Cataloged = (from link in _context.DatRoms
                                 join game in _context.DatGames on link.DatGameId equals game.Id
                                 where link.RomFileId == rom.Id
                                 select game.SourceEntryId).Any(id => effectiveLinks.Any(link => link.SourceEntryId == id))
                }).ToListAsync(ct);
            foreach (var row in rows)
                targets.Add((JobItemKind.Rom, row.Id),
                    new(row.Cataloged ? "Cataloged" : row.Identified ? "Unrouted" : "Unidentified"));
        }
        foreach (int[] ids in BoundedIdQuery.DistinctBatches(items.Select(item => item.DatFileId).OfType<int>()))
        {
            var rows = await _context.DatFiles.Where(dat => ids.Contains(dat.Id) && dat.Lifecycle == nameof(DatFileLifecycle.Active))
                .Select(dat => new { dat.Id, dat.PlatformId }).ToListAsync(ct);
            foreach (var row in rows)
                targets.Add((JobItemKind.Dat, row.Id), new(row.PlatformId.HasValue ? "Routed" : "Unrouted", row.PlatformId));
        }
        return targets;
    }

    private sealed record CurrentTarget(string Status, int? PlatformId = null);
}
