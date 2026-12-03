using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Rom.Commands.IngestRom;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;

namespace Romd.Infrastructure.Jobs.Executors;

public sealed partial class UploadJobExecutor
{
    private async Task<(ImportManifest Manifest, IReadOnlyList<JobItem> Reused)> ResolveDeferredArchivesAsync(UploadJob job, string workspace,
        ImportManifest manifest, HashSet<(JobItemKind Kind, string Path)> completed, List<IngestInput> roms,
        bool allowUnidentified, Dictionary<string, RetainedRomTrackingEvidence> tracking, CancellationToken ct)
    {
        var entries = manifest.Entries.ToArray();
        string manifestPath = ImportManifest.PathForWorkspace(workspace);
        var reused = new List<JobItem>();
        for (int i = 0; i < entries.Length; i++)
        {
            ct.ThrowIfCancellationRequested();
            var entry = entries[i];
            if (!entry.DeferredArchive)
                continue;

            var members = ImportSourceSkips.ArchiveMembers(entry);
            var remaining = members.Where(member => !completed.Contains((JobItemKind.Rom, member.JournalPath))).ToArray();
            if (remaining.Length == 0)
                continue;
            if (remaining.Length != members.Count && !entry.DeferredArchiveFallback)
                throw new JobPermanentFailureException("A deferred archive has an incomplete set of durable outcomes.");

            var admission = await _sourceSkips.RecordDeferredArchiveAsync(job, manifest, entry, allowUnidentified, ct);
            if (admission.Reused.Count > 0)
            {
                reused.AddRange(admission.Reused);
                continue;
            }
            if (admission.PriorTracking is { } prior)
                foreach (var (path, evidence) in prior)
                    tracking.Add(path, evidence);

            if (!entry.DeferredArchiveFallback)
            {
                // Once ordinary extraction starts, redelivery finishes the same choice even if
                // the catalog would now permit reuse.
                entries[i] = entry = entry with { DeferredArchiveFallback = true };
                await ImportManifest.WriteCheckpointAsync(manifestPath, manifest with { Entries = entries }, ct);
            }

            string source = entry.WorkspaceRelativePath.Replace('/', Path.DirectorySeparatorChar);
            string root = entry.ArchiveRoot!.Replace('/', Path.DirectorySeparatorChar);
            var identity = entry.Identity ?? throw new JobPermanentFailureException("A deferred archive has no source identity.");
            if (!entry.DeferredArchiveExtracted)
            {
                try
                {
                    await _extraction.ExtractDeferredAsync(workspace, source, root, identity,
                        token => _staging.StageDeferredArchiveAsync(manifest, entry, workspace, token), ct);
                }
                catch (IOException error) when (error is not PathTooLongException)
                {
                    throw new UploadOutcomeUncertainException("Could not finish extracting a deferred archive.", error);
                }
            }
            string extracted = ArchiveExtractionJournal.Resolve(workspace, root);
            var paths = Directory.EnumerateFiles(extracted, "*", SearchOption.AllDirectories)
                .Select(path => Path.GetRelativePath(workspace, path)).ToHashSet(StringComparer.Ordinal);
            if (!paths.SetEquals(members.Select(member => member.JournalPath)))
                throw new JobPermanentFailureException("A deferred archive no longer produced its planned member paths.");

            if (!entry.DeferredArchiveExtracted)
            {
                entries[i] = entry with { DeferredArchiveExtracted = true };
                await ImportManifest.WriteCheckpointAsync(manifestPath, manifest with { Entries = entries }, ct);
            }

            foreach (var member in remaining)
            {
                var input = new IngestInput(ArchiveExtractionJournal.Resolve(workspace, member.JournalPath),
                    member.JournalPath, null);
                if (await ClassifyAsync(input, ct) != FileType.Rom)
                    throw new JobPermanentFailureException("A deferred archive's planned ROM member changed classification.");
                roms.Add(input);
            }
        }
        return (manifest with { Entries = entries }, reused);
    }

    private static HashSet<string> DeferredWorkspacePaths(ImportManifest? manifest) =>
        (manifest?.DeferredArchives() ?? []).SelectMany(entry => new[] { entry.WorkspaceRelativePath, entry.ArchiveRoot! })
        .Select(path => path.Replace('/', Path.DirectorySeparatorChar)).ToHashSet(StringComparer.Ordinal);

    private static bool IsDeferredWorkspacePath(string relativePath, HashSet<string> deferred)
    {
        if (deferred.Count == 0)
            return false;
        for (string? path = relativePath; !string.IsNullOrEmpty(path); path = Path.GetDirectoryName(path))
            if (deferred.Contains(path))
                return true;
        return false;
    }
}
