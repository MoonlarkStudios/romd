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
/// power-loss guarantee.
/// </summary>
internal sealed class ArchiveExtractionJournal : IDisposable
{
    private const int CurrentVersion = 2;
    private const long MaxJournalBytes = 64L * 1024 * 1024;
    private static readonly TimeSpan SyncInterval = TimeSpan.FromSeconds(1);
    private static readonly JsonSerializerOptions SerializerOptions =
        new() { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };

    private readonly ArchiveExtractionLimits _limits;
    private readonly Queue<ArchiveExtractionWork> _pending = new();
    private readonly HashSet<string> _pendingSources = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string>? _publishedRoots;
    private string? _nextTarget;
    private FileStream? _log;
    private long _lastSync;

    private ArchiveExtractionJournal(Header header, ArchiveExtractionLimits limits)
    {
        Workspace = header.Workspace;
        _limits = limits;
        RemainingEntries = header.RemainingEntries;
        RemainingBytes = header.RemainingBytes;
        if (header.RecordArchiveRoots)
            _publishedRoots = new Dictionary<string, string>(StringComparer.Ordinal);
        Enqueue(header.Archives, depth: 1);
    }

    public string Workspace { get; }
    public long RemainingEntries { get; private set; }
    public long RemainingBytes { get; private set; }

    /// <summary>The queue head, carrying its journaled output path once one was chosen.</summary>
    public ArchiveExtractionWork? Next => _pending.TryPeek(out var head) ? head with { Target = _nextTarget } : null;

    /// <summary>The last completion while no later transition proves its source was unlinked.</summary>
    public ArchiveExtractionWork? Cleanup { get; private set; }

    public IReadOnlyDictionary<string, string>? PublishedRoots => _publishedRoots;

    internal static string PathFor(string workspace) =>
        Path.TrimEndingDirectorySeparator(Path.GetFullPath(workspace)) + ".extraction.json";

    internal static async Task<ArchiveExtractionJournal> CreateAsync(
        string workspace, ArchiveExtractionLimits limits, ExtractionBudget budget, IEnumerable<string> archives,
        bool recordArchiveRoots, CancellationToken ct)
    {
        var header = new Header(CurrentVersion, Path.GetFullPath(workspace), limits,
            budget.RemainingEntries, budget.RemainingBytes, recordArchiveRoots,
            archives.Select(path => ArchiveExtractionWork.Create(workspace, path, 1)).ToList());
        string path = PathFor(workspace);
        string temporary = path + ".pending";
        await using (var stream = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            await stream.WriteAsync(SerializeLine(header), ct);
            stream.Flush(flushToDisk: true);
        }
        ct.ThrowIfCancellationRequested();
        File.Move(temporary, path, overwrite: true);
        return await OpenAsync(workspace, limits, ct)
            ?? throw new IOException("The extraction checkpoint disappeared after it was created.");
    }

    internal static async Task<ArchiveExtractionJournal?> OpenAsync(
        string workspace, ArchiveExtractionLimits limits, CancellationToken ct)
    {
        string path = PathFor(workspace);
        if (!File.Exists(path))
            return null;
        // Unbuffered: every append reaches the operating system before it returns.
        var log = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read, bufferSize: 0);
        try
        {
            if (log.Length > MaxJournalBytes)
                throw new JobPermanentFailureException("The extraction checkpoint exceeds its size limit.");
            byte[] content = new byte[log.Length];
            await log.ReadExactlyAsync(content, ct);
            var journal = Replay(workspace, limits, content, out int replayedLength);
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
        long remainingEntries, long remainingBytes, List<ArchiveExtractionWork> nested, CancellationToken ct)
    {
        var transition = new Completed(remainingEntries, remainingBytes, nested);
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
        string workspace, ArchiveExtractionLimits limits, ReadOnlySpan<byte> content, out int replayedLength)
    {
        int headerLength = content.IndexOf((byte)'\n');
        if (headerLength < 0)
            throw new JobPermanentFailureException("The extraction checkpoint is invalid: its header is incomplete.");
        var header = Parse<Header>(content[..headerLength]);
        if (header.Version != CurrentVersion || header.Workspace != Path.GetFullPath(workspace)
            || header.Limits != limits || header.Archives is null)
            throw new JobPermanentFailureException("The extraction checkpoint does not match this workspace or policy.");
        ValidateBudget(header.RemainingEntries, header.RemainingBytes, limits);
        var journal = new ArchiveExtractionJournal(header, limits);

        replayedLength = headerLength + 1;
        for (int length; (length = content[replayedLength..].IndexOf((byte)'\n')) >= 0; replayedLength += length + 1)
            journal.Apply(Parse<Transition>(content.Slice(replayedLength, length)));
        return journal;
    }

    private void Apply(Transition transition)
    {
        if (!_pending.TryPeek(out var head))
            throw new JobPermanentFailureException("The extraction checkpoint has an invalid publication state.");
        switch (transition)
        {
            case TargetChosen { Target: var target } when _nextTarget is null:
                Resolve(Workspace, target);
                if (Path.GetDirectoryName(head.Source) != Path.GetDirectoryName(target) || head.Source == target)
                    throw new JobPermanentFailureException("The extraction checkpoint has an invalid output path.");
                _nextTarget = target;
                Cleanup = null;
                break;
            case Completed { Nested: not null } completed when _nextTarget is not null:
                ValidateBudget(completed.RemainingEntries, completed.RemainingBytes, _limits);
                var published = head with { Target = _nextTarget };
                if (published.Depth == 1 && _publishedRoots?.TryAdd(published.Source, _nextTarget) == false)
                    throw new JobPermanentFailureException("The extraction checkpoint has an invalid published archive.");
                _pending.Dequeue();
                _pendingSources.Remove(published.Source);
                _nextTarget = null;
                Enqueue(completed.Nested, published.Depth + 1);
                RemainingEntries = completed.RemainingEntries;
                RemainingBytes = completed.RemainingBytes;
                Cleanup = published;
                break;
            default:
                throw new JobPermanentFailureException("The extraction checkpoint has an invalid publication state.");
        }
    }

    private void Enqueue(IEnumerable<ArchiveExtractionWork> archives, int depth)
    {
        foreach (var item in archives)
        {
            if (item.Depth != depth || item.Size < 0 || item.Target is not null || !_pendingSources.Add(item.Source))
                throw new JobPermanentFailureException("The extraction checkpoint contains invalid archive entries.");
            Resolve(Workspace, item.Source);
            _pending.Enqueue(item);
        }
        if (_pending.Count > _limits.MaxTotalEntries)
            throw new JobPermanentFailureException("The extraction checkpoint does not match this workspace or policy.");
    }

    private async Task AppendAsync(Transition transition, CancellationToken ct)
    {
        byte[] line = SerializeLine(transition);
        if (_log!.Length + line.Length > MaxJournalBytes)
            throw new JobPermanentFailureException("The extraction checkpoint exceeds its size limit.");
        await _log.WriteAsync(line, ct);
        if (Stopwatch.GetElapsedTime(_lastSync) >= SyncInterval)
            Sync();
    }

    private static void ValidateBudget(long remainingEntries, long remainingBytes, ArchiveExtractionLimits limits)
    {
        if (remainingEntries < 0 || remainingBytes < 0 || remainingEntries > limits.MaxTotalEntries)
            throw new JobPermanentFailureException("The extraction checkpoint does not match this workspace or policy.");
    }

    private static byte[] SerializeLine<T>(T value)
    {
        byte[] line = [.. JsonSerializer.SerializeToUtf8Bytes(value, SerializerOptions), (byte)'\n'];
        if (line.Length > MaxJournalBytes)
            throw new JobPermanentFailureException("The extraction checkpoint exceeds its size limit.");
        return line;
    }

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
        bool RecordArchiveRoots,
        List<ArchiveExtractionWork> Archives);

    [JsonPolymorphic(TypeDiscriminatorPropertyName = "Kind")]
    [JsonDerivedType(typeof(TargetChosen), "Target")]
    [JsonDerivedType(typeof(Completed), "Completed")]
    private abstract record Transition;

    private sealed record TargetChosen(string Target) : Transition;

    private sealed record Completed(long RemainingEntries, long RemainingBytes, List<ArchiveExtractionWork> Nested) : Transition;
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
