using System.Buffers;
using System.Buffers.Binary;
using System.Security.Cryptography;
using Romd.Media.Nintendo;
using Romd.Storage;

namespace Romd.Media.Rvz;

/// <summary>Deterministic retail Wii profile: hashed encrypted sectors, RSA2048 standard/Korean tickets.</summary>
public sealed class RvzWiiEncoder
{
    private readonly WiiTicket _ticket;

    public RvzWiiEncoder() : this(new WiiTicket()) { }

    internal RvzWiiEncoder(WiiTicket ticket)
    {
        ArgumentNullException.ThrowIfNull(ticket);
        _ticket = ticket;
    }

    public static string EncoderBuild { get; } = "romd-media-encoder/wii;mvid:" + typeof(RvzWiiEncoder).Module.ModuleVersionId +
        ";" + RvzCodec.ZstandardBuild;

    public async Task<RvzEncodeResult> EncodeAsync(IRandomAccessContent source, Stream destination,
        RvzEncodeOptions options, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(source);
        ArgumentNullException.ThrowIfNull(destination);
        ArgumentNullException.ThrowIfNull(options);
        RvzWriter.PrepareDestination(destination);
        byte[]? payload = null, prefix = null;
        try
        {
            ct.ThrowIfCancellationRequested();
            if (options.InvalidReason() is { } invalid)
                return new RvzEncodeResult.Failure(RvzEncodeFailureKind.InvalidOptions, invalid);
            var inspected = await WiiIsoLayout.ReadAsync(source, options.MaxLogicalBytes, ct);
            if (inspected is WiiLayoutResult.Failure failed)
                return failed.Error;
            var layout = ((WiiLayoutResult.Success)inspected).Layout;
            int sectorsPerChunk = options.ChunkBytes / WiiRegion.SectorSize;
            long rawGroups = layout.Raw.Sum(area => (area.End - area.AlignedOffset + options.ChunkBytes - 1) / options.ChunkBytes);
            long partitionGroups = layout.Partitions.Sum(part => (part.Sectors + sectorsPerChunk - 1) / sectorsPerChunk);
            long allGroups = rawGroups + partitionGroups;
            if (allGroups * RvzWriter.GroupEntryBytes > 64L << 20)
                return Invalid("Wii group table exceeds reader bounds.");
            int groupCount = checked((int)allGroups), listsPerGroup = Math.Max(1, options.ChunkBytes / WiiPartitionExtractor.RegionBytes);
            int payloadBound = checked(sectorsPerChunk * WiiRegion.SectorData);
            int sectorsPerList = Math.Min(sectorsPerChunk, WiiRegion.Sectors);
            int prefixBound = checked(listsPerGroup * WiiPartitionExtractor.ExceptionListBound(sectorsPerList));
            // A partition with hash exceptions can exceed the chunk size. The raw and
            // decrypted phases never overlap, so they can reuse one payload buffer.
            int inputBound = Math.Max(options.ChunkBytes, checked(payloadBound + prefixBound));
            byte[] partitionTable = new byte[layout.Partitions.Length * RvzWriter.PartitionEntryBytes];
            payload = ArrayPool<byte>.Shared.Rent(options.ChunkBytes);
            prefix = ArrayPool<byte>.Shared.Rent(prefixBound);
            using var writer = new RvzWriter(destination, options, groupCount, layout.Raw.Length, inputBound);
            if (!await writer.ReserveHeaderAsync(ct))
                return RvzWriter.OutputLimit();
            for (int area = 0; area < layout.Raw.Length; area++)
            {
                var extent = layout.Raw[area];
                int firstGroup = writer.Groups;
                for (long at = extent.AlignedOffset; at < extent.End; at += options.ChunkBytes)
                {
                    ct.ThrowIfCancellationRequested();
                    int bytes = (int)Math.Min(options.ChunkBytes, extent.End - at);
                    if (!await NintendoSourceRead.FillAsync(source, at, payload.AsMemory(0, bytes), ct))
                        return Invalid("Invalid or truncated Wii raw data.");
                    if (at == 0 && !payload.AsSpan(0, layout.DiscHeader.Length).SequenceEqual(layout.DiscHeader))
                        return Invalid("Wii disc header changed during encoding.");
                    if (!await writer.WriteGroupAsync(payload.AsMemory(0, bytes), at, default, ct))
                        return RvzWriter.OutputLimit();
                }
                writer.RecordRawArea(area, extent.Offset, extent.Bytes, firstGroup);
            }
            for (int part = 0; part < layout.Partitions.Length; part++)
            {
                var partition = layout.Partitions[part];
                byte[] titleKey = new byte[16];
                try
                {
                    if (_ticket.TryDecrypt(partition.Ticket, titleKey) is { } keyError)
                        return keyError;
                    int partitionEntry = part * RvzWriter.PartitionEntryBytes;
                    titleKey.CopyTo(partitionTable, partitionEntry);
                    int firstGroup = writer.Groups;
                    using var extractor = new WiiPartitionExtractor(titleKey);
                    if (options.ChunkBytes < WiiPartitionExtractor.RegionBytes)
                    {
                        for (long firstSector = 0; firstSector < partition.Sectors; firstSector += 64)
                        {
                            int regionSectors = (int)Math.Min(64, partition.Sectors - firstSector);
                            if (!await extractor.ReadRegionAsync(source, partition.DataOffset + firstSector * WiiRegion.SectorSize, regionSectors, ct))
                                return Invalid("Invalid or truncated Wii encrypted data.");
                            for (int inRegion = 0; inRegion < regionSectors; inRegion += sectorsPerChunk)
                            {
                                ct.ThrowIfCancellationRequested();
                                int sectors = Math.Min(sectorsPerChunk, regionSectors - inRegion), bytes = sectors * WiiRegion.SectorData;
                                extractor.CopyPayload(inRegion, sectors, payload.AsSpan(0, bytes));
                                int exceptionBytes = extractor.WriteExceptions(inRegion, sectors, prefix);
                                if (!await writer.WriteGroupAsync(payload.AsMemory(0, bytes),
                                    (firstSector + inRegion) * WiiRegion.SectorData, prefix.AsMemory(0, exceptionBytes), ct))
                                    return RvzWriter.OutputLimit();
                            }
                        }
                    }
                    else
                    {
                        for (long firstSector = 0; firstSector < partition.Sectors; firstSector += sectorsPerChunk)
                        {
                            ct.ThrowIfCancellationRequested();
                            int sectors = (int)Math.Min(sectorsPerChunk, partition.Sectors - firstSector), prefixBytes = 0;
                            for (int list = 0; list < listsPerGroup; list++)
                            {
                                int regionSectors = Math.Min(64, Math.Max(0, sectors - list * 64));
                                if (regionSectors == 0)
                                {
                                    prefix.AsSpan(prefixBytes, 2).Clear();
                                    prefixBytes += 2;
                                    continue;
                                }
                                if (!await extractor.ReadRegionAsync(source,
                                    partition.DataOffset + (firstSector + list * 64) * WiiRegion.SectorSize, regionSectors, ct))
                                    return Invalid("Invalid or truncated Wii encrypted data.");
                                extractor.CopyPayload(0, regionSectors, payload.AsSpan(list * 64 * WiiRegion.SectorData, regionSectors * WiiRegion.SectorData));
                                prefixBytes += extractor.WriteExceptions(0, regionSectors, prefix.AsSpan(prefixBytes));
                            }
                            if (!await writer.WriteGroupAsync(payload.AsMemory(0, sectors * WiiRegion.SectorData),
                                firstSector * WiiRegion.SectorData, prefix.AsMemory(0, prefixBytes), ct))
                                return RvzWriter.OutputLimit();
                        }
                    }
                    int entry = partitionEntry + titleKey.Length;
                    BinaryPrimitives.WriteUInt32BigEndian(partitionTable.AsSpan(entry), checked((uint)(partition.DataOffset / WiiRegion.SectorSize)));
                    BinaryPrimitives.WriteUInt32BigEndian(partitionTable.AsSpan(entry + 4), checked((uint)partition.Sectors));
                    BinaryPrimitives.WriteUInt32BigEndian(partitionTable.AsSpan(entry + 8), (uint)firstGroup);
                    BinaryPrimitives.WriteUInt32BigEndian(partitionTable.AsSpan(entry + 12), (uint)(writer.Groups - firstGroup));
                }
                finally { CryptographicOperations.ZeroMemory(titleKey); }
            }
            if (source.Length != layout.Length)
                return Invalid("Wii disc length changed during encoding.");
            return await writer.CompleteAsync(RvzCodecFamily.Wii, layout.DiscHeader, layout.Length, partitionTable, ct);
        }
        finally
        {
            if (payload is not null)
                ArrayPool<byte>.Shared.Return(payload);
            if (prefix is not null)
                ArrayPool<byte>.Shared.Return(prefix);
        }
    }

    private static RvzEncodeResult.Failure Invalid(string description) => new(RvzEncodeFailureKind.InvalidSource, description);
}
