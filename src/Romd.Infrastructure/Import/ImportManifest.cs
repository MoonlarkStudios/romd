using System.Text.Json;
using System.Text.Json.Serialization;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Jobs;

namespace Romd.Infrastructure.Import;

/// <summary>Where ingestion reads a staged entry's bytes.</summary>
[JsonConverter(typeof(JsonStringEnumConverter<ImportManifestEntryKind>))]
public enum ImportManifestEntryKind
{
    /// <summary>Copied into the job workspace. Version 2 entries carry no kind and are all copies.</summary>
    Workspace,

    /// <summary>Read in place from the source.</summary>
    Source,

    /// <summary>Resolved to already retained ROMs when staged.</summary>
    Unchanged
}

/// <summary>
///     One staged source file in an import manifest. Paths are stored root-relative (never
///     absolute) with '/' separators: <paramref name="SourceRelativePath" /> is relative to the
///     manifest's allowed root and is recombined with it at delete time;
///     <paramref name="WorkspaceRelativePath" /> joins the entry to the job's per-file
///     <see cref="Romd.Domain.Jobs.JobItem" /> provenance. <paramref name="SizeBytes" /> and
///     <paramref name="LastWriteTimeUtc" /> fingerprint the file as staged so a source that
///     changed after staging is never deleted.
/// </summary>
public sealed record ImportManifestEntry(
    string SourceRelativePath,
    string WorkspaceRelativePath,
    long SizeBytes,
    DateTime LastWriteTimeUtc)
{
    /// <summary>All workspace-relative leaf paths from a fully extracted archive.</summary>
    public IReadOnlyList<string>? ArchiveMembers { get; init; }

    /// <summary>The workspace-relative directory containing a copy-mode archive's leaf files.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ArchiveRoot { get; init; }

    /// <summary>The ROMs a cached source contributes. Archive paths are relative to <see cref="ArchiveRoot" />.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<ImportSourceMember>? UnchangedMembers { get; init; }

    /// <summary>The prior import whose outcomes measured these skipped archive members.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? UnchangedArchiveJobId { get; init; }

    /// <summary>An unchanged archive whose members still need admission after the import's DATs.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool DeferredArchive { get; init; }

    /// <summary>Ordinary extraction was chosen for this archive. Retained for redelivery.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool DeferredArchiveFallback { get; init; }

    /// <summary>The fallback finished extraction and proved the planned member paths.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool DeferredArchiveExtracted { get; init; }

    /// <summary>A loose ROM candidate to recheck after the DAT phase, leaving the source available on a miss.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? DeferredRomId { get; init; }

    /// <summary>The prior import that can prove which titles a deferred loose ROM already covered.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? DeferredPriorJobId { get; init; }

    /// <summary>A loose CD CHD to revalidate as one compound source after the DAT phase.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ImportSourceCd? DeferredCdSource { get; init; }

    /// <summary>An exact committed CD receipt to use when the indexed proof cannot be reused.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ImportSourceCdRecovery? DeferredCdRecovery { get; init; }

    /// <summary>
    ///     Where ingestion reads this entry. A version 2 entry has no kind and deserializes as
    ///     <see cref="ImportManifestEntryKind.Workspace" />, the copy every version 2 import made.
    /// </summary>
    public ImportManifestEntryKind Kind { get; init; }

    /// <summary>The original's identity for a source read in place or a cache-eligible archive copy.</summary>
    public SourceFileIdentity? Identity { get; init; }

    /// <summary>Staging checked the opened file's filesystem and allows its native identity in the cross-run index.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool StableSourceIdentity { get; init; }

    internal ImportSourceFingerprint? SourceFingerprint() =>
        Identity is { } identity && StableSourceIdentity
            ? ImportSourceFingerprint.From(identity.SizeBytes, identity.LastWriteTimeUtc,
                identity.Device, identity.Inode, identity.ChangeTimeNanoseconds, inodesAreStable: true)
            : null;

    /// <summary>
    ///     How staging classified a <see cref="ImportManifestEntryKind.Source" /> entry. Ingestion reuses it on
    ///     every delivery and never re-reads an original to classify it.
    /// </summary>
    [JsonConverter(typeof(JsonStringEnumConverter<FileType>))]
    public FileType? Classification { get; init; }
}

/// <summary>
///     Path-import source manifest (version 3), written in copy and move mode. Lives outside the
///     job workspace (a "{jobId:N}.import.json" sibling under temp/jobs) so workspace cleanup can
///     never delete it and the classifier never ingests it. <see cref="AllowedRoot" /> is the
///     configured allowed import root that contained the source at staging time; every entry path
///     is stored relative to it. Orphaned manifests are resolved or aged out by the orphaned-job
///     cleanup.
/// </summary>
public sealed record ImportManifest(
    int Version,
    string AllowedRoot,
    string SourceRoot,
    bool Move,
    IReadOnlyList<ImportManifestEntry> Entries)
{
    public const int CurrentVersion = 3;

    /// <summary>Written before entry kinds; imports in flight across the upgrade still resume and clean up.</summary>
    private const int WorkspaceOnlyVersion = 2;

    [JsonIgnore]
    public bool IsSupportedVersion => Version is WorkspaceOnlyVersion or CurrentVersion;

    public bool ServerFolder { get; init; }

    /// <summary>Copying issues to restore if skipped outcomes committed before the phase checkpoint.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<JobError>? StagingIssues { get; init; }

    /// <summary>
    ///     The source folder's device and inode at staging, recorded only for reads in place: the
    ///     device so a remounted share still matches its originals, the inode so the folder itself,
    ///     emptied by deleting its originals, is never taken for an empty mount point.
    /// </summary>
    [JsonIgnore]
    public SourceRootIdentity? StagedRoot { get; init; }

    // Stored as the two flat fields version 3 has always written, so manifests in flight read back unchanged.
    [JsonInclude]
    private ulong? SourceRootDevice
    {
        get => StagedRoot?.Device;
        init => StagedRoot = SourceRootIdentity.Recorded(value, StagedRoot?.Inode);
    }

    [JsonInclude]
    private ulong? SourceRootInode
    {
        get => StagedRoot?.Inode;
        init => StagedRoot = SourceRootIdentity.Recorded(StagedRoot?.Device, value);
    }

    /// <summary>The import's source folder; while it is missing, reads in place defer instead of failing.</summary>
    internal string SourceDirectory() => Path.GetFullPath(Path.Combine(AllowedRoot, SourceRoot));

    /// <summary>Entries ingestion reads in place from the source rather than from the workspace.</summary>
    internal IEnumerable<ImportManifestEntry> SourceEntries() =>
        IsSupportedVersion ? Entries.Where(entry => entry.Kind == ImportManifestEntryKind.Source) : [];

    internal IEnumerable<ImportManifestEntry> UnchangedEntries() =>
        IsSupportedVersion ? Entries.Where(entry => entry.Kind == ImportManifestEntryKind.Unchanged && !entry.DeferredArchive) : [];

    internal IEnumerable<ImportManifestEntry> DeferredArchives() =>
        IsSupportedVersion ? Entries.Where(entry => entry.Kind == ImportManifestEntryKind.Unchanged && entry.DeferredArchive) : [];

    internal IEnumerable<string> ReservedSourcePaths() =>
        SourceEntries().Select(entry => entry.WorkspaceRelativePath)
            .Concat(UnchangedEntries().Select(entry => entry.ArchiveRoot ?? entry.WorkspaceRelativePath))
            .Concat(DeferredArchives().SelectMany(entry => new[] { entry.WorkspaceRelativePath, entry.ArchiveRoot! }));

    internal string SourcePathOf(ImportManifestEntry entry) => Path.GetFullPath(Path.Combine(AllowedRoot, entry.SourceRelativePath));

    internal bool ShouldIndex(UploadJob job) =>
        IsSupportedVersion && !Move && !ServerFolder && !job.ImportMove && job.ImportSourcePath is { } source &&
        Path.TrimEndingDirectorySeparator(SourceDirectory()) == Path.TrimEndingDirectorySeparator(Path.GetFullPath(source));

    public static string PathFor(string dataDirectory, Guid jobId) =>
        PathForWorkspace(Path.Combine(dataDirectory, "temp", "jobs", jobId.ToString("N")));

    internal static string PathForWorkspace(string workspace) =>
        Path.TrimEndingDirectorySeparator(workspace) + ".import.json";

    /// <summary>Normalizes a relative path to '/' separators for storage and joining.</summary>
    public static string NormalizeRelativePath(string relativePath) =>
        relativePath.Replace(Path.DirectorySeparatorChar, '/');

    public static async Task WriteAsync(string path, ImportManifest manifest, CancellationToken ct) =>
        await WriteOwnedAsync(File.Create(path), manifest, ct);

    internal static async Task WriteCheckpointAsync(string path, ImportManifest manifest, CancellationToken ct)
    {
        string pending = path + ".pending";
        await using (var stream = File.Create(pending))
        {
            await JsonSerializer.SerializeAsync(stream, manifest, cancellationToken: ct);
            stream.Flush(flushToDisk: true);
        }
        ct.ThrowIfCancellationRequested();
        File.Move(pending, path, overwrite: true);
    }

    internal async Task<IReadOnlyDictionary<string, SourceFileIdentity>> ReadCopyArchiveIdentitiesAsync(string workspace, CancellationToken ct)
    {
        var copies = await PathImportCopyJournal.ReadAsync(workspace, ct);
        var identities = new Dictionary<string, SourceFileIdentity>(StringComparer.Ordinal);
        foreach (var entry in Entries)
        {
            ct.ThrowIfCancellationRequested();
            if (entry is { Kind: ImportManifestEntryKind.Workspace, StableSourceIdentity: true, Identity: not null } &&
                copies.TryGetValue(entry.WorkspaceRelativePath, out var copy) && copy.StableSourceIdentity &&
                copy.SourceRelativePath == entry.SourceRelativePath && copy.Identity == entry.Identity &&
                copy.Destination is { Device: not null, Inode: not null, ChangeTimeNanoseconds: not null } destination)
                identities.Add(entry.WorkspaceRelativePath.Replace('/', Path.DirectorySeparatorChar), destination);
        }
        return identities;
    }

    internal async Task RecordArchiveMembersAsync(
        string path, string workspace, IReadOnlyDictionary<string, string> archiveRoots, CancellationToken ct)
    {
        if (archiveRoots.Count == 0)
            return;

        var entries = new List<ImportManifestEntry>(Entries.Count);
        foreach (var entry in Entries)
        {
            ct.ThrowIfCancellationRequested();
            if (!archiveRoots.TryGetValue(entry.WorkspaceRelativePath.Replace('/', Path.DirectorySeparatorChar), out string? target))
            {
                entries.Add(entry);
                continue;
            }

            var files = Directory.EnumerateFiles(Path.Combine(workspace, target), "*", SearchOption.AllDirectories)
                .Select(file => NormalizeRelativePath(Path.GetRelativePath(workspace, file))).ToArray();
            entries.Add(entry with
            {
                ArchiveMembers = files,
                ArchiveRoot = Move ? null : NormalizeRelativePath(target)
            });
        }

        // Move cleanup can recover its roots from the extraction journal. A copy import uses these
        // members for recording only in the worker delivery that completed their extraction.
        await WriteCheckpointAsync(path, this with { Entries = entries }, ct);
    }

    internal static async Task WriteOwnedAsync(Stream stream, ImportManifest manifest, CancellationToken ct)
    {
        Exception? primary = null;
        try
        {
            await JsonSerializer.SerializeAsync(stream, manifest, cancellationToken: ct);
        }
        catch (Exception error)
        {
            primary = error;
            throw;
        }
        finally
        {
            try
            {
                await stream.DisposeAsync();
            }
            catch when (primary is not null)
            {
                // Preserve the serialization/write fault and its cancellation token through cleanup.
            }
        }
    }

    public static async Task<ImportManifest?> ReadAsync(string path, CancellationToken ct)
    {
        if (!File.Exists(path))
        {
            return null;
        }

        await using var stream = File.OpenRead(path);
        return await JsonSerializer.DeserializeAsync<ImportManifest>(stream, cancellationToken: ct);
    }
}
