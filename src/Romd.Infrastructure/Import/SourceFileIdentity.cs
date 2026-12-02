using System.Buffers;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Romd.Infrastructure.Import;

/// <summary>
///     The version of a source file: size and mtime everywhere, plus (device, inode) and change
///     time where the platform reports them. Size and mtime alone miss a same-size replacement
///     that preserves mtime; a rename changes the inode and an in-place rewrite changes the change
///     time. Metadata one side lacks never matches the other side's value.
/// </summary>
public sealed record SourceFileIdentity(
    long SizeBytes, DateTime LastWriteTimeUtc, ulong? Device, ulong? Inode, long? ChangeTimeNanoseconds)
{
    private const int EPerm = 1;
    private const int EnoEnt = 2;
    private const int ENxio = 6;
    private const int EAccess = 13;
    private const int ENoDev = 19;
    private const int EnoTDir = 20;
    private const uint FileTypeMask = 0xF000;
    private const uint CifsMagic = 0xFF534D42;
    private const uint Smb2Magic = 0xFE534D42;
    private const uint SmbMagic = 0x517B;
    private const uint FuseMagic = 0x65735546;
    private const uint MsdosMagic = 0x4D44;
    private const uint ExfatMagic = 0x2011BAB0;
    internal static readonly TimeSpan ImportIndexQuietWindow = TimeSpan.FromSeconds(2);

    private static int ELoop => OperatingSystem.IsMacOS() ? 62 : 40;
    private static int EOpNotSupp => OperatingSystem.IsMacOS() ? 102 : 95;
    private const uint RegularFileType = 0x8000;

    private static bool NativeStat => (OperatingSystem.IsLinux() || OperatingSystem.IsMacOS()) &&
        RuntimeInformation.ProcessArchitecture is Architecture.X64 or Architecture.Arm64;

    private static bool DarwinX64 => OperatingSystem.IsMacOS() && RuntimeInformation.ProcessArchitecture == Architecture.X64;

    // O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC. Linux arm64 moves O_NOFOLLOW from 0x20000.
    private static int ReadRegularFileFlags => OperatingSystem.IsMacOS()
        ? 0x4 | 0x100 | 0x1000000
        : 0x800 | (RuntimeInformation.ProcessArchitecture == Architecture.X64 ? 0x20000 : 0x8000) | 0x80000;

    /// <summary>Stats the file a path names now.</summary>
    public static SourceFileIdentity Of(string path)
    {
        if (!NativeStat)
        {
            var info = new FileInfo(path);
            return new(info.Length, info.LastWriteTimeUtc, null, null, null);
        }

        return Parse(StatPath(path));
    }

    /// <summary>The device a directory is on now, where the platform reports one.</summary>
    internal static ulong? DeviceOf(string directory) => NativeStat ? Parse(StatPath(directory)).Device : null;

    /// <summary>
    ///     A directory's device and inode now, where the platform reports them. The inode is left out
    ///     where the directory's filesystem does not keep inode numbers stable.
    /// </summary>
    internal static SourceRootIdentity DirectoryOf(string directory)
    {
        if (!NativeStat)
            return new(null, null);
        var identity = Parse(StatPath(directory));
        return new(identity.Device, KeepsInodes(directory) ? identity.Inode : null);
    }

    /// <summary>
    ///     Linux SMB/CIFS clients number inodes themselves with <c>noserverino</c>, which the kernel
    ///     also turns on when the server hands out no inode numbers, and FUSE does without
    ///     <c>use_ino</c>. Either can give an unchanged file a new inode once it leaves the client's
    ///     inode cache. Neither mount option shows in the filesystem type, so every such mount counts.
    ///     FAT (<c>vfat</c>, <c>msdos</c>) and exFAT number each inode from <c>iunique()</c> as it
    ///     enters the inode cache, so they renumber the same way.
    /// </summary>
    internal static bool LinuxFilesystemKeepsInodes(uint type) =>
        type is not (CifsMagic or Smb2Magic or SmbMagic or FuseMagic or MsdosMagic or ExfatMagic);

    /// <summary>Darwin's SMB and WebDAV clients and FUSE filesystems (macFUSE, osxfuse) number inodes themselves.</summary>
    internal static bool DarwinFilesystemKeepsInodes(string type) =>
        type is not ("smbfs" or "webdav") && !type.Contains("fuse", StringComparison.Ordinal);

    // f_type is the first, word-sized field of Linux's statfs. Darwin's 64-bit-inode statfs has
    // its 16-byte, NUL-terminated f_fstypename at 72.
    private static bool KeepsInodes(string directory)
    {
        byte[] statfs = new byte[4096];
        if ((DarwinX64 ? StatFsDarwin64(directory, statfs) : StatFs(directory, statfs)) != 0)
            throw StatFailure(Marshal.GetLastPInvokeError(), directory);
        if (!OperatingSystem.IsMacOS())
            return LinuxFilesystemKeepsInodes((uint)BitConverter.ToUInt64(statfs, 0));
        return DarwinFilesystemKeepsInodes(DarwinFilesystemName(statfs));
    }

    /// <summary>
    ///     Whether this open file is on a filesystem known to provide the identity the cross-run index needs.
    ///     Check the handle because the import can cross a mount below its root, or even mount one file.
    /// </summary>
    internal static bool SupportsImportIndex(SafeFileHandle handle, SourceFileIdentity identity, DateTimeOffset observedAt)
    {
        if (!NativeStat || !ChangeTimeIsSettled(identity.ChangeTimeNanoseconds, observedAt))
            return false;

        byte[] statfs = ArrayPool<byte>.Shared.Rent(4096);
        bool added = false;
        try
        {
            handle.DangerousAddRef(ref added);
            int descriptor = checked((int)handle.DangerousGetHandle());
            if ((DarwinX64 ? FstatFsDarwin64(descriptor, statfs) : FstatFs(descriptor, statfs)) != 0)
                return false;
            return OperatingSystem.IsMacOS()
                ? DarwinFilesystemSupportsImportIndex(DarwinFilesystemName(statfs), identity.ChangeTimeNanoseconds)
                : LinuxFilesystemSupportsImportIndex((uint)BitConverter.ToUInt64(statfs, 0), identity.ChangeTimeNanoseconds);
        }
        catch (EntryPointNotFoundException)
        {
            return false;
        }
        finally
        {
            if (added)
                handle.DangerousRelease();
            ArrayPool<byte>.Shared.Return(statfs);
        }
    }

    // ext-family magic also covers seconds-only inodes, and overlay can expose the lower
    // filesystem's clock. Accept whole seconds only as ordinary import inputs.
    private static bool HasSubsecondChangeTime(long? changeTime) =>
        changeTime is { } nanoseconds && nanoseconds % 1_000_000_000 != 0;

    // Linux can preserve ctime through two writes in the same jiffy. Take the cutoff before the
    // first measurement, so an old timestamp demonstrates a later mutation would cross its bucket.
    internal static bool ChangeTimeIsSettled(long? changeTime, DateTimeOffset observedAt) =>
        changeTime is { } nanoseconds && nanoseconds <=
        (Int128)(observedAt.UtcTicks - DateTime.UnixEpoch.Ticks - ImportIndexQuietWindow.Ticks) * TimeSpan.NanosecondsPerTick;

    internal static bool LinuxFilesystemSupportsImportIndex(uint type, long? changeTime) => HasSubsecondChangeTime(changeTime) && type is
        0x0000EF53 or // ext2, ext3, ext4
        0x58465342 or // XFS
        0x9123683e or // Btrfs
        0x2fc12fc1 or // ZFS
        0x01021994 or // tmpfs
        0x794c7630; // overlayfs

    internal static bool DarwinFilesystemSupportsImportIndex(string type, long? changeTime) =>
        HasSubsecondChangeTime(changeTime) && type is "apfs" or "zfs";

    private static string DarwinFilesystemName(byte[] statfs)
    {
        var name = statfs.AsSpan(72, 16);
        int end = name.IndexOf((byte)0);
        return Encoding.ASCII.GetString(end < 0 ? name : name[..end]);
    }

    /// <summary>Stats the regular file a path names now; a FIFO, device or directory is not a source file.</summary>
    internal static SourceFileIdentity OfRegularFile(string path)
    {
        if (!NativeStat)
            return IsLinkOrDirectory(path) ? throw NotRegular() : Of(path);

        byte[] stat = StatPath(path);
        return IsRegular(stat) ? Parse(stat) : throw NotRegular();
    }

    /// <summary>Stats the file an open handle holds, whatever its path names now.</summary>
    public static SourceFileIdentity Of(SafeFileHandle handle) =>
        NativeStat
            ? Parse(StatHandle(handle))
            : new(RandomAccess.GetLength(handle), File.GetLastWriteTimeUtc(handle), null, null, null);

    /// <summary>
    ///     Opens a regular file for reading. It never follows a symbolic link the path ends in and never
    ///     waits on a FIFO or device, and anything but a regular file is rejected once it is open.
    /// </summary>
    internal static FileStream OpenRegularFile(string path)
    {
        if (!NativeStat)
        {
            if (IsLinkOrDirectory(path))
                throw NotRegular();
            return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        }

        int descriptor = OpenNative(path, ReadRegularFileFlags);
        if (descriptor < 0)
            throw OpenFailure(Marshal.GetLastPInvokeError(), path);
        var handle = new SafeFileHandle(descriptor, ownsHandle: true);
        try
        {
            if (!IsRegular(StatHandle(handle)))
                throw NotRegular();
            return new FileStream(handle, FileAccess.Read);
        }
        catch
        {
            handle.Dispose();
            throw;
        }
    }

    private static byte[] StatPath(string path)
    {
        byte[] stat = new byte[256];
        if ((DarwinX64 ? StatDarwin64(path, stat) : Stat(path, stat)) == 0)
            return stat;
        throw StatFailure(Marshal.GetLastPInvokeError(), path);
    }

    // A folder above the file that lost search permission denies the lookup; that fails the item.
    internal static Exception StatFailure(int error, string path) => error switch
    {
        EnoEnt => new FileNotFoundException("The source file does not exist.", path),
        EnoTDir => new DirectoryNotFoundException($"A directory of '{path}' does not exist."),
        EAccess or EPerm => Denied(path),
        _ => new IOException($"The source file '{path}' could not be measured.", new Win32Exception(error))
    };

    private static byte[] StatHandle(SafeFileHandle handle)
    {
        bool added = false;
        try
        {
            handle.DangerousAddRef(ref added);
            byte[] stat = new byte[256];
            int descriptor = checked((int)handle.DangerousGetHandle());
            if ((DarwinX64 ? FstatDarwin64(descriptor, stat) : Fstat(descriptor, stat)) != 0)
                throw new IOException("The open source file could not be measured.", new Win32Exception(Marshal.GetLastPInvokeError()));
            return stat;
        }
        finally
        {
            if (added)
                handle.DangerousRelease();
        }
    }

    // A symbolic link the path ends in fails with ELOOP. A socket fails with ENXIO on Linux and
    // EOPNOTSUPP on Darwin, and a device without a driver with ENXIO or ENODEV.
    internal static Exception OpenFailure(int error, string path) => error switch
    {
        EnoEnt => new FileNotFoundException("The source file does not exist.", path),
        EnoTDir => new DirectoryNotFoundException($"A directory of '{path}' does not exist."),
        EAccess or EPerm => Denied(path),
        ENxio or ENoDev => NotRegular(),
        _ when error == ELoop || error == EOpNotSupp => NotRegular(),
        _ => new IOException($"The source file '{path}' could not be opened.", new Win32Exception(error))
    };

    private static UnauthorizedAccessException Denied(string path) => new($"Access to the source file '{path}' is denied.");

    private static bool IsLinkOrDirectory(string path) =>
        (File.GetAttributes(path) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0;

    private static InvalidDataException NotRegular() => new("The source file is not a regular file.");

    // st_mode is a 16-bit field at 4 on Darwin, and 32 bits at 24 on Linux x64 or 16 on Linux arm64.
    private static bool IsRegular(byte[] stat)
    {
        uint mode = OperatingSystem.IsMacOS()
            ? BitConverter.ToUInt16(stat, 4)
            : BitConverter.ToUInt32(stat, RuntimeInformation.ProcessArchitecture == Architecture.X64 ? 24 : 16);
        return (mode & FileTypeMask) == RegularFileType;
    }

    // Linux glibc/musl x64 and arm64 share these stat offsets: 64-bit dev and inode, size at 48,
    // then mtime and ctime timespecs at 88 and 104. Darwin's 64-bit-inode stat has a 32-bit dev,
    // its inode at 8, mtime and ctime at 48 and 64, and size at 96.
    private static SourceFileIdentity Parse(byte[] stat)
    {
        bool mac = OperatingSystem.IsMacOS();
        ulong device = mac ? BitConverter.ToUInt32(stat, 0) : BitConverter.ToUInt64(stat, 0);
        ulong inode = BitConverter.ToUInt64(stat, 8);
        long size = BitConverter.ToInt64(stat, mac ? 96 : 48);
        int mtime = mac ? 48 : 88;
        int ctime = mac ? 64 : 104;
        var lastWrite = DateTime.UnixEpoch.AddTicks(checked(BitConverter.ToInt64(stat, mtime) * TimeSpan.TicksPerSecond +
            BitConverter.ToInt64(stat, mtime + 8) / TimeSpan.NanosecondsPerTick));
        long changed = checked(BitConverter.ToInt64(stat, ctime) * 1_000_000_000 + BitConverter.ToInt64(stat, ctime + 8));
        return new(size, lastWrite, device, inode, changed);
    }

    [DllImport("libc", EntryPoint = "stat", SetLastError = true)]
    private static extern int Stat([MarshalAs(UnmanagedType.LPUTF8Str)] string path, [Out] byte[] stat);

    [DllImport("libc", EntryPoint = "stat$INODE64", SetLastError = true)]
    private static extern int StatDarwin64([MarshalAs(UnmanagedType.LPUTF8Str)] string path, [Out] byte[] stat);

    [DllImport("libc", EntryPoint = "fstat", SetLastError = true)]
    private static extern int Fstat(int descriptor, [Out] byte[] stat);

    [DllImport("libc", EntryPoint = "fstat$INODE64", SetLastError = true)]
    private static extern int FstatDarwin64(int descriptor, [Out] byte[] stat);

    [DllImport("libc", EntryPoint = "statfs", SetLastError = true)]
    private static extern int StatFs([MarshalAs(UnmanagedType.LPUTF8Str)] string path, [Out] byte[] statfs);

    [DllImport("libc", EntryPoint = "statfs$INODE64", SetLastError = true)]
    private static extern int StatFsDarwin64([MarshalAs(UnmanagedType.LPUTF8Str)] string path, [Out] byte[] statfs);

    [DllImport("libc", EntryPoint = "fstatfs", SetLastError = true)]
    private static extern int FstatFs(int descriptor, [Out] byte[] statfs);

    [DllImport("libc", EntryPoint = "fstatfs$INODE64", SetLastError = true)]
    private static extern int FstatFsDarwin64(int descriptor, [Out] byte[] statfs);

    [DllImport("libc", EntryPoint = "open", SetLastError = true)]
    private static extern int OpenNative([MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags);
}
