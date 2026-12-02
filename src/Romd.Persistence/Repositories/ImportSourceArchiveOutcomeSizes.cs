using Romd.Admin.Application.Ingestion.Import;

namespace Romd.Persistence.Repositories;

/// <summary>Matches complete member-path suffixes by reading history once for each job and ROM pair.</summary>
internal sealed class ImportSourceArchiveOutcomeSizes
{
    private readonly Dictionary<(Guid JobId, int RomId), PathNode> _pairs = [];
    private readonly List<PathNode> _requested = [];

    internal ImportSourceArchiveOutcomeSizes(IEnumerable<ImportSourceArchiveOutcome> members)
    {
        foreach (var member in members)
        {
            if (!_pairs.TryGetValue((member.JobId, member.RomId), out var node))
                _pairs.Add((member.JobId, member.RomId), node = new());

            // Walk components from the leaf so a historical path probes only its own
            // suffixes, even when thousands of distinct members refer to one ROM.
            var path = member.MemberPath.AsSpan();
            for (int separator = path.LastIndexOf('/'); separator >= 0; separator = path.LastIndexOf('/'))
            {
                node = node.GetOrAdd(path[(separator + 1)..]);
                path = path[..separator];
            }
            node = node.GetOrAdd(path);
            if (node.Member is null)
            {
                node.Member = member;
                _requested.Add(node);
            }
        }
    }

    internal IEnumerable<(Guid JobId, int RomId)> Pairs => _pairs.Keys;

    internal void Observe(Guid jobId, int romId, string fileName, long size)
    {
        var node = _pairs[(jobId, romId)];
        var path = fileName.Replace(Path.DirectorySeparatorChar, '/').AsSpan();
        // A matching member must have a preceding archive root separator. Stop
        // before taking the first component of the historical workspace path.
        for (int separator = path.LastIndexOf('/'); separator > 0; separator = path.LastIndexOf('/'))
        {
            var child = node.Find(path[(separator + 1)..]);
            if (child is null)
                return;
            child.Observe(size);
            node = child;
            path = path[..separator];
        }
    }

    internal IReadOnlyDictionary<ImportSourceArchiveOutcome, long> Confirmed()
    {
        var confirmed = new Dictionary<ImportSourceArchiveOutcome, long>();
        foreach (var node in _requested)
            if (node.ConfirmedSize is long size)
                confirmed.Add(node.Member!, size);
        return confirmed;
    }

    private sealed class PathNode
    {
        private Dictionary<string, PathNode>? _children;
        private long? _size;
        private bool _ambiguous;

        internal ImportSourceArchiveOutcome? Member { get; set; }
        internal long? ConfirmedSize => _ambiguous ? null : _size;

        internal PathNode GetOrAdd(ReadOnlySpan<char> component)
        {
            _children ??= new(StringComparer.Ordinal);
            var children = _children.GetAlternateLookup<ReadOnlySpan<char>>();
            if (!children.TryGetValue(component, out var child))
                children[component] = child = new();
            return child;
        }

        internal PathNode? Find(ReadOnlySpan<char> component) =>
            _children is not null && _children.GetAlternateLookup<ReadOnlySpan<char>>().TryGetValue(component, out var child)
                ? child : null;

        internal void Observe(long size)
        {
            if (Member is null)
                return;
            if (size < 0 || _size is long existing && existing != size)
                _ambiguous = true;
            _size = size;
        }
    }
}
