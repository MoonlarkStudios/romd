using System.Buffers;
using System.IO.Compression;

namespace Romd.Storage.Compression;

/// <summary>Writes independent frames with their content size, reusing the encoder across frames.</summary>
public sealed class ZstandardFrameEncoder(int quality) : IDisposable
{
    private readonly ZstandardEncoder _encoder = new(quality);

    public static int GetMaxCompressedLength(int length) => checked((int)ZstandardEncoder.GetMaxCompressedLength(length));

    public int Compress(ReadOnlySpan<byte> source, Span<byte> destination)
    {
        _encoder.Reset();
        _encoder.SetSourceLength(source.Length);
        var status = _encoder.Compress(source, destination, out int consumed, out int written, isFinalBlock: true);
        if (status != OperationStatus.Done || consumed != source.Length)
            throw new InvalidDataException("Could not encode a complete Zstandard frame.");
        return written;
    }

    public void Dispose() => _encoder.Dispose();
}
