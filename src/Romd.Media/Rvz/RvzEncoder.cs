using System.Buffers;
using Romd.Media.Nintendo;
using Romd.Storage;

namespace Romd.Media.Rvz;

/// <summary>
/// Creates deterministic GameCube RVZ artifacts with bounded chunk/table buffers. The caller
/// owns both streams. Verification of the result belongs to a separate inspection operation.
/// </summary>
public sealed class RvzEncoder
{
    public static string EncoderBuild { get; } = "romd-media-encoder/mvid:" + typeof(RvzEncoder).Module.ModuleVersionId +
        ";" + RvzCodec.ZstandardBuild;

    /// <summary>Requires an empty, seekable output and clears it on failure or cancellation.</summary>
    public async Task<RvzEncodeResult> EncodeGameCubeAsync(IRandomAccessContent source, Stream destination,
        RvzEncodeOptions options, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(source);
        ArgumentNullException.ThrowIfNull(destination);
        ArgumentNullException.ThrowIfNull(options);
        RvzWriter.PrepareDestination(destination);
        ct.ThrowIfCancellationRequested();
        if (options.InvalidReason() is { } invalid)
            return new RvzEncodeResult.Failure(RvzEncodeFailureKind.InvalidOptions, invalid);
        long length = source.Length;
        if (length <= 0x80)
            return Invalid("Truncated GameCube disc header.");
        if (length > options.MaxLogicalBytes)
            return new RvzEncodeResult.Failure(RvzEncodeFailureKind.LogicalLimitExceeded, "Disc exceeds the logical encoding limit.");
        byte[] discHeader = new byte[0x80];
        if (!await NintendoSourceRead.FillAsync(source, 0, discHeader, ct))
            return Invalid("Invalid or truncated GameCube disc header.");
        if (!NintendoDiscHeader.HasGameCubeMagic(discHeader) || NintendoDiscHeader.HasWiiMagic(discHeader))
            return new RvzEncodeResult.Failure(RvzEncodeFailureKind.UnsupportedMedia, "Input is not a GameCube disc.");

        int groups = checked((int)((length + options.ChunkBytes - 1) / options.ChunkBytes));
        using var writer = new RvzWriter(destination, options, groups, 1, options.ChunkBytes);
        if (!await writer.ReserveHeaderAsync(ct))
            return RvzWriter.OutputLimit();

        byte[] input = ArrayPool<byte>.Shared.Rent(options.ChunkBytes);
        try
        {
            for (long offset = 0; offset < length; offset += options.ChunkBytes)
            {
                int take = (int)Math.Min(options.ChunkBytes, length - offset);
                if (!await NintendoSourceRead.FillAsync(source, offset, input.AsMemory(0, take), ct))
                    return Invalid("Invalid disc bytes or premature end of the declared length.");
                if (offset == 0 && !input.AsSpan(0, discHeader.Length).SequenceEqual(discHeader))
                    return Invalid("Disc header changed while encoding.");
                if (!await writer.WriteGroupAsync(input.AsMemory(0, take), offset, default, ct))
                    return RvzWriter.OutputLimit();
            }
            if (source.Length != length)
                return Invalid("Disc length changed while encoding.");
            writer.RecordRawArea(0, 0x80, length - 0x80, 0);
            return await writer.CompleteAsync(RvzCodecFamily.GameCube, discHeader, length, [], ct);
        }
        finally { ArrayPool<byte>.Shared.Return(input); }
    }

    private static RvzEncodeResult.Failure Invalid(string description) => new(RvzEncodeFailureKind.InvalidSource, description);
}
