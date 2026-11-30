namespace Romd.Infrastructure.Import;

/// <summary>
///     The import folder's device and inode, each null where the platform reports none. An import
///     whose folder staging never measured has no <see cref="SourceRootIdentity" /> at all.
/// </summary>
public sealed record SourceRootIdentity(ulong? Device, ulong? Inode)
{
    /// <summary>The identity of a measured folder, or null when neither value was recorded.</summary>
    internal static SourceRootIdentity? Recorded(ulong? device, ulong? inode) =>
        device is null && inode is null ? null : new(device, inode);
}
