namespace Romd.Media.Inspection;

/// <summary>Location and signature of ISO 9660 version 1 volume descriptors.</summary>
public static class Iso9660VolumeDescriptor
{
    internal const int FirstBlock = 16;
    internal const int BlockBytes = 2048;
    public const int FirstOffset = FirstBlock * BlockBytes;
    public const int HeaderBytes = VersionOffset + 1;

    private const int StandardIdentifierOffset = 1;
    private const int VersionOffset = 6;
    private const byte Version = 1;

    /// <summary>Checks the identifier and version independently of the descriptor type.</summary>
    public static bool HasSignature(ReadOnlySpan<byte> header) =>
        header.Length >= HeaderBytes &&
        header[StandardIdentifierOffset..VersionOffset].SequenceEqual("CD001"u8) &&
        header[VersionOffset] == Version;
}
