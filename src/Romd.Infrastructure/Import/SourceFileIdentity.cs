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
    private const int EnoEnt = 2;
    private const int EnoTDir = 20;

    private static bool NativeStat => (OperatingSystem.IsLinux() || OperatingSystem.IsMacOS()) &&
        RuntimeInformation.ProcessArchitecture is Architecture.X64 or Architecture.Arm64;

    private static bool DarwinX64 => OperatingSystem.IsMacOS() && RuntimeInformation.ProcessArchitecture == Architecture.X64;

    /// <summary>Stats the file a path names now.</summary>
    public static SourceFileIdentity Of(string path)
    {
        if (!NativeStat)
        {
            var info = new FileInfo(path);
            return new(info.Length, info.LastWriteTimeUtc, null, null, null);
        }

        byte[] stat = new byte[256];
        if ((DarwinX64 ? StatDarwin64(path, stat) : Stat(path, stat)) == 0)
            return Parse(stat);
        int error = Marshal.GetLastPInvokeError();
        throw error switch
        {
            EnoEnt => new FileNotFoundException("The source file does not exist.", path),
            EnoTDir => new DirectoryNotFoundException($"A directory of '{path}' does not exist."),
            _ => new IOException($"The source file '{path}' could not be measured.", new Win32Exception(error))
        };
    }

    /// <summary>Stats the file an open handle holds, whatever its path names now.</summary>
    public static SourceFileIdentity Of(SafeFileHandle handle)
    {
        if (!NativeStat)
            return new(RandomAccess.GetLength(handle), File.GetLastWriteTimeUtc(handle), null, null, null);

        bool added = false;
        try
        {
            handle.DangerousAddRef(ref added);
            byte[] stat = new byte[256];
            int descriptor = checked((int)handle.DangerousGetHandle());
            if ((DarwinX64 ? FstatDarwin64(descriptor, stat) : Fstat(descriptor, stat)) != 0)
                throw new IOException("The open source file could not be measured.", new Win32Exception(Marshal.GetLastPInvokeError()));
            return Parse(stat);
        }
        finally
        {
            if (added)
                handle.DangerousRelease();
        }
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
}
