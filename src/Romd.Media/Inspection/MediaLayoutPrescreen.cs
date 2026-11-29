using System.Buffers.Binary;

namespace Romd.Media.Inspection;

/// <summary>
/// Byte rule for an identity original: without Nintendo disc magic at 0x18/0x1C and without an ISO9660 version 1
/// volume descriptor header at sector 16, no supervised inspect-iso probe can observe a Nintendo, PS2 boot or PSP layout.
/// </summary>
/// <remarks>
/// One-sided by design. A false result only means the supervised child must still decide; it never implies a layout.
/// The descriptor type byte is not consulted, so any descriptor that could start a volume descriptor set keeps the child.
/// </remarks>
public static class MediaLayoutPrescreen
{
    public const int PrefixBytes = 0x20;
    public const long DescriptorOffset = 16 * 2048;
    public const int DescriptorBytes = 7;
    private const uint WiiMagic = 0x5D1C9EA3, GameCubeMagic = 0xC2339F3D;

    /// <summary>Bytes of the logical prefix that content of <paramref name="length"/> bytes holds.</summary>
    public static int PrefixBytesFor(long length) => (int)Math.Clamp(length, 0, PrefixBytes);

    /// <summary>Bytes at <see cref="DescriptorOffset"/> that content of <paramref name="length"/> bytes holds.</summary>
    public static int DescriptorBytesFor(long length) => (int)Math.Clamp(length - DescriptorOffset, 0, DescriptorBytes);

    /// <summary>True when the bytes prove no supervised probe can observe a layout.</summary>
    /// <param name="length">The complete logical length.</param>
    /// <param name="prefix">Exactly <see cref="PrefixBytesFor"/> bytes from offset zero.</param>
    /// <param name="descriptor">Exactly <see cref="DescriptorBytesFor"/> bytes from <see cref="DescriptorOffset"/>.</param>
    public static bool ExcludesLayout(long length, ReadOnlySpan<byte> prefix, ReadOnlySpan<byte> descriptor)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(length);
        if (prefix.Length != PrefixBytesFor(length) || descriptor.Length != DescriptorBytesFor(length))
            throw new ArgumentException("The prescreen requires every prefix and descriptor byte the content holds.");
        return !HasNintendoMagic(prefix) && !HasVolumeDescriptor(descriptor);
    }

    private static bool HasNintendoMagic(ReadOnlySpan<byte> prefix) =>
        prefix.Length >= 0x1C && BinaryPrimitives.ReadUInt32BigEndian(prefix[0x18..]) == WiiMagic ||
        prefix.Length >= 0x20 && BinaryPrimitives.ReadUInt32BigEndian(prefix[0x1C..]) == GameCubeMagic;

    private static bool HasVolumeDescriptor(ReadOnlySpan<byte> descriptor) =>
        descriptor.Length == DescriptorBytes && descriptor[1..6].SequenceEqual("CD001"u8) && descriptor[6] == 1;
}
