namespace Romd.Infrastructure.Import;

/// <summary>
///     The import folder's device and inode, each null where the platform reports none. The inode
///     alone is null where the folder's filesystem does not keep inode numbers stable (SMB/CIFS,
///     FUSE, WebDAV, and FAT or exFAT on Linux): there a file can get a new inode without
///     changing, so no inode under the folder identifies a file. An import whose folder staging
///     never measured has no
///     <see cref="SourceRootIdentity" /> at all.
/// </summary>
public sealed record SourceRootIdentity(ulong? Device, ulong? Inode)
{
    /// <summary>Whether inode numbers under this folder identify files, as recorded when it was measured.</summary>
    public bool KeepsInodes => Device is null || Inode is not null;

    /// <summary>The identity of a measured folder, or null when neither value was recorded.</summary>
    internal static SourceRootIdentity? Recorded(ulong? device, ulong? inode) =>
        device is null && inode is null ? null : new(device, inode);
}
