using Romd.Domain.Source.Rom;
using Romd.Media.Inspection;

namespace Romd.Infrastructure.Storage;

/// <summary>
/// The identity prescreen observation shared by import preparation and reconciliation inspection, so both record one
/// deduplicated row for the same content.
/// </summary>
internal static class IdentityLayoutPrescreen
{
    // Stable across releases so a re-import or a reconciliation replays the same observation instead of adding a row per build.
    internal const string Profile = "identity-prescreen/v1";

    /// <summary>
    /// A null-layout observation when the leading bytes of <paramref name="input"/>, positioned at offset zero, prove that no
    /// supervised probe can observe a layout; otherwise null. Reads at most the prefix and the sector-16 descriptor header.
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
            ? new RomLogicalInspection(Guid.NewGuid(), identity, Profile, Profile, observedAt, prefix)
            : null;
    }
}
