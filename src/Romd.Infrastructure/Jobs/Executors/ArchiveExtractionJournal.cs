using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Infrastructure.Import;

namespace Romd.Infrastructure.Jobs.Executors;

/// <summary>
/// Worker-owned recovery log, outside the uploaded namespace. The caller holds the
/// workspace execution lock throughout reading, extraction, checkpointing and cleanup.
/// The first line is the header (policy, opening budget and staged archive set), published
/// by atomic replacement. Every later line appends one transition of the queue head: its
/// chosen output path, then its completion with the remaining budget and the nested archives
/// it produced. Pending work is the archive set minus completions, replayed in queue order.
/// Each record reaches the operating system before the effect it authorizes, which covers
/// worker death; fsync runs about once a second and when the queue drains, so this is not a
/// power-loss guarantee. A version 1 checkpoint (one JSON document replaced at every
/// transition) is validated by its own rules and converted to an equivalent header by atomic
/// replacement before replay. An append that would pass the size cap instead compacts the log
/// the same way, into a header for the state that already includes that transition.
/// </summary>
internal sealed class ArchiveExtractionJournal : IDisposable
{
    private const int CurrentVersion = 2;
    private const int VersionOne = 1;
    internal const long DefaultMaxBytes = 64L * 1024 * 1024;
    private static readonly TimeSpan SyncInterval = TimeSpan.FromSeconds(1);
    private static readonly JsonSerializerOptions SerializerOptions =
        new() { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };

    private readonly ArchiveExtractionLimits _limits;
    private readonly long _maxBytes;
    private readonly Queue<ArchiveExtractionWork> _pending = new();
    private readonly HashSet<string> _pendingSources = new(StringComparer.Ordinal);
    private Dictionary<string, string>? _publishedRoots;
    private Dictionary<string, string>? _publishedSourcesByTarget;
    private string? _nextTarget;
    private FileStream? _log;
    private long _lastSync;

    private ArchiveExtractionJournal(Header header, ArchiveExtractionLimits limits, long maxBytes)
    {
        Workspace = header.Workspace;
        _limits = limits;
        _maxBytes = maxBytes;
        RemainingEntries = header.RemainingEntries;
        RemainingBytes = header.RemainingBytes;
        RecordsCopyArchiveRoots = header.RecordsCopyArchiveRoots == true;
        if (header.PublishedRoots is { } roots)
        {
            ValidatePublishedRoots(Workspace, roots, limits);
            _publishedRoots = new Dictionary<string, string>(roots, StringComparer.Ordinal);
        }
        if (RecordsCopyArchiveRoots)
        {
            _publishedSourcesByTarget = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var (source, output) in _publishedRoots ?? throw new JobPermanentFailureException(
                         "The extraction checkpoint has no published archive map."))
                if (!_publishedSourcesByTarget.TryAdd(output, source))
                    throw new JobPermanentFailureException("The extraction checkpoint repeats a published archive output.");
        }
        // A header converted from version 1 or compacted may carry nested work, the head's chosen
        // output path and an unfinished source cleanup.
        Enqueue(header.Archives, minimumDepth: 1, maximumDepth: int.MaxValue);
        if (header.DeferredArchive is { } deferred)
        {
            ValidateOutputPath(Workspace, deferred.Source, deferred.Target,
                "The deferred archive checkpoint has an invalid output path.");
            DeferredArchive = deferred;
        }
        if (header.Target is { } target)
            Apply(new TargetChosen(target));
        if (header.Cleanup is { } cleanup)
        {
            if (cleanup.Depth < 1 || cleanup.Size < 0 || _pendingSources.Contains(cleanup.Source))
                throw new JobPermanentFailureException("The extraction checkpoint contains invalid archive entries.");
            if (cleanup.Target is null)
                throw new JobPermanentFailureException("The extraction checkpoint has an invalid publication state.");
            ValidateOutputPath(Workspace, cleanup.Source, cleanup.Target, "The extraction checkpoint has an invalid output path.");
            Cleanup = cleanup;
        }
    }

    public string Workspace { get; }
    public long RemainingEntries { get; private set; }
    public long RemainingBytes { get; private set; }

    /// <summary>The queue head, carrying its journaled output path once one was chosen.</summary>
    public ArchiveExtractionWork? Next => _pending.TryPeek(out var head) ? head with { Target = _nextTarget } : null;

    /// <summary>The last completion while no later transition proves its source was unlinked.</summary>
    public ArchiveExtractionWork? Cleanup { get; private set; }

    public IReadOnlyDictionary<string, string>? PublishedRoots => _publishedRoots;
    public bool RecordsCopyArchiveRoots { get; private set; }
    // Required for recovery even when compaction removes optional source-index proof.
    internal DeferredArchivePath? DeferredArchive { get; private set; }

    internal static string PathFor(string workspace) =>
        Path.TrimEndingDirectorySeparator(Path.GetFullPath(workspace)) + ".extraction.json";

    internal static async Task<ArchiveExtractionJournal> CreateAsync(
        string workspace, ArchiveExtractionLimits limits, ExtractionBudget budget, IEnumerable<string> archives,
        bool recordArchiveRoots, long maxBytes, CancellationToken ct, bool recordCopyArchiveRoots = false)
    {
        var header = new Header(CurrentVersion, Path.GetFullPath(workspace), limits,
            budget.RemainingEntries, budget.RemainingBytes,
            recordArchiveRoots || recordCopyArchiveRoots ? new Dictionary<string, string>(StringComparer.Ordinal) : null,
            archives.Select(path => ArchiveExtractionWork.Create(workspace, path, 1)).ToList(),
            RecordsCopyArchiveRoots: recordCopyArchiveRoots ? true : null);
        await PublishHeaderAsync(PathFor(workspace), header, maxBytes, ct);
        return await OpenAsync(workspace, limits, maxBytes, ct)
            ?? throw new IOException("The extraction checkpoint disappeared after it was created.");
    }

    internal static async Task<ArchiveExtractionJournal?> OpenAsync(
        string workspace, ArchiveExtractionLimits limits, long maxBytes, CancellationToken ct)
    {
        string path = PathFor(workspace);
        if (!File.Exists(path))
            return null;
        var log = OpenLog(path);
        try
        {
            if (log.Length > maxBytes)
                throw new JobPermanentFailureException("The extraction checkpoint exceeds its size limit.");
            byte[] content = new byte[log.Length];
            await log.ReadExactlyAsync(content, ct);
            int headerLength = content.AsSpan().IndexOf((byte)'\n');
            if (headerLength < 0)
            {
                // A version 1 checkpoint is one JSON document without a line terminator.
                var converted = VersionOneCheckpoint.Read(workspace, limits, content).ToHeader();
                await log.DisposeAsync();
                await PublishHeaderAsync(path, converted, maxBytes, ct);
                return await OpenAsync(workspace, limits, maxBytes, ct)
                    ?? throw new IOException("The extraction checkpoint disappeared after it was converted.");
            }
            var journal = Replay(workspace, limits, maxBytes, content, headerLength, out int replayedLength);
            // An unterminated final line is an append interrupted before its effect began.
            log.SetLength(replayedLength);
            log.Seek(0, SeekOrigin.End);
            journal._log = log;
            journal._lastSync = Stopwatch.GetTimestamp();
            return journal;
        }
        catch
        {
            await log.DisposeAsync();
            throw;
        }
    }

    /// <summary>Records the head's output path before any output mutation and returns the updated head.</summary>
    internal async Task<ArchiveExtractionWork> RecordTargetAsync(string target, CancellationToken ct)
    {
        var transition = new TargetChosen(target);
        Apply(transition);
        await AppendAsync(transition, ct);
        return Next!;
    }

    /// <summary>Publishes the head's output, remaining budget and nested archives before its source is unlinked.</summary>
    internal async Task RecordCompletionAsync(
        long remainingEntries, long remainingBytes, List<ArchiveExtractionWork> nested, CancellationToken ct, bool complete = true)
    {
        var transition = new Completed(remainingEntries, remainingBytes, nested, RecordsCopyArchiveRoots ? complete : null);
        Apply(transition);
        await AppendAsync(transition, ct);
    }

    internal async Task EnqueueDeferredAsync(ArchiveExtractionWork work, string target, int stagedEntries, CancellationToken ct)
    {
        var transition = new DeferredArchiveQueued(work, target, stagedEntries);
        Apply(transition);
        await AppendAsync(transition, ct);
    }

    internal void Sync()
    {
        _log!.Flush(flushToDisk: true);
        _lastSync = Stopwatch.GetTimestamp();
    }

    internal void FinishSourceCleanup()
    {
        if (Cleanup is not { } item)
            return;
        string target = Resolve(Workspace, item.Target!);
        if (!Directory.Exists(target))
            throw new JobPermanentFailureException("A completed extraction output is missing; its source was retained.");
        string source = Resolve(Workspace, item.Source);
        if (File.Exists(source))
        {
            item.ValidateSource(Workspace);
            File.Delete(source);
        }
        Cleanup = null;
    }

    public void Dispose() => _log?.Dispose();

    internal static string Resolve(string workspace, string relative)
    {
        if (string.IsNullOrWhiteSpace(relative) || Path.IsPathRooted(relative))
            throw new JobPermanentFailureException("The extraction checkpoint has an invalid relative path.");
        string root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(workspace));
        string absolute = Path.GetFullPath(Path.Combine(root, relative));
        if (!absolute.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.Ordinal)
            || Path.GetRelativePath(root, absolute) != relative)
            throw new JobPermanentFailureException("The extraction checkpoint path escapes its workspace.");
        // Never delete or descend through links, including a link planted in an output tree.
        for (string? current = absolute; current is not null; current = Path.GetDirectoryName(current))
        {
            if (Path.Exists(current) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                throw new JobPermanentFailureException("Extraction cannot traverse symbolic links.");
            if (current == root)
                break;
        }
        return absolute;
    }

    private static ArchiveExtractionJournal Replay(
        string workspace, ArchiveExtractionLimits limits, long maxBytes, ReadOnlySpan<byte> content,
        int headerLength, out int replayedLength)
    {
        var header = Parse<Header>(content[..headerLength]);
        if (header.Version != CurrentVersion || header.Workspace != Path.GetFullPath(workspace)
            || header.Limits != limits || header.Archives is null)
            throw new JobPermanentFailureException("The extraction checkpoint does not match this workspace or policy.");
        ValidateBudget(header.RemainingEntries, header.RemainingBytes, limits);
        var journal = new ArchiveExtractionJournal(header, limits, maxBytes);

        replayedLength = headerLength + 1;
        for (int length; (length = content[replayedLength..].IndexOf((byte)'\n')) >= 0; replayedLength += length + 1)
            journal.Apply(Parse<Transition>(content.Slice(replayedLength, length)));
        return journal;
    }

    private void Apply(Transition transition)
    {
        if (transition is DeferredArchiveQueued deferred)
        {
            if (_pending.Count != 0 || deferred.StagedEntries < 1 || deferred.StagedEntries > RemainingEntries)
                throw new JobPermanentFailureException("A deferred archive cannot fit the remaining extraction entry budget.");
            ValidateOutputPath(Workspace, deferred.Work.Source, deferred.Target,
                "The deferred archive checkpoint has an invalid output path.");
            Enqueue([deferred.Work], minimumDepth: 1, maximumDepth: 1);
            RemainingEntries -= deferred.StagedEntries;
            _nextTarget = deferred.Target;
            DeferredArchive = new(deferred.Work.Source, deferred.Target);
            Cleanup = null;
            return;
        }

        if (!_pending.TryPeek(out var head))
            throw new JobPermanentFailureException("The extraction checkpoint has an invalid publication state.");
        switch (transition)
        {
            case TargetChosen { Target: var target } when _nextTarget is null:
                ValidateOutputPath(Workspace, head.Source, target, "The extraction checkpoint has an invalid output path.");
                _nextTarget = target;
                Cleanup = null;
                break;
            case Completed { Nested: not null } completed when _nextTarget is not null:
                ValidateBudget(completed.RemainingEntries, completed.RemainingBytes, _limits);
                var published = head with { Target = _nextTarget };
                PublishArchiveRoot(published, _nextTarget, completed.Complete);
                _pending.Dequeue();
                _pendingSources.Remove(published.Source);
                _nextTarget = null;
                Enqueue(completed.Nested, published.Depth + 1, published.Depth + 1);
                RemainingEntries = completed.RemainingEntries;
                RemainingBytes = completed.RemainingBytes;
                Cleanup = published;
                break;
            default:
                throw new JobPermanentFailureException("The extraction checkpoint has an invalid publication state.");
        }
    }

    private void PublishArchiveRoot(ArchiveExtractionWork archive, string output, bool? complete)
    {
        if (_publishedRoots is null)
            return;

        if (archive.Depth == 1)
        {
            // Older transfer checkpoints used strict extraction. A copy checkpoint needs positive proof.
            if (RecordsCopyArchiveRoots && complete != true)
                return;
            if (!_publishedRoots.TryAdd(archive.Source, output) || _publishedSourcesByTarget?.TryAdd(output, archive.Source) == false)
                throw new JobPermanentFailureException("The extraction checkpoint has an invalid published archive.");
            return;
        }

        if (_publishedSourcesByTarget is null || complete == true)
            return;

        // A partial nested archive makes its top-level source incomplete as well.
        for (string? ancestor = Path.GetDirectoryName(archive.Source); !string.IsNullOrEmpty(ancestor); ancestor = Path.GetDirectoryName(ancestor))
        {
            if (!_publishedSourcesByTarget.Remove(ancestor, out string? source))
                continue;
            _publishedRoots.Remove(source);
            break;
        }
    }

    private void Enqueue(IEnumerable<ArchiveExtractionWork> archives, int minimumDepth, int maximumDepth)
    {
        foreach (var item in archives)
        {
            if (item.Depth < minimumDepth || item.Depth > maximumDepth || item.Size < 0 || item.Target is not null
                || !_pendingSources.Add(item.Source))
                throw new JobPermanentFailureException("The extraction checkpoint contains invalid archive entries.");
            Resolve(Workspace, item.Source);
            _pending.Enqueue(item);
        }
        if (_pending.Count > _limits.MaxTotalEntries)
            throw new JobPermanentFailureException("The extraction checkpoint does not match this workspace or policy.");
    }

    // Unbuffered: every append reaches the operating system before it returns.
    private static FileStream OpenLog(string path) =>
        new(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read, bufferSize: 0);

    private static async Task<Header> PublishHeaderAsync(string path, Header header, long maxBytes, CancellationToken ct)
    {
        byte[] line = SerializeLine(header);
        // Half the cap, so every compaction leaves room for at least as many appended bytes as it rewrote.
        if (line.Length > maxBytes / 2 && header.RecordsCopyArchiveRoots == true)
        {
            // Optional cache evidence cannot prevent an otherwise valid import from making progress.
            header = header with { PublishedRoots = null, RecordsCopyArchiveRoots = null };
            line = SerializeLine(header);
        }
        if (line.Length > maxBytes / 2)
            throw new JobPermanentFailureException("The extraction checkpoint exceeds its size limit.");
        string temporary = path + ".pending";
        await using (var stream = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            await stream.WriteAsync(line, ct);
            stream.Flush(flushToDisk: true);
        }
        ct.ThrowIfCancellationRequested();
        File.Move(temporary, path, overwrite: true);
        return header;
    }

    private async Task AppendAsync(Transition transition, CancellationToken ct)
    {
        byte[] line = SerializeLine(transition);
        if (_log!.Length + line.Length > _maxBytes)
        {
            await CompactAsync(ct);
            return;
        }
        await _log.WriteAsync(line, ct);
        if (Stopwatch.GetElapsedTime(_lastSync) >= SyncInterval)
            Sync();
    }

    /// <summary>
    /// Replaces the log with one header for the current state, which already includes the transition
    /// being recorded. A crash before the rename leaves the old log, which lacks only that transition
    /// and so authorizes none of its effects; after the rename the header carries it.
    /// </summary>
    private async Task CompactAsync(CancellationToken ct)
    {
        var header = new Header(CurrentVersion, Workspace, _limits, RemainingEntries, RemainingBytes, _publishedRoots,
            [.. _pending], _nextTarget, Cleanup, RecordsCopyArchiveRoots ? true : null, DeferredArchive);
        string path = PathFor(Workspace);
        await _log!.DisposeAsync();
        header = await PublishHeaderAsync(path, header, _maxBytes, ct);
        if (RecordsCopyArchiveRoots && header.RecordsCopyArchiveRoots != true)
        {
            RecordsCopyArchiveRoots = false;
            _publishedRoots = null;
            _publishedSourcesByTarget = null;
        }
        _log = OpenLog(path);
        _log.Seek(0, SeekOrigin.End);
        _lastSync = Stopwatch.GetTimestamp();
    }

    private static void ValidateBudget(long remainingEntries, long remainingBytes, ArchiveExtractionLimits limits)
    {
        if (remainingEntries < 0 || remainingBytes < 0 || remainingEntries > limits.MaxTotalEntries)
            throw new JobPermanentFailureException("The extraction checkpoint does not match this workspace or policy.");
    }

    private static void ValidateOutputPath(string workspace, string source, string target, string error)
    {
        Resolve(workspace, source);
        Resolve(workspace, target);
        if (Path.GetDirectoryName(source) != Path.GetDirectoryName(target) || source == target)
            throw new JobPermanentFailureException(error);
    }

    private static void ValidatePublishedRoots(
        string workspace, Dictionary<string, string> roots, ArchiveExtractionLimits limits)
    {
        if (roots.Count > limits.MaxTotalEntries)
            throw new JobPermanentFailureException("The extraction checkpoint contains too many published archives.");
        foreach (var (source, target) in roots)
            ValidateOutputPath(workspace, source, target, "The extraction checkpoint has an invalid published archive.");
    }

    private static byte[] SerializeLine<T>(T value) =>
        [.. JsonSerializer.SerializeToUtf8Bytes(value, SerializerOptions), (byte)'\n'];

    private static T Parse<T>(ReadOnlySpan<byte> line) where T : class
    {
        try
        {
            return JsonSerializer.Deserialize<T>(line, SerializerOptions) ?? throw new JsonException("Empty record.");
        }
        catch (Exception ex) when (ex is JsonException or NotSupportedException)
        {
            throw new JobPermanentFailureException($"The extraction checkpoint is invalid: {ex.Message}");
        }
    }

    private sealed record Header(
        int Version,
        string Workspace,
        ArchiveExtractionLimits Limits,
        long RemainingEntries,
        long RemainingBytes,
        Dictionary<string, string>? PublishedRoots,
        List<ArchiveExtractionWork> Archives,
        string? Target = null,
        ArchiveExtractionWork? Cleanup = null,
        bool? RecordsCopyArchiveRoots = null,
        DeferredArchivePath? DeferredArchive = null);

    internal sealed record DeferredArchivePath(string Source, string Target);

    /// <summary>The version 1 checkpoint, read only to convert a workspace checkpointed by an older worker.</summary>
    private sealed record VersionOneCheckpoint(
        int Version,
        string Workspace,
        ArchiveExtractionLimits Limits,
        long RemainingEntries,
        long RemainingBytes,
        List<ArchiveExtractionWork> Pending,
        ArchiveExtractionWork? Cleanup)
    {
        private const long MaxBytes = 32L * 1024 * 1024;

        public Dictionary<string, string>? PublishedRoots { get; init; }

        internal static VersionOneCheckpoint Read(string workspace, ArchiveExtractionLimits limits, byte[] content)
        {
            if (content.Length > MaxBytes)
                throw new JobPermanentFailureException("The extraction checkpoint exceeds its size limit.");
            var state = Parse<VersionOneCheckpoint>(content);
            if (state.Version != VersionOne || state.Workspace != Path.GetFullPath(workspace)
                || state.Limits != limits || state.RemainingEntries < 0 || state.RemainingBytes < 0
                || state.RemainingEntries > limits.MaxTotalEntries || state.Pending is null
                || state.Pending.Count > limits.MaxTotalEntries)
                throw new JobPermanentFailureException("The extraction checkpoint does not match this workspace or policy.");

            var paths = new HashSet<string>(StringComparer.Ordinal);
            foreach (var item in state.Pending.Concat(state.Cleanup is { } cleanup ? [cleanup] : []))
            {
                if (item.Depth < 1 || item.Size < 0 || !paths.Add(item.Source))
                    throw new JobPermanentFailureException("The extraction checkpoint contains invalid archive entries.");
                Resolve(workspace, item.Source);
                if (item.Target is not null)
                    ValidateOutputPath(workspace, item.Source, item.Target, "The extraction checkpoint has an invalid output path.");
            }
            if (state.Pending.Skip(1).Any(item => item.Target is not null)
                || state.Cleanup is { Target: null })
                throw new JobPermanentFailureException("The extraction checkpoint has an invalid publication state.");
            if (state.PublishedRoots is { } roots)
                ValidatePublishedRoots(workspace, roots, limits);
            return state;
        }

        /// <summary>The equivalent header: pending order, head output path, quota, published roots and cleanup.</summary>
        internal Header ToHeader() =>
            new(CurrentVersion, Workspace, Limits, RemainingEntries, RemainingBytes, PublishedRoots,
                [.. Pending.Select(item => item with { Target = null })], Pending.FirstOrDefault()?.Target, Cleanup);
    }

    [JsonPolymorphic(TypeDiscriminatorPropertyName = "Kind")]
    [JsonDerivedType(typeof(TargetChosen), "Target")]
    [JsonDerivedType(typeof(Completed), "Completed")]
    [JsonDerivedType(typeof(DeferredArchiveQueued), "deferred-archive")]
    private abstract record Transition;

    private sealed record TargetChosen(string Target) : Transition;

    private sealed record DeferredArchiveQueued(ArchiveExtractionWork Work, string Target, int StagedEntries) : Transition;

    private sealed record Completed(long RemainingEntries, long RemainingBytes, List<ArchiveExtractionWork> Nested, bool? Complete = null)
        : Transition;
}

internal sealed record ArchiveExtractionWork(string Source, int Depth, long Size, DateTime LastWriteTimeUtc, string? Target = null)
{
    internal static ArchiveExtractionWork Create(string root, string source, int depth)
    {
        var info = new FileInfo(source);
        return new(Path.GetRelativePath(root, source), depth, info.Length, info.LastWriteTimeUtc);
    }

    internal void ValidateSource(string root)
    {
        var info = new FileInfo(ArchiveExtractionJournal.Resolve(root, Source));
        if (!info.Exists || info.Length != Size || info.LastWriteTimeUtc != LastWriteTimeUtc)
            throw new JobPermanentFailureException("An archive changed or disappeared after extraction was checkpointed.");
    }
}
