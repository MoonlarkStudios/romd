using System.Buffers.Binary;

namespace Romd.Media.Nintendo;

/// <summary>Signature fields in the logical GameCube and Wii disc headers.</summary>
public static class NintendoDiscHeader
{
    private const int WiiMagicOffset = 0x18;
    private const int GameCubeMagicOffset = 0x1C;
    private const uint WiiMagic = 0x5D1C9EA3;
    private const uint GameCubeMagic = 0xC2339F3D;

    public const int SignaturePrefixBytes = GameCubeMagicOffset + sizeof(uint);

    public static bool HasMagic(ReadOnlySpan<byte> prefix) =>
        HasWiiMagic(prefix) || HasGameCubeMagic(prefix);

    internal static bool HasWiiMagic(ReadOnlySpan<byte> prefix) =>
        prefix.Length >= WiiMagicOffset + sizeof(uint) &&
        BinaryPrimitives.ReadUInt32BigEndian(prefix[WiiMagicOffset..]) == WiiMagic;

    internal static bool HasGameCubeMagic(ReadOnlySpan<byte> prefix) =>
        prefix.Length >= SignaturePrefixBytes &&
        BinaryPrimitives.ReadUInt32BigEndian(prefix[GameCubeMagicOffset..]) == GameCubeMagic;
}
