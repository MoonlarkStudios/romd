using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Domain.Source.Rom;
using Romd.Media.Inspection;

namespace Romd.Infrastructure.Storage;

/// <summary>
/// The identity prescreen observation shared by import preparation and reconciliation inspection, so both record one
/// deduplicated row for the same content.
/// </summary>
internal static class IdentityLayoutPrescreen
{
    /// <summary>
    /// A null-layout observation when the leading bytes of <paramref name="input"/>, positioned at offset zero, prove that no
    /// supervised probe can observe a layout; otherwise null. Samples only the prefix and the sector-16 descriptor header; it seeks to
    /// the header on a seekable input and reads through to it otherwise, and leaves the input positioned after the bytes it read.
    /// </summary>
    internal static async Task<RomLogicalInspection?> ObserveAsync(Stream input, RomLogicalIdentity identity, DateTimeOffset observedAt, CancellationToken ct)
    {
        long length = identity.Size;
        byte[] prefix = new byte[MediaLayoutPrescreen.PrefixBytesFor(length)];
        byte[] descriptor = new byte[MediaLayoutPrescreen.DescriptorBytesFor(length)];
        await input.ReadExactlyAsync(prefix, ct);
        if (descriptor.Length > 0)
        {
            if (input.CanSeek)
                input.Seek(MediaLayoutPrescreen.DescriptorOffset, SeekOrigin.Begin);
            else
                await input.ReadExactlyAsync(new byte[MediaLayoutPrescreen.DescriptorOffset - prefix.Length], ct);
            await input.ReadExactlyAsync(descriptor, ct);
        }
        return MediaLayoutPrescreen.ExcludesLayout(length, prefix, descriptor)
            ? new RomLogicalInspection(Guid.NewGuid(), identity, LogicalMediaInspectionPolicy.PrescreenProfile, LogicalMediaInspectionPolicy.PrescreenProfile,
                observedAt, prefix)
            : null;
    }
}
