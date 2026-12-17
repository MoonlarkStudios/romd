using System.Buffers;
using System.Buffers.Binary;
using System.Security.Cryptography;
using Romd.Storage.Compression;

namespace Romd.Media.Rvz;

/// <summary>Writes one RVZ container. The caller owns the stream and supplies logical groups in table order.</summary>
internal sealed class RvzWriter : IDisposable
{
    private const int HeadBytes = 0x48, DiscBytes = 0xDC;
    private const uint Version = 0x01000000;
    internal const int HeaderBytes = HeadBytes + DiscBytes, GroupEntryBytes = 12, RawEntryBytes = 24, PartitionEntryBytes = 48;

    private readonly Stream _output;
    private readonly RvzEncodeOptions _options;
    private readonly byte[] _header = new byte[HeaderBytes], _alignment = new byte[3];
    private readonly byte[] _rawTable, _groupTable;
    private readonly RvzPackingEncoder? _packing;
    private readonly ZstandardFrameEncoder? _compressor;
    private readonly byte[]? _compressed;
    private readonly int _groupBound;
    private byte[]? _scratch;
    private int _packedGroups, _compressedGroups, _zeroGroups;
    private bool _complete, _disposed;

    public int Groups { get; private set; }

    public static void PrepareDestination(Stream destination)
    {
        if (!destination.CanWrite || !destination.CanSeek || destination.Length != 0 || destination.Position != 0)
            throw new ArgumentException("RVZ output must be an empty, writable, seekable stream.", nameof(destination));
        // Establish cleanup support while empty, before reading the source.
        destination.SetLength(0);
    }

    public RvzWriter(Stream output, RvzEncodeOptions options, int groups, int rawAreas, int groupBound)
    {
        _output = output;
        _options = options;
        _groupBound = groupBound;
        _rawTable = new byte[checked(rawAreas * RawEntryBytes)];
        _groupTable = new byte[checked(groups * GroupEntryBytes)];
        _packing = options.PackJunk ? new RvzPackingEncoder() : null;
        if (options.Compression == RvzEncodeCompression.Zstandard)
        {
            // Tables are independent frames and can be larger than a group.
            int bound = Math.Max(groupBound, Math.Max(_groupTable.Length, _rawTable.Length));
            _compressor = new ZstandardFrameEncoder(options.CompressionLevel);
            try
            { _compressed = ArrayPool<byte>.Shared.Rent(ZstandardFrameEncoder.GetMaxCompressedLength(bound)); }
            catch { _compressor.Dispose(); throw; }
        }
    }

    public static RvzEncodeResult.Failure OutputLimit() =>
        new(RvzEncodeFailureKind.OutputLimitExceeded, "RVZ output exceeds its byte or format-offset limit.");

    public ValueTask<bool> ReserveHeaderAsync(CancellationToken ct) => WriteBytesAsync(_header, ct);

    public void RecordRawArea(int area, long offset, long length, int firstGroup)
    {
        var entry = _rawTable.AsSpan(area * RawEntryBytes, RawEntryBytes);
        BinaryPrimitives.WriteUInt64BigEndian(entry, (ulong)offset);
        BinaryPrimitives.WriteUInt64BigEndian(entry[8..], (ulong)length);
        BinaryPrimitives.WriteUInt32BigEndian(entry[16..], (uint)firstGroup);
        BinaryPrimitives.WriteUInt32BigEndian(entry[20..], (uint)(Groups - firstGroup));
    }

    public async ValueTask<bool> WriteGroupAsync(ReadOnlyMemory<byte> payload, long dataOffset,
        ReadOnlyMemory<byte> exceptions, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        // An empty Wii exception list is a zero count. Any nonempty list must survive
        // even if the entire data payload is zero.
        if (exceptions.Span.IndexOfAnyExcept((byte)0) < 0 && payload.Span.IndexOfAnyExcept((byte)0) < 0)
        {
            _zeroGroups++;
            Groups++;
            return true;
        }

        // Packing excludes the exception lists. Reserve their space so a packed group
        // can be compressed directly without copying the packed bytes a second time.
        int packedBytes = 0;
        if (_packing is not null)
        {
            _scratch ??= ArrayPool<byte>.Shared.Rent(_groupBound);
            packedBytes = _packing.Pack(payload.Span, _scratch.AsSpan(exceptions.Length, payload.Length), dataOffset, ct);
            if (packedBytes > 0)
                payload = _scratch.AsMemory(exceptions.Length, packedBytes);
        }

        var frame = CompressIfSmaller(payload.Span, exceptions.Span, packedBytes != 0, ct);
        int padding = Padding(_output.Position);
        if (!await WriteBytesAsync(_alignment.AsMemory(0, padding), ct))
            return false;
        long at = _output.Position;
        if (at / 4 > uint.MaxValue)
            return false;
        int size;
        if (!frame.IsEmpty)
        {
            if (!await WriteBytesAsync(frame, ct))
                return false;
            size = frame.Length;
            _compressedGroups++;
        }
        else
        {
            // Only the uncompressed representation aligns the payload after all lists.
            int alignment = Padding(exceptions.Length);
            if (!await WriteBytesAsync(exceptions, ct) ||
                !await WriteBytesAsync(_alignment.AsMemory(0, alignment), ct) ||
                !await WriteBytesAsync(payload, ct))
                return false;
            size = exceptions.Length + alignment + payload.Length;
        }
        var entry = _groupTable.AsSpan(Groups * GroupEntryBytes, GroupEntryBytes);
        BinaryPrimitives.WriteUInt32BigEndian(entry, (uint)(at / 4));
        BinaryPrimitives.WriteUInt32BigEndian(entry[4..], (uint)size | (frame.IsEmpty ? 0u : 0x80000000u));
        BinaryPrimitives.WriteUInt32BigEndian(entry[8..], (uint)packedBytes);
        if (packedBytes > 0)
            _packedGroups++;
        Groups++;
        return true;
    }

    private ReadOnlyMemory<byte> CompressIfSmaller(ReadOnlySpan<byte> payload, ReadOnlySpan<byte> exceptions,
        bool packed, CancellationToken ct)
    {
        if (_compressor is null)
            return default;
        ct.ThrowIfCancellationRequested();
        ReadOnlySpan<byte> input = payload;
        if (!exceptions.IsEmpty)
        {
            _scratch ??= ArrayPool<byte>.Shared.Rent(_groupBound);
            exceptions.CopyTo(_scratch);
            if (!packed)
                payload.CopyTo(_scratch.AsSpan(exceptions.Length));
            input = _scratch.AsSpan(0, exceptions.Length + payload.Length);
        }
        int encoded = _compressor.Compress(input, _compressed!);
        ct.ThrowIfCancellationRequested();
        return encoded < input.Length ? _compressed!.AsMemory(0, encoded) : default;
    }

    public async Task<RvzEncodeResult> CompleteAsync(RvzCodecFamily family, byte[] discHeader, long logicalBytes,
        byte[] partitions, CancellationToken ct)
    {
        if (Groups != _groupTable.Length / GroupEntryBytes)
            throw new InvalidOperationException("RVZ group count does not match the planned layout.");

        long partitionAt = partitions.Length == 0 ? HeaderBytes : _output.Position;
        if (!await WriteBytesAsync(partitions, ct))
            return OutputLimit();
        long rawAt = _output.Position;
        int rawBytes = await WriteTableAsync(_rawTable, ct);
        if (rawBytes < 0)
            return OutputLimit();
        long groupsAt = _output.Position;
        int groupBytes = await WriteTableAsync(_groupTable, ct);
        if (groupBytes < 0)
            return OutputLimit();

        long artifactBytes = _output.Length;
        FillHeader(family.ContainerDiscType, discHeader, logicalBytes, artifactBytes, partitions,
            partitionAt, rawAt, rawBytes, groupsAt, groupBytes);
        _output.Position = 0;
        if (!await WriteBytesAsync(_header, ct))
            return OutputLimit();
        _output.Position = artifactBytes;
        await _output.FlushAsync(ct);
        ct.ThrowIfCancellationRequested();
        var result = new RvzEncodeResult.Success(artifactBytes, logicalBytes, Groups, _packedGroups,
            _compressedGroups, _zeroGroups, family.EncoderBuild);
        _complete = true;
        return result;
    }

    private static int Padding(long offset) => (int)((4 - offset % 4) % 4);

    private async ValueTask<int> WriteTableAsync(ReadOnlyMemory<byte> bytes, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        // Unlike data groups, both tables must use the declared codec even if it expands them.
        if (_compressor is not null)
        {
            int size = _compressor.Compress(bytes.Span, _compressed!);
            bytes = _compressed!.AsMemory(0, size);
        }
        return await WriteBytesAsync(bytes, ct) ? bytes.Length : -1;
    }

    private async ValueTask<bool> WriteBytesAsync(ReadOnlyMemory<byte> bytes, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (bytes.IsEmpty)
            return true;
        if (bytes.Length > _options.MaxOutputBytes - _output.Position)
            return false;
        await _output.WriteAsync(bytes, ct);
        return true;
    }

    private void FillHeader(uint discType, byte[] discHeader, long logicalBytes, long artifactBytes,
        byte[] partitions, long partitionAt, long rawAt, int rawBytes, long groupsAt, int groupBytes)
    {
        var disc = _header.AsSpan(HeadBytes, DiscBytes);
        BinaryPrimitives.WriteUInt32BigEndian(disc, discType);
        BinaryPrimitives.WriteUInt32BigEndian(disc[4..], (uint)_options.Compression);
        BinaryPrimitives.WriteInt32BigEndian(disc[8..], _options.CompressionLevel);
        BinaryPrimitives.WriteUInt32BigEndian(disc[12..], (uint)_options.ChunkBytes);
        discHeader.CopyTo(disc[16..]);
        BinaryPrimitives.WriteUInt32BigEndian(disc[144..], (uint)(partitions.Length / PartitionEntryBytes));
        BinaryPrimitives.WriteUInt32BigEndian(disc[148..], PartitionEntryBytes);
        BinaryPrimitives.WriteUInt64BigEndian(disc[152..], (ulong)partitionAt);
        SHA1.HashData(partitions, disc[160..180]);
        BinaryPrimitives.WriteUInt32BigEndian(disc[180..], (uint)(_rawTable.Length / RawEntryBytes));
        BinaryPrimitives.WriteUInt64BigEndian(disc[184..], (ulong)rawAt);
        BinaryPrimitives.WriteUInt32BigEndian(disc[192..], (uint)rawBytes);
        BinaryPrimitives.WriteUInt32BigEndian(disc[196..], (uint)Groups);
        BinaryPrimitives.WriteUInt64BigEndian(disc[200..], (ulong)groupsAt);
        BinaryPrimitives.WriteUInt32BigEndian(disc[208..], (uint)groupBytes);
        "RVZ\u0001"u8.CopyTo(_header);
        BinaryPrimitives.WriteUInt32BigEndian(_header.AsSpan(4), Version);
        BinaryPrimitives.WriteUInt32BigEndian(_header.AsSpan(8), Version);
        BinaryPrimitives.WriteUInt32BigEndian(_header.AsSpan(12), DiscBytes);
        SHA1.HashData(disc, _header.AsSpan(0x10, 20));
        BinaryPrimitives.WriteUInt64BigEndian(_header.AsSpan(0x24), (ulong)logicalBytes);
        BinaryPrimitives.WriteUInt64BigEndian(_header.AsSpan(0x2C), (ulong)artifactBytes);
        SHA1.HashData(_header.AsSpan(0, 0x34), _header.AsSpan(0x34, 20));
    }

    public void Dispose()
    {
        if (_disposed)
            return;
        _disposed = true;
        _compressor?.Dispose();
        if (_compressed is not null)
            ArrayPool<byte>.Shared.Return(_compressed);
        if (_scratch is not null)
            ArrayPool<byte>.Shared.Return(_scratch);
        if (!_complete)
        {
            _output.SetLength(0);
            _output.Position = 0;
        }
    }
}
