using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Jobs;

namespace Romd.Infrastructure.Import;

/// <summary>Projects fully settled copy-mode sources into the cross-run import index.</summary>
internal static class ImportSourceIndexRecords
{
    internal static IReadOnlyList<ImportSourceRecord> Create(UploadJob job, ImportManifest manifest,
        IReadOnlyList<JobItem> outcomes, IReadOnlySet<string> exactReads, IReadOnlyDictionary<string, string>? freshArchiveRoots,
        CancellationToken ct, IReadOnlyDictionary<string, ImportSourceCd>? cdSources = null)
    {
        if (!manifest.ShouldIndex(job))
            return [];

        var successes = outcomes.Where(item => item is
        { Kind: JobItemKind.Rom, Outcome: JobItemOutcome.Ingested or JobItemOutcome.Deduplicated, RomFileId: > 0 })
            .ToDictionary(item => ImportManifest.NormalizeRelativePath(item.FileName), StringComparer.Ordinal);
        var cdOutcomes = cdSources is { Count: > 0 } ? outcomes.Where(item => item is
        { Kind: JobItemKind.Rom, Outcome: JobItemOutcome.Ingested or JobItemOutcome.Deduplicated, RomFileId: null, Reason: null })
            .ToDictionary(item => ImportManifest.NormalizeRelativePath(item.FileName), StringComparer.Ordinal) : null;
        bool trackingApplied = !job.ArchiveOnly && !job.TrackedOnly;
        var records = new List<ImportSourceRecord>();
        foreach (var entry in manifest.Entries)
        {
            ct.ThrowIfCancellationRequested();
            if (entry.SourceFingerprint() is not { } fingerprint)
                continue;
            if (entry.Kind == ImportManifestEntryKind.Source &&
                cdSources?.GetValueOrDefault(entry.WorkspaceRelativePath) is { } cd &&
                cdOutcomes?.GetValueOrDefault(entry.WorkspaceRelativePath) is { } outcome &&
                outcome.SizeBytes == entry.SizeBytes && outcome.MatchedTitleIds is [int title] && title == cd.Proof.TitleId)
            {
                records.Add(new(manifest.SourcePathOf(entry), entry.SourceRelativePath, fingerprint, cd.Members, trackingApplied)
                {
                    CdProof = cd.Proof
                });
                continue;
            }
            var members = entry.Kind switch
            {
                ImportManifestEntryKind.Source => LooseMembers(entry.WorkspaceRelativePath, exactReads, successes),
                ImportManifestEntryKind.Workspace => ArchiveMembers(entry, freshArchiveRoots, successes),
                ImportManifestEntryKind.Unchanged when entry.DeferredArchiveExtracted => ReimportedArchiveMembers(entry, successes),
                _ => null
            };
            if (members is not null)
            {
                records.Add(new(manifest.SourcePathOf(entry), entry.SourceRelativePath, fingerprint, members, trackingApplied)
                {
                    TrackingTitleIds = entry.Kind == ImportManifestEntryKind.Source && trackingApplied &&
                        successes[entry.WorkspaceRelativePath] is { ArchiveOnly: false, Reason: null or JobItemReason.KeptWithoutMatch } ordinary
                        ? ordinary.MatchedTitleIds : null
                });
            }
        }
        return records;
    }

    private static ImportSourceMember[]? LooseMembers(string path, IReadOnlySet<string> exactReads,
        IReadOnlyDictionary<string, JobItem> successes) =>
        exactReads.Contains(path) && successes.TryGetValue(path, out var item)
            ? [ImportSourceMember.LooseFile(item.RomFileId!.Value)]
            : null;

    private static IReadOnlyList<ImportSourceMember>? ReimportedArchiveMembers(ImportManifestEntry entry,
        IReadOnlyDictionary<string, JobItem> successes)
    {
        if (entry.ArchiveRoot is not { Length: > 0 } root || entry.UnchangedMembers is not { Count: > 0 } members)
            return null;
        foreach (var member in members)
            if (!successes.TryGetValue(root + "/" + member.MemberPath, out var outcome) ||
                outcome.RomFileId != member.RomId || outcome.Reason == JobItemReason.UnchangedSource)
                return null;
        return members;
    }

    private static ImportSourceMember[]? ArchiveMembers(ImportManifestEntry entry,
        IReadOnlyDictionary<string, string>? freshArchiveRoots, IReadOnlyDictionary<string, JobItem> successes)
    {
        if (entry.ArchiveRoot is not { Length: > 0 } root || entry.ArchiveMembers is not { Count: > 0 } leaves ||
            freshArchiveRoots is null ||
            !freshArchiveRoots.TryGetValue(entry.WorkspaceRelativePath.Replace('/', Path.DirectorySeparatorChar), out string? proofRoot) ||
            ImportManifest.NormalizeRelativePath(proofRoot) != root)
            return null;

        var members = new ImportSourceMember[leaves.Count];
        string prefix = root + "/";
        for (int i = 0; i < leaves.Count; i++)
        {
            string path = leaves[i];
            if (path.Length <= prefix.Length || !path.StartsWith(prefix, StringComparison.Ordinal) ||
                !successes.TryGetValue(path, out var item))
                return null;
            // The next run can choose a different extraction directory. Only the path inside it travels.
            members[i] = new(path[prefix.Length..], item.RomFileId!.Value);
        }
        return members;
    }
}
