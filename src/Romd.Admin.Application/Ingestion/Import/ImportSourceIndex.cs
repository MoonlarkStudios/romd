using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using Romd.Admin.Application.Source.Rom;
using Romd.Domain.Hashing;

namespace Romd.Admin.Application.Ingestion.Import;

/// <summary>
///     Identifies a path-import source file across imports: the SHA-256 of its absolute path. Only a path
///     that is already in the form <see cref="Path.GetFullPath(string)" /> returns and that encodes as UTF-8
///     has a key, so one key comes from exactly one path string. Paths are compared byte for byte, with no
///     case or Unicode folding and no link resolution. A file reached through another path gets its own key,
///     which only costs a miss. A hash keeps the key a fixed 32 bytes however long the path is.
/// </summary>
public readonly record struct ImportSourcePathKey
{
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    private ImportSourcePathKey(Sha256 value) => Value = value;

    public Sha256 Value { get; }

    public static ImportSourcePathKey Of(string absolutePath)
    {
        // Resolving "link/.." lexically or replacing an unpaired surrogate would give two files one key.
        if (!Path.IsPathFullyQualified(absolutePath) || Path.GetFullPath(absolutePath) != absolutePath)
            throw new ArgumentException(
                "An import source is identified by its absolute path, with no '.' or '..' segment or repeated separator.",
                nameof(absolutePath));
        return new(Sha256.FromSpan(SHA256.HashData(StrictUtf8.GetBytes(absolutePath))));
    }
}

/// <summary>
///     The version of a source file the index compares: size, modification time, device and inode, and change time.
///     <see cref="From" /> is the only way to make one, and it makes none for a file whose metadata cannot
///     prove it unchanged, so such a file is never recorded and never matches.
/// </summary>
public sealed record ImportSourceFingerprint
{
    private ImportSourceFingerprint(long sizeBytes, DateTime lastWriteTimeUtc, ulong device, ulong inode, long changeTimeNanoseconds)
    {
        SizeBytes = sizeBytes;
        LastWriteTimeUtc = lastWriteTimeUtc;
        Device = device;
        Inode = inode;
        ChangeTimeNanoseconds = changeTimeNanoseconds;
    }

    public long SizeBytes { get; }
    public DateTime LastWriteTimeUtc { get; }
    public ulong Device { get; }
    public ulong Inode { get; }
    public long ChangeTimeNanoseconds { get; }

    /// <summary>Path and complete file identity proved by a particular source read.</summary>
    public Sha256 Witness(string absolutePath)
    {
        Span<byte> fields = stackalloc byte[72];
        ImportSourcePathKey.Of(absolutePath).Value.AsSpan().CopyTo(fields);
        BinaryPrimitives.WriteInt64BigEndian(fields[32..], SizeBytes);
        BinaryPrimitives.WriteInt64BigEndian(fields[40..], LastWriteTimeUtc.Ticks);
        BinaryPrimitives.WriteUInt64BigEndian(fields[48..], Device);
        BinaryPrimitives.WriteUInt64BigEndian(fields[56..], Inode);
        BinaryPrimitives.WriteInt64BigEndian(fields[64..], ChangeTimeNanoseconds);
        return Sha256.FromSpan(SHA256.HashData(fields));
    }

    /// <summary>
    ///     The fingerprint of a measured file, or null when the platform reported no device, inode or change
    ///     time, or when <paramref name="inodesAreStable" /> is false. Pass true only when the import folder was
    ///     measured and its filesystem keeps inode numbers: SMB, FUSE, WebDAV, FAT and exFAT mounts report an
    ///     inode for every file but can give an unchanged file a new one.
    /// </summary>
    public static ImportSourceFingerprint? From(
        long sizeBytes, DateTime lastWriteTimeUtc, ulong? device, ulong? inode, long? changeTimeNanoseconds, bool inodesAreStable)
    {
        if (lastWriteTimeUtc.Kind != DateTimeKind.Utc)
            throw new ArgumentException("A source file's modification time is compared in UTC.", nameof(lastWriteTimeUtc));
        return inodesAreStable && device is { } knownDevice && inode is { } knownInode && changeTimeNanoseconds is { } knownChangeTime
            ? new(sizeBytes, lastWriteTimeUtc, knownDevice, knownInode, knownChangeTime)
            : null;
    }
}

/// <summary>A source file as it is now, to compare with what the index recorded for its path.</summary>
public sealed record ImportSourceProbe(string AbsolutePath, ImportSourceFingerprint Fingerprint)
{
    /// <summary>Recovered receipt evidence must cover ordinary tracking for this import.</summary>
    public bool RequiresTracking { get; init; }
}

/// <summary>
///     One file a source produced and the ROM it became. A loose file is its own only member, with an empty
///     path. Each archive member path is relative to its extraction root and uses '/' separators.
///     Two members with the same content name the same ROM.
/// </summary>
public sealed record ImportSourceMember(string MemberPath, int RomId)
{
    public static ImportSourceMember LooseFile(int romId) => new(string.Empty, romId);
}

/// <summary>The exact catalog CUE requirement proved by successful compound intake.</summary>
public sealed record ImportSourceCdBinding(int FileId, int ReleaseId, string ReleaseFingerprint, string FileFingerprint,
    string Path, long Size, string Sha1, string Md5, string Crc32)
{
    public static ImportSourceCdBinding From(CatalogDescriptorRequirement cue) =>
        new(cue.CatalogFileId, cue.ReleaseId, cue.ReleaseFingerprint, cue.FileFingerprint, cue.Path, cue.Size,
            cue.Sha1.ToString(), cue.Md5.ToString(), cue.Crc32.ToString());
}

/// <summary>Exact title, CUE requirement and ordered logical tracks. Encoding changes can preserve this proof.</summary>
public sealed record ImportSourceCdProof(ImportSourceCdBinding Binding, int TitleId, IReadOnlyList<string> PlatformKeys,
    IReadOnlyList<string> TrackPaths, string LayoutFingerprint);

/// <summary>A loose CD CHD produces one outcome and several logical BIN owners.</summary>
public sealed record ImportSourceCd(ImportSourceCdProof Proof, IReadOnlyList<ImportSourceMember> Members);

/// <summary>Successful compound outcome evidence tied to the exact source read.</summary>
public sealed record ImportSourceCdReceipt(Sha256 SourceWitness, ImportSourceCd Source);

public enum ImportSourceCdReuse
{
    Missing,
    Busy,
    Reusable
}

public enum ImportSourceRecordingResult
{
    Finished,
    CdProofBusy
}

/// <summary>
///     A source file whose every member in <paramref name="Members" /> is an ingested or deduplicated ROM.
///     <paramref name="RelativePath" /> is the path the import manifest stores, kept for operators reading
///     the table. <paramref name="TrackingApplied" /> says whether the import did its tracking work for the file.
/// </summary>
public sealed record ImportSourceRecord(
    string AbsolutePath, string RelativePath, ImportSourceFingerprint Fingerprint,
    IReadOnlyCollection<ImportSourceMember> Members, bool TrackingApplied)
{
    /// <summary>Confirmed title coverage from ordinary intake of the loose source.</summary>
    public IReadOnlyList<int>? TrackingTitleIds { get; init; }
    public ImportSourceCdProof? CdProof { get; init; }
}

/// <summary>
///     What the index holds for an unchanged source file: its members in ordinal path order, and the import
///     that recorded them or proved tracking for an exact loose source.
/// </summary>
public sealed record ImportSourceMatch(IReadOnlyList<ImportSourceMember> Members, bool TrackingApplied, Guid JobId)
{
    public ImportSourceCdProof? CdProof { get; init; }

    /// <summary>Alternate evidence from a committed CD receipt if the indexed proof is unavailable.</summary>
    public ImportSourceCdRecovery? CdRecovery { get; init; }
}

/// <summary>Committed CD evidence to recheck against the current binding.</summary>
public sealed record ImportSourceCdRecovery(Guid JobId, ImportSourceCd Source, bool TrackingApplied);

/// <summary>Worker-only validation of a compound source inside the caller's outcome transaction.</summary>
public interface IImportSourceCdReader
{
    Task<ImportSourceCdReuse> LockCurrentBindingStagedAsync(ImportSourceCd source, CancellationToken ct);
    Task<IReadOnlyDictionary<Guid, ImportSourceCdReceipt>> ReadReceiptsAsync(Guid jobId, CancellationToken ct);
}

/// <summary>A previously ingested archive member, named relative to its original extraction root.</summary>
public sealed record ImportSourceArchiveOutcome(Guid JobId, int RomId, string MemberPath);

/// <summary>A ROM and the prior import whose ordinary outcomes can prove its tracking work.</summary>
public sealed record ImportSourcePriorRom(Guid JobId, int RomId);

/// <summary>Probes the title coverage of an exact loose source for its current catalog matches.</summary>
public sealed record ImportSourceTrackingProbe(ImportSourceProbe Source, int RomId, IReadOnlyList<int> CurrentTitles);

/// <summary>A live ROM locked for writing an unchanged source outcome.</summary>
public sealed record ImportSourceRom(int Id, Sha1 Sha1);

/// <summary>
///     The worker's cache of which ROMs each path-import source file produced. A missing or stale entry only
///     means the file is ingested in full again.
/// </summary>
public interface IImportSourceIndex
{
    /// <summary>
    ///     Returns, by <see cref="ImportSourceProbe.AbsolutePath" />, the sources whose recorded fingerprint
    ///     equals the probe's and whose indexed members' ROMs still exist. A committed CD receipt can
    ///     also supply a candidate. The caller revalidates its current binding and members.
    /// </summary>
    Task<IReadOnlyDictionary<string, ImportSourceMatch>> FindUnchangedAsync(
        IReadOnlyCollection<ImportSourceProbe> sources, CancellationToken ct);

    /// <summary>Locks available ROMs until the caller commits its outcome transaction. Missing or busy ROMs are omitted.</summary>
    Task<IReadOnlyList<ImportSourceRom>> LockLiveRomsStagedAsync(int[] romIds, CancellationToken ct);

    /// <summary>
    ///     Reads physical member sizes from the prior import's durable outcomes inside the caller's transaction.
    ///     Missing outcomes and outcomes with conflicting sizes are omitted.
    /// </summary>
    Task<IReadOnlyDictionary<ImportSourceArchiveOutcome, long>> ReadArchiveOutcomeSizesStagedAsync(
        IReadOnlyCollection<ImportSourceArchiveOutcome> members, CancellationToken ct);

    /// <summary>Returns covered current titles for the same loose path, fingerprint, and ROM.</summary>
    Task<IReadOnlyDictionary<string, IReadOnlySet<int>>> ReadLooseTrackingCoverageStagedAsync(
        IReadOnlyCollection<ImportSourceTrackingProbe> probes, CancellationToken ct);

    /// <summary>
    ///     Reads title IDs from successful prior, non-archive-only ROM outcomes in the caller's transaction.
    ///     A confirmed outcome can have an empty set. Missing or unusable outcomes are omitted.
    /// </summary>
    Task<IReadOnlyDictionary<ImportSourcePriorRom, IReadOnlySet<int>>> ReadPriorTrackedTitlesStagedAsync(
        IReadOnlyCollection<ImportSourcePriorRom> roms, CancellationToken ct);

    /// <summary>
    ///     Records each batch independently. A member whose ROM no longer exists is left out, which keeps
    ///     its source from matching. If a batch cannot immediately lock a ROM it needs, the batch leaves
    ///     its previous cache entries in place and recording continues with the next batch. Imports that
    ///     record the same source at once take turns, and the last successful recording stands. A busy
    ///     CD proof is returned to the caller after the other batches settle. Its durable receipt can be recovered
    ///     on a later import.
    /// </summary>
    Task<ImportSourceRecordingResult> RecordAsync(Guid jobId, IReadOnlyCollection<ImportSourceRecord> sources, CancellationToken ct);
}
