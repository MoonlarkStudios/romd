using System.ComponentModel;
using System.Runtime.InteropServices;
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
    internal static ulong? DeviceOf(string directory) => DirectoryOf(directory).Device;

    /// <summary>A directory's device and inode now, from one stat, where the platform reports them.</summary>
    internal static SourceRootIdentity DirectoryOf(string directory)
    {
        if (!NativeStat)
            return new(null, null);
        var identity = Parse(StatPath(directory));
        return new(identity.Device, identity.Inode);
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

    [DllImport("libc", EntryPoint = "open", SetLastError = true)]
    private static extern int OpenNative([MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags);
}
