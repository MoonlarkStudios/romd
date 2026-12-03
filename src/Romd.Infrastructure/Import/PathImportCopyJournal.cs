using System.Text.Json;
using System.Text.Json.Serialization;

namespace Romd.Infrastructure.Import;

/// <summary>
///     The workspace copies a path import completed, kept beside the job workspace
///     ("{jobId:N}.copies.json") so neither classification nor workspace cleanup sees it. Each line
///     records one copy after its bytes were flushed to disk and renamed into place: its workspace
///     and source paths, the source's full identity when it was read and the renamed copy's own
///     identity, so a copy is trusted only while both still match. A line reaches the
///     operating system before staging moves on, so a worker kill loses at most the copy in flight.
///     The log is never synced: a power loss can only drop records, and a copy without a record is
///     copied again. An unterminated final line is an append that never finished; a line that does
///     not parse is ignored the same way. Each attempt publishes the records it keeps by atomic
///     replacement before it appends.
/// </summary>
internal sealed class PathImportCopyJournal : IDisposable
{
    private readonly FileStream _log;
    private readonly Dictionary<string, CompletedCopy> _completed;

    private PathImportCopyJournal(FileStream log, Dictionary<string, CompletedCopy> completed)
    {
        _log = log;
        _completed = completed;
    }

    /// <summary>
    ///     One completed copy; paths are normalized to '/' separators. <see cref="Identity" /> is the
    ///     source's and <see cref="Destination" /> the renamed copy's. A record without a destination
    ///     identity cannot vouch for its copy. StableSourceIdentity records eligibility measured
    ///     before copying, so a retained copy cannot gain eligibility as the original ages.
    /// </summary>
    internal sealed record CompletedCopy(
        string WorkspaceRelativePath, string SourceRelativePath, SourceFileIdentity Identity, SourceFileIdentity? Destination,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool StableSourceIdentity = false);

    internal const string PartialCopiesExtension = ".partials";

    internal static string PathFor(string workspace) =>
        Path.TrimEndingDirectorySeparator(Path.GetFullPath(workspace)) + ".copies.json";

    /// <summary>
    ///     The job-owned directory beside the workspace ("{jobId:N}.partials") that holds copies
    ///     still being written. It shares the workspace's filesystem under temp/jobs, so renaming a
    ///     finished copy into the workspace is atomic, and its names never meet a planned path.
    /// </summary>
    internal static string PartialCopiesFor(string workspace) =>
        Path.TrimEndingDirectorySeparator(Path.GetFullPath(workspace)) + PartialCopiesExtension;

    /// <summary>Removes the copies an attempt left unfinished.</summary>
    internal static void DeletePartialCopies(string workspace)
    {
        string partials = PartialCopiesFor(workspace);
        if (Directory.Exists(partials))
            Directory.Delete(partials, recursive: true);
    }

    /// <summary>Removes the journal and the partial copies; the partial copies go first, so a journal outlives them.</summary>
    internal static void Delete(string workspace)
    {
        DeletePartialCopies(workspace);
        string path = PathFor(workspace);
        File.Delete(path);
        File.Delete(path + ".pending");
    }

    /// <summary>
    ///     A recorded file, source or copy, is unchanged only when every part of its identity
    ///     matches. Size and mtime alone miss a same-size rewrite that restores mtime, so an identity
    ///     without device, inode or change time never matches.
    /// </summary>
    internal static bool StillMatches(SourceFileIdentity recorded, SourceFileIdentity current) =>
        recorded is { Device: not null, Inode: not null, ChangeTimeNanoseconds: not null } && recorded == current;

    /// <summary>The records an earlier attempt left, the last record for each workspace path winning.</summary>
    internal static async Task<IReadOnlyDictionary<string, CompletedCopy>> ReadAsync(string workspace, CancellationToken ct)
    {
        var records = new Dictionary<string, CompletedCopy>(StringComparer.Ordinal);
        string path = PathFor(workspace);
        if (!File.Exists(path))
            return records;
        byte[] content = await File.ReadAllBytesAsync(path, ct);
        int start = 0;
        for (int end = Array.IndexOf(content, (byte)'\n'); end >= 0; end = Array.IndexOf(content, (byte)'\n', start))
        {
            if (Parse(content.AsSpan(start, end - start)) is { } record)
                records[record.WorkspaceRelativePath] = record;
            start = end + 1;
        }
        return records;
    }

    /// <summary>Publishes the kept records as this attempt's journal and opens it for appending.</summary>
    internal static async Task<PathImportCopyJournal> StartAsync(
        string workspace, IEnumerable<CompletedCopy> kept, CancellationToken ct)
    {
        var completed = kept.ToDictionary(copy => copy.WorkspaceRelativePath, StringComparer.Ordinal);
        string path = PathFor(workspace);
        string pending = path + ".pending";
        await using (var replacement = new FileStream(pending, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            foreach (var copy in completed.Values)
                await replacement.WriteAsync(Line(copy), ct);
        }
        File.Move(pending, path, overwrite: true);
        return new PathImportCopyJournal(new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.Read), completed);
    }

    /// <summary>The copy an earlier attempt completed at this workspace path and staging kept.</summary>
    internal CompletedCopy? Find(string workspaceRelativePath) => _completed.GetValueOrDefault(workspaceRelativePath);

    internal long CompletedBytes => _completed.Values.Sum(copy => copy.Identity.SizeBytes);

    /// <summary>Records a copy that is already in place; it reaches the operating system before this returns.</summary>
    internal async Task RecordAsync(CompletedCopy copy, CancellationToken ct)
    {
        await _log.WriteAsync(Line(copy), ct);
        await _log.FlushAsync(ct);
        _completed[copy.WorkspaceRelativePath] = copy;
    }

    public void Dispose() => _log.Dispose();

    private static byte[] Line(CompletedCopy copy) => [.. JsonSerializer.SerializeToUtf8Bytes(copy), (byte)'\n'];

    private static CompletedCopy? Parse(ReadOnlySpan<byte> line)
    {
        try
        {
            return JsonSerializer.Deserialize<CompletedCopy>(line) is
            { WorkspaceRelativePath: not null, SourceRelativePath: not null, Identity: not null } record
                ? record
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
