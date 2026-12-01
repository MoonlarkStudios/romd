using System.Text;
using ErrorOr;
using Romd.Admin.Application.Export;

namespace Romd.Infrastructure.Export;

/// <summary>
///     Upper bound on the ZIP <see cref="ExportArchiveWriter" /> produces. Members are stored uncompressed and streamed,
///     so each adds its own bytes, a local header, a data descriptor and a central directory record. Every ZIP64 field
///     is counted whether or not the archive needs it, and an empty member is counted with the descriptor it does not
///     write: the bound is never under the archive and at most 52 bytes per entry plus 76 bytes over it.
/// </summary>
internal static class ExportArchiveSize
{
    private const int LocalHeaderBytes = 30;
    private const int DataDescriptorBytes = 24;
    private const int CentralHeaderBytes = 46;
    private const int Zip64ExtraFieldBytes = 28;
    private const int EndRecordsBytes = 22 + 56 + 20;

    /// <summary>What an entry adds as it is written: its local header, name, bytes and data descriptor.</summary>
    public static long BodyBytes(string path, long sizeBytes) =>
        LocalHeaderBytes + NameBytes(path) + sizeBytes + DataDescriptorBytes;

    /// <summary>What an entry adds to the central directory, written when the archive closes.</summary>
    public static long DirectoryBytes(string path) => CentralHeaderBytes + NameBytes(path) + Zip64ExtraFieldBytes;

    public static long TotalBytes(IEnumerable<(string Path, long SizeBytes)> entries) =>
        entries.Sum(entry => BodyBytes(entry.Path, entry.SizeBytes) + DirectoryBytes(entry.Path)) + EndRecordsBytes;

    /// <summary>Requires room for the archive bytes still to be written while leaving the volume <paramref name="minimumFreeBytes" />.</summary>
    public static ErrorOr<Success> RequireFree(long archiveBytes, long availableBytes, long minimumFreeBytes) =>
        availableBytes - minimumFreeBytes >= archiveBytes
            ? Result.Success
            : ExportErrors.InsufficientSpace(archiveBytes + minimumFreeBytes, availableBytes);

    private static int NameBytes(string path) => Encoding.UTF8.GetByteCount(path);
}
