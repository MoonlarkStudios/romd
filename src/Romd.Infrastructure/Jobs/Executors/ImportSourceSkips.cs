using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Rom.Commands.IngestRom;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;

namespace Romd.Infrastructure.Jobs.Executors;

/// <summary>Commits the outcomes that let a staged import dispense with unchanged source bytes.</summary>
internal sealed class ImportSourceSkips(IServiceScopeFactory scopes, TimeProvider clock)
{
    internal sealed record Member(string JournalPath, int RomId, long? LooseBytes, ImportSourceArchiveOutcome? ArchiveOutcome);
    internal sealed record DeferredMember(
        string SourcePath, string JournalPath, int RomId, SourceFileIdentity Identity, Guid? PriorJobId)
    {
        internal ImportSourcePriorRom? PriorRom => PriorJobId is { } id ? new(id, RomId) : null;

        internal ImportSourceTrackingProbe? TrackingProbe(IReadOnlyList<int> titles) =>
            ImportSourceFingerprint.From(Identity.SizeBytes, Identity.LastWriteTimeUtc, Identity.Device, Identity.Inode,
                Identity.ChangeTimeNanoseconds, inodesAreStable: true) is { } fingerprint
                ? new(new(SourcePath, fingerprint), RomId, titles) : null;
    }

    internal sealed record DeferredOutcomes(
        IReadOnlyList<JobItem> Reused, IReadOnlyDictionary<string, RetainedRomTrackingEvidence>? PriorTracking = null);

    internal sealed record DeferredCd(string SourcePath, string JournalPath, SourceFileIdentity Identity,
        ImportSourceCd? Indexed, ImportSourceCd? Recovered);
    internal sealed record DeferredCdOutcomes(IReadOnlyList<JobItem> Reused, IReadOnlyList<string> BusyPaths,
        IReadOnlyList<string> RecoveredPaths);

    private sealed record DeferredAdmission(
        IEnumerable<DeferredMember> Reusable, IReadOnlyDictionary<string, RetainedRomTrackingEvidence>? PriorTracking = null);

    internal static IReadOnlyList<Member> Members(ImportManifest? manifest) =>
        Members(manifest?.UnchangedEntries() ?? []);

    internal static IReadOnlyList<Member> DeferredMembers(ImportManifest? manifest) =>
        Members(manifest?.DeferredArchives() ?? []);

    internal static IReadOnlyList<Member> ArchiveMembers(ImportManifestEntry entry) => Members([entry]);

    private static IReadOnlyList<Member> Members(IEnumerable<ImportManifestEntry> entries)
    {
        var members = new List<Member>();
        foreach (var entry in entries)
        {
            if (entry.UnchangedMembers is not { Count: > 0 } cached)
                throw new JobPermanentFailureException("An unchanged import source has no recorded ROM members.");
            foreach (var member in cached)
            {
                bool loose = entry.ArchiveRoot is null;
                if (member.RomId <= 0 || loose != (member.MemberPath.Length == 0) || loose && cached.Count != 1)
                    throw new JobPermanentFailureException("An unchanged import source has invalid recorded ROM members.");
                string path = loose ? entry.WorkspaceRelativePath : entry.ArchiveRoot + "/" + member.MemberPath;
                var archiveOutcome = !loose && entry.UnchangedArchiveJobId is { } jobId
                    ? new ImportSourceArchiveOutcome(jobId, member.RomId, member.MemberPath) : null;
                members.Add(new(path.Replace('/', Path.DirectorySeparatorChar), member.RomId, loose ? entry.SizeBytes : null, archiveOutcome));
            }
        }
        if (members.Select(member => member.JournalPath).Distinct(StringComparer.Ordinal).Count() != members.Count)
            throw new JobPermanentFailureException("Unchanged import sources contain overlapping outcome paths.");
        return members;
    }

    internal async Task<PathImportStaging.StagedSource?> TryRecoverAsync(UploadJob job, string workspace, CancellationToken ct)
    {
        ImportManifest? manifest;
        try
        {
            manifest = await ImportManifest.ReadAsync(ImportManifest.PathForWorkspace(workspace), ct);
        }
        catch (JsonException)
        {
            // Earlier workers could be interrupted while writing a regular, uncommitted manifest.
            return null;
        }
        if (manifest?.ShouldIndex(job) != true || !manifest.UnchangedEntries().Any())
            return null;
        IReadOnlyList<JobItem> outcomes;
        try
        {
            using var scope = scopes.CreateScope();
            outcomes = await scope.ServiceProvider.GetRequiredService<IJobItemRepository>().GetOutcomesAsync(job.Id, ct);
        }
        catch (Exception error) when (error is not (OperationCanceledException or JobExecutionOwnershipLostException))
        {
            throw new UploadOutcomeUncertainException("Could not verify the unchanged source outcomes for copying recovery.", error);
        }
        if (outcomes.Count == 0)
            return null;

        AssertOutcomes(Members(manifest), outcomes);
        if (manifest.StagingIssues is null)
            throw new JobPermanentFailureException("The unchanged import source checkpoint is missing its staging result.");
        return new(true, [.. manifest.StagingIssues], manifest);
    }

    internal static void AssertOutcomes(IReadOnlyList<Member> members, IReadOnlyList<JobItem> outcomes, ImportManifest? deferredManifest = null)
    {
        var cached = outcomes.Where(item => item.Reason == JobItemReason.UnchangedSource)
            .ToDictionary(item => item.FileName, StringComparer.Ordinal);
        foreach (var member in members)
            if (!cached.Remove(member.JournalPath, out var outcome) || !Matches(outcome, member.RomId))
                throw Disagreement();

        if (cached.Count > 0 && deferredManifest is not null)
            foreach (var entry in deferredManifest.SourceEntries())
            {
                string path = entry.WorkspaceRelativePath.Replace('/', Path.DirectorySeparatorChar);
                if (entry.Classification == FileType.Rom &&
                    entry is { DeferredRomId: > 0 } or { DeferredCdSource: not null } or { DeferredCdRecovery: not null } &&
                    cached.Remove(path, out var outcome))
                {
                    int? romId = entry is { DeferredCdSource: null, DeferredCdRecovery: null } ? entry.DeferredRomId : null;
                    if (!Matches(outcome, romId) || outcome.SizeBytes != entry.SizeBytes)
                        throw Disagreement();
                }
            }
        if (cached.Count > 0 && deferredManifest is not null)
            foreach (var member in DeferredMembers(deferredManifest))
                if (cached.Remove(member.JournalPath, out var outcome) && !Matches(outcome, member.RomId))
                    throw Disagreement();
        if (cached.Count > 0)
            throw Disagreement();

        static bool Matches(JobItem outcome, int? romId) =>
            outcome.Kind == JobItemKind.Rom && outcome.Outcome == JobItemOutcome.Deduplicated && outcome.RomFileId == romId;
        static JobPermanentFailureException Disagreement() =>
            new("The unchanged import source checkpoint disagrees with its durable outcomes.");
    }

    internal async Task<DeferredOutcomes> RecordDeferredArchiveAsync(UploadJob job, ImportManifest manifest,
        ImportManifestEntry entry, bool allowUnidentified, CancellationToken ct)
    {
        if (job.PhaseEnum != UploadPhase.IngestingRoms)
            throw new InvalidOperationException("Deferred archive outcomes require the ROM ingestion phase.");

        var members = Members([entry]);
        var archived = members.Select(member => member.ArchiveOutcome).OfType<ImportSourceArchiveOutcome>().Distinct().ToArray();
        if (archived.Length == 0)
            return new([]);

        using var scope = scopes.CreateScope();
        var work = scope.ServiceProvider.GetRequiredService<IUnitOfWork>();
        await using var transaction = await work.BeginTransactionAsync(ct);
        var index = scope.ServiceProvider.GetRequiredService<IImportSourceIndex>();
        var matches = scope.ServiceProvider.GetRequiredService<IImportSourceCatalogMatchReader>();
        var ids = members.Select(member => member.RomId).Distinct().ToArray();
        var live = (await index.LockLiveRomsStagedAsync(ids, ct)).ToDictionary(rom => rom.Id, rom => rom.Sha1);
        var hashes = live.Values.Distinct().ToArray();
        bool admitted = ids.Length == live.Count && !entry.DeferredArchiveFallback && entry.Identity is not null &&
            PathImportFiles.ReadCacheIdentity(manifest.SourcePathOf(entry), clock) == entry.Identity;
        var priorTracking = new Dictionary<string, RetainedRomTrackingEvidence>(StringComparer.Ordinal);
        if (!job.ArchiveOnly && job.DatsSucceeded > 0)
        {
            var current = await matches.ReadCurrentMatchesAsync(hashes, ct);
            var prior = await index.ReadPriorTrackedTitlesStagedAsync(archived
                .Select(member => new ImportSourcePriorRom(member.JobId, member.RomId)).Distinct().ToArray(), ct);
            foreach (var member in members)
            {
                if (!live.TryGetValue(member.RomId, out var hash) || !current.TryGetValue(hash, out var titles))
                {
                    admitted &= allowUnidentified;
                    continue;
                }
                if (titles.Count == 0)
                    continue;
                if (member.ArchiveOutcome is { } history && prior.TryGetValue(new(history.JobId, history.RomId), out var covered))
                {
                    priorTracking.Add(member.JournalPath, new(member.RomId, covered));
                    admitted &= titles.All(covered.Contains);
                }
                else
                    admitted = false;
            }
        }
        else if (!allowUnidentified)
        {
            var identified = await matches.ReadIdentifiedAsync(hashes, ct);
            admitted &= hashes.All(identified.Contains);
        }

        if (!admitted)
            return new([], priorTracking);
        var sizes = await index.ReadArchiveOutcomeSizesStagedAsync(archived, ct);
        if (sizes.Count != archived.Length || members.Any(member => member.ArchiveOutcome is null))
            return new([], priorTracking);

        var now = clock.GetUtcNow();
        var outcomes = members.Select(member => JobItem.ForRom(job.Id, member.JournalPath, sizes[member.ArchiveOutcome!],
            RomIngestOutcome.Deduplicated, member.RomId, null, null, null, now, job.ArchiveOnly,
            JobItemReason.UnchangedSource).WithUploadIdentity()).ToArray();
        await scope.ServiceProvider.GetRequiredService<IJobItemRepository>().AddRangeStagedAsync(outcomes, ct);
        try
        {
            await work.FlushAsync(ct);
            if (entry.Identity is null || PathImportFiles.ReadCacheIdentity(manifest.SourcePathOf(entry), clock) != entry.Identity)
                throw new IOException("The archive changed while its unchanged member outcomes were recorded.");
            await transaction.CommitAsync(ct);
        }
        catch (Exception error) when (error is not (OperationCanceledException or JobExecutionOwnershipLostException))
        {
            throw new UploadOutcomeUncertainException("The deferred archive outcomes were not acknowledged.", error);
        }
        return new(outcomes);
    }

    internal async Task<DeferredCdOutcomes> RecordDeferredCdOutcomesAsync(
        UploadJob job, IReadOnlyList<DeferredCd> candidates, CancellationToken ct)
    {
        if (job.PhaseEnum != UploadPhase.IngestingRoms)
            throw new InvalidOperationException("Deferred CD source outcomes require the ROM ingestion phase.");

        var outcomes = new List<JobItem>();
        var busyPaths = new List<string>();
        var recoveredPaths = new List<string>();
        foreach (var candidate in candidates)
        {
            ct.ThrowIfCancellationRequested();
            if (!StillMatches(candidate))
                continue;

            bool busy = false;
            // A receipt is an alternate, never a replacement for a current indexed proof. Each
            // attempt gets its own transaction so locks from a stale binding leave before fallback.
            foreach (var (source, recovered) in new[] { (candidate.Indexed, false), (candidate.Recovered, true) })
            {
                if (source is null)
                    continue;
                using var scope = scopes.CreateScope();
                var unitOfWork = scope.ServiceProvider.GetRequiredService<IUnitOfWork>();
                await using var transaction = await unitOfWork.BeginTransactionAsync(ct);
                var index = scope.ServiceProvider.GetRequiredService<IImportSourceCdReader>();
                var reuse = await index.LockCurrentBindingStagedAsync(source, ct);
                if (reuse == ImportSourceCdReuse.Busy)
                    busy = true;
                if (reuse != ImportSourceCdReuse.Reusable)
                    continue;
                var outcome = JobItem.ForRom(job.Id, candidate.JournalPath, candidate.Identity.SizeBytes,
                    RomIngestOutcome.Deduplicated, null, null, null, null, clock.GetUtcNow(), job.ArchiveOnly, JobItemReason.UnchangedSource)
                    .WithUploadIdentity();
                await scope.ServiceProvider.GetRequiredService<IJobItemRepository>().AddRangeStagedAsync([outcome], ct);
                await unitOfWork.FlushAsync(ct);
                if (!StillMatches(candidate))
                    break;
                try
                {
                    await transaction.CommitAsync(ct);
                }
                catch (Exception error) when (error is not (OperationCanceledException or JobExecutionOwnershipLostException))
                {
                    throw new UploadOutcomeUncertainException("The deferred unchanged CD source outcome was not acknowledged.", error);
                }
                outcomes.Add(outcome);
                if (recovered)
                    recoveredPaths.Add(candidate.JournalPath);
                busy = false;
                break;
            }
            if (busy)
                busyPaths.Add(candidate.JournalPath);
        }
        return new(outcomes, busyPaths, recoveredPaths);

        bool StillMatches(DeferredCd candidate) =>
            PathImportFiles.ReadCacheIdentity(candidate.SourcePath, clock) == candidate.Identity;
    }

    internal async Task<DeferredOutcomes> RecordDeferredLooseOutcomesAsync(
        UploadJob job, IReadOnlyList<DeferredMember> candidates, bool allowUnidentified, CancellationToken ct)
    {
        if (job.PhaseEnum != UploadPhase.IngestingRoms)
            throw new InvalidOperationException("Deferred loose source outcomes require the ROM ingestion phase.");
        var unchanged = candidates.Where(candidate => candidate.RomId > 0 && StillMatches(candidate)).ToArray();
        if (unchanged.Length == 0)
            return new([]);

        using var scope = scopes.CreateScope();
        var unitOfWork = scope.ServiceProvider.GetRequiredService<IUnitOfWork>();
        await using var transaction = await unitOfWork.BeginTransactionAsync(ct);
        var ids = unchanged.Select(candidate => candidate.RomId).Distinct().ToArray();
        var index = scope.ServiceProvider.GetRequiredService<IImportSourceIndex>();
        var live = await index.LockLiveRomsStagedAsync(ids, ct);
        var admitted = await AdmitDeferredMembersAsync(job, unchanged, live, allowUnidentified,
            scope.ServiceProvider.GetRequiredService<IImportSourceCatalogMatchReader>(), index, ct);

        var now = clock.GetUtcNow();
        var reusable = admitted.Reusable.Where(StillMatches).ToArray();
        var outcomes = reusable
            .Select(candidate => JobItem.ForRom(job.Id, candidate.JournalPath, candidate.Identity.SizeBytes,
                RomIngestOutcome.Deduplicated, candidate.RomId, null, null, null, now, job.ArchiveOnly, JobItemReason.UnchangedSource)
                .WithUploadIdentity()).ToArray();
        if (outcomes.Length == 0)
            return new([], admitted.PriorTracking);

        await scope.ServiceProvider.GetRequiredService<IJobItemRepository>().AddRangeStagedAsync(outcomes, ct);
        try
        {
            await unitOfWork.FlushAsync(ct);
            if (reusable.All(StillMatches))
            {
                await transaction.CommitAsync(ct);
                return new(outcomes, admitted.PriorTracking);
            }
        }
        catch (Exception error) when (error is not (OperationCanceledException or JobExecutionOwnershipLostException))
        {
            throw new UploadOutcomeUncertainException("The deferred unchanged source outcomes were not acknowledged.", error);
        }

        // Roll back the batch. Redelivery can still reuse the unchanged siblings under the original manifest.
        throw new IOException("An import source changed while recording its deferred unchanged outcome.");

        bool StillMatches(DeferredMember candidate)
        {
            ct.ThrowIfCancellationRequested();
            return PathImportFiles.ReadCacheIdentity(candidate.SourcePath, clock) == candidate.Identity;
        }
    }

    private static async Task<DeferredAdmission> AdmitDeferredMembersAsync(
        UploadJob job, IReadOnlyList<DeferredMember> candidates, IReadOnlyList<ImportSourceRom> live,
        bool allowUnidentified, IImportSourceCatalogMatchReader matches, IImportSourceIndex index, CancellationToken ct)
    {
        var liveById = live.ToDictionary(rom => rom.Id, rom => rom.Sha1);
        var present = candidates.Where(candidate => liveById.ContainsKey(candidate.RomId));
        var hashes = liveById.Values.Distinct().ToArray();
        if (job.ArchiveOnly || job.DatsSucceeded == 0)
        {
            if (allowUnidentified)
                return new(present);
            var identified = await matches.ReadIdentifiedAsync(hashes, ct);
            return new(present.Where(candidate => identified.Contains(liveById[candidate.RomId])));
        }

        // A DAT processed in this job can create a match that the prior import did not track.
        // Prior ordinary intake must prove coverage of the exact unchanged source and its current titles.
        var current = await matches.ReadCurrentMatchesAsync(hashes, ct);
        var needingProof = present.Where(candidate =>
            current.TryGetValue(liveById[candidate.RomId], out var titles) && titles.Count > 0).ToArray();
        var probes = needingProof.Select(candidate => candidate.TrackingProbe(current[liveById[candidate.RomId]]))
            .OfType<ImportSourceTrackingProbe>().DistinctBy(probe => probe.Source.AbsolutePath).ToArray();
        var coverage = await index.ReadLooseTrackingCoverageStagedAsync(probes, ct);
        // The latest ordinary receipt can supplement incomplete stored coverage.
        var priorRoms = needingProof.Where(candidate => !coverage.TryGetValue(candidate.SourcePath, out var covered) ||
                !current[liveById[candidate.RomId]].All(covered.Contains))
            .Select(candidate => candidate.PriorRom).OfType<ImportSourcePriorRom>().Distinct().ToArray();
        var prior = await index.ReadPriorTrackedTitlesStagedAsync(priorRoms, ct);
        var reusable = new List<DeferredMember>();
        var priorTracking = new Dictionary<string, RetainedRomTrackingEvidence>(StringComparer.Ordinal);
        foreach (var candidate in present)
        {
            if (!current.TryGetValue(liveById[candidate.RomId], out var titles))
            {
                if (allowUnidentified)
                    reusable.Add(candidate);
            }
            else if (titles.Count == 0)
                reusable.Add(candidate);
            else
            {
                coverage.TryGetValue(candidate.SourcePath, out var stored);
                var covered = stored;
                if (candidate.PriorRom is { } history && prior.TryGetValue(history, out var audited))
                    covered = stored is null ? audited : titles.Where(title => stored.Contains(title) || audited.Contains(title)).ToHashSet();
                if (covered is null)
                    continue;

                if (titles.All(covered.Contains))
                    reusable.Add(candidate);
                else if (covered.Count > 0)
                    priorTracking.Add(candidate.JournalPath, new(candidate.RomId, covered));
            }
        }
        return new(reusable, priorTracking);
    }

    internal async Task<bool> TryRecordUnchangedOutcomesAsync(UploadJob job, ImportManifest manifest, bool allowUnidentified, CancellationToken ct)
    {
        // A DAT in this job can change ROM admission or add titles for tracking. A staged archive
        // can contain such a DAT without having been extracted.
        if ((!allowUnidentified || !job.ArchiveOnly) && manifest.Entries.Any(entry =>
                entry.Kind == ImportManifestEntryKind.Workspace || entry.Classification == FileType.Dat))
            return false;

        var members = Members(manifest);
        if (members.Any(member => member.LooseBytes is null && member.ArchiveOutcome is null))
            return false;
        var archiveOutcomes = members.Select(member => member.ArchiveOutcome).OfType<ImportSourceArchiveOutcome>().Distinct().ToArray();
        var ids = members.Select(member => member.RomId).Distinct().ToArray();
        using var scope = scopes.CreateScope();
        var unitOfWork = scope.ServiceProvider.GetRequiredService<IUnitOfWork>();
        await using var transaction = await unitOfWork.BeginTransactionAsync(ct);
        var index = scope.ServiceProvider.GetRequiredService<IImportSourceIndex>();
        var live = await index.LockLiveRomsStagedAsync(ids, ct);
        if (live.Count != ids.Length)
            return false;
        if (!allowUnidentified)
        {
            var hashes = live.Select(rom => rom.Sha1).Distinct().ToArray();
            var identified = await scope.ServiceProvider.GetRequiredService<IImportSourceCatalogMatchReader>().ReadIdentifiedAsync(hashes, ct);
            if (!hashes.All(identified.Contains))
                return false;
        }

        var archiveSizes = await index.ReadArchiveOutcomeSizesStagedAsync(archiveOutcomes, ct);
        if (archiveSizes.Count != archiveOutcomes.Length)
            return false;

        var now = clock.GetUtcNow();
        var outcomes = members.Select(member => JobItem.ForRom(job.Id, member.JournalPath,
            member.LooseBytes ?? archiveSizes[member.ArchiveOutcome!], RomIngestOutcome.Deduplicated,
            member.RomId, null, null, null, now, job.ArchiveOnly, JobItemReason.UnchangedSource).WithUploadIdentity()).ToArray();
        var items = scope.ServiceProvider.GetRequiredService<IJobItemRepository>();
        await items.AddRangeStagedAsync(outcomes, ct);
        try
        {
            await unitOfWork.FlushAsync(ct);
            // The source can change while database work is in flight. A mismatch rolls back
            // the staged receipts so copying can fall back to the current source bytes.
            foreach (var entry in manifest.UnchangedEntries())
            {
                ct.ThrowIfCancellationRequested();
                if (entry.Identity is null || PathImportFiles.ReadCacheIdentity(manifest.SourcePathOf(entry), clock) != entry.Identity)
                    return false;
            }
            await transaction.CommitAsync(ct);
        }
        catch (Exception error) when (error is not (OperationCanceledException or JobExecutionOwnershipLostException))
        {
            throw new UploadOutcomeUncertainException("The unchanged source outcomes were not acknowledged.", error);
        }
        return true;
    }
}
