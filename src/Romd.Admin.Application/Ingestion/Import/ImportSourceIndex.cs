using System.Security.Cryptography;
using System.Text;
using Romd.Domain.Hashing;

namespace Romd.Admin.Application.Ingestion.Import;

/// <summary>
///     Identifies a path-import source file across imports: the SHA-256 of its absolute path. The path is
///     made lexically absolute and is otherwise compared byte for byte, with no case or Unicode folding and
///     no link resolution, so two different files never share a key. Another spelling of the same file gets
///     its own key, which only costs a miss. A hash keeps the key a fixed 32 bytes however long the path is.
/// </summary>
public readonly record struct ImportSourcePathKey
{
    private ImportSourcePathKey(Sha256 value) => Value = value;

    public Sha256 Value { get; }

    public static ImportSourcePathKey Of(string absolutePath)
    {
        if (!Path.IsPathFullyQualified(absolutePath))
            throw new ArgumentException("An import source is identified by its absolute path.", nameof(absolutePath));
        return new(Sha256.FromSpan(SHA256.HashData(Encoding.UTF8.GetBytes(Path.GetFullPath(absolutePath)))));
    }
}

/// <summary>
///     The version of a source file the index compares: size, modification time, inode and change time.
///     Every part is required. A file whose platform reports no inode or no change time has no fingerprint,
///     so it is never recorded and never matches.
/// </summary>
public readonly record struct ImportSourceFingerprint(
    long SizeBytes, DateTime LastWriteTimeUtc, ulong Inode, long ChangeTimeNanoseconds)
{
    public static ImportSourceFingerprint? From(
        long sizeBytes, DateTime lastWriteTimeUtc, ulong? inode, long? changeTimeNanoseconds) =>
        inode is { } knownInode && changeTimeNanoseconds is { } knownChangeTime
            ? new(sizeBytes, lastWriteTimeUtc, knownInode, knownChangeTime)
            : null;
}

/// <summary>A source file as it is now, to compare with what the index recorded for its path.</summary>
public sealed record ImportSourceProbe(string AbsolutePath, ImportSourceFingerprint Fingerprint);

/// <summary>
///     A source file whose every outcome in <paramref name="RomIds" /> is an ingested or deduplicated ROM.
///     <paramref name="RelativePath" /> is the path the import manifest stores, kept for operators reading
///     the table. <paramref name="TrackingApplied" /> says whether the import did its tracking work for the file.
/// </summary>
public sealed record ImportSourceRecord(
    string AbsolutePath, string RelativePath, ImportSourceFingerprint Fingerprint, IReadOnlyCollection<int> RomIds,
    bool TrackingApplied);

/// <summary>What the index holds for an unchanged source file: its ROMs and the import that recorded them.</summary>
public sealed record ImportSourceMatch(IReadOnlyList<int> RomIds, bool TrackingApplied, Guid JobId);

/// <summary>
///     The worker's cache of which ROMs each path-import source file produced. A missing or stale entry only
///     means the file is ingested in full again.
/// </summary>
public interface IImportSourceIndex
{
    /// <summary>
    ///     Returns, by <see cref="ImportSourceProbe.AbsolutePath" />, the sources whose recorded fingerprint
    ///     equals the probe's and whose recorded ROMs all still exist. Every other source is absent.
    /// </summary>
    Task<IReadOnlyDictionary<string, ImportSourceMatch>> FindUnchangedAsync(
        IReadOnlyCollection<ImportSourceProbe> sources, CancellationToken ct);

    /// <summary>
    ///     Replaces what the index holds for each source with this import's result. A ROM that no longer
    ///     exists is left out, which keeps its source from matching.
    /// </summary>
    Task RecordAsync(Guid jobId, IReadOnlyCollection<ImportSourceRecord> sources, CancellationToken ct);
}
