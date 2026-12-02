using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;

namespace Romd.Infrastructure.Jobs.Executors;

/// <summary>Commits the outcomes that let a staged import dispense with unchanged source bytes.</summary>
internal sealed class ImportSourceSkips(IServiceScopeFactory scopes, TimeProvider clock)
{
    internal sealed record Member(string JournalPath, int RomId, long? LooseBytes, ImportSourceArchiveOutcome? ArchiveOutcome);

    internal static IReadOnlyList<Member> Members(ImportManifest? manifest)
    {
        if (manifest is null)
            return [];
        var members = new List<Member>();
        foreach (var entry in manifest.UnchangedEntries())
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

    internal static void AssertOutcomes(IReadOnlyList<Member> members, IReadOnlyList<JobItem> outcomes)
    {
        var cached = outcomes.Where(item => item.Reason == JobItemReason.UnchangedSource)
            .ToDictionary(item => item.FileName, StringComparer.Ordinal);
        if (cached.Count != members.Count || members.Any(member => !cached.TryGetValue(member.JournalPath, out var outcome) ||
                outcome.Kind != JobItemKind.Rom || outcome.Outcome != JobItemOutcome.Deduplicated || outcome.RomFileId != member.RomId))
            throw new JobPermanentFailureException("The unchanged import source checkpoint disagrees with its durable outcomes.");
    }

    internal async Task<bool> TryRecordUnchangedOutcomesAsync(UploadJob job, ImportManifest manifest, bool allowUnidentified, CancellationToken ct)
    {
        // For restricted imports, a DAT in this job could change the meaning of a ROM before its
        // normal admission. A staged archive can contain such a DAT without having been extracted.
        if (!allowUnidentified && manifest.Entries.Any(entry =>
                entry.Kind == ImportManifestEntryKind.Workspace || entry.Classification == FileType.Dat))
            return false;
        foreach (var entry in manifest.UnchangedEntries())
        {
            ct.ThrowIfCancellationRequested();
            if (entry.Identity is null || PathImportFiles.ReadCacheIdentity(manifest.SourcePathOf(entry), clock) != entry.Identity)
                return false;
        }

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
            var identified = await scope.ServiceProvider.GetRequiredService<IRomCatalogMatchReader>().ReadIdentifiedAsync(hashes, ct);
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
            await transaction.CommitAsync(ct);
        }
        catch (Exception error) when (error is not (OperationCanceledException or JobExecutionOwnershipLostException))
        {
            throw new UploadOutcomeUncertainException("The unchanged source outcomes were not acknowledged.", error);
        }
        return true;
    }
}
