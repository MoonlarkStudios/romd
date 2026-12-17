using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Romd.Infrastructure.Dats;

/// <summary>
/// Process.Start installs a process-wide SIGCHLD handler that reaps even native children when
/// .NET is PID 1. The media supervisor must collect its own wait status. Launch the reader
/// without installing that handler and wait exclusively for the PID returned by posix_spawnp.
/// The pinned Go reader runs as a single process. A wrapper that forks would require
/// separate handling of descendants adopted by the worker when it runs as PID 1.
/// </summary>
internal static class LinuxCatalogReader
{
    private const int NoHang = 1;
    private const int Interrupted = 4;
    private const int NoSuchProcess = 3;
    private const int SigKill = 9;
    private const short SetProcessGroup = 0x02;

    internal static async Task<bool> RunAsync(ProcessStartInfo start, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        int pid = Start(start);
        while (true)
        {
            int result = WaitPid(pid, out int status, NoHang);
            if (result == pid)
                return status == 0; // Only a normal exit with code zero succeeds.
            if (result < 0)
            {
                int error = Marshal.GetLastPInvokeError();
                if (error == Interrupted)
                    continue;
                throw new Win32Exception(error);
            }

            try
            {
                await Task.Delay(20, ct);
            }
            catch (OperationCanceledException)
            {
                // This loop is the sole wait owner. Even if the reader just exited, its
                // unreaped PID still pins the process group while we signal it.
                if (Kill(-pid, SigKill) != 0 && Marshal.GetLastPInvokeError() != NoSuchProcess)
                    throw new Win32Exception(Marshal.GetLastPInvokeError());
                while (WaitPid(pid, out _, 0) < 0)
                {
                    int error = Marshal.GetLastPInvokeError();
                    if (error != Interrupted)
                        throw new Win32Exception(error);
                }
                throw;
            }
        }
    }

    private static int Start(ProcessStartInfo start)
    {
        string?[] argv = [start.FileName, .. start.ArgumentList, null];
        string?[] env = [.. start.Environment.Select(pair => pair.Key + "=" + pair.Value), null];
        Check(ActionsInit(out var actions));
        try
        {
            // The reader communicates through its output directory. Discard both diagnostic
            // streams at the source and never inherit a staging lease or an unrelated pipe.
            for (int fd = 0; fd < 3; fd++)
                Check(AddOpen(ref actions, fd, "/dev/null", 2, 0)); // O_RDWR
            Check(CloseFrom(ref actions, 3));
            Check(AttributesInit(out var attributes));
            try
            {
                // With the initial pgroup of zero the child starts as its own group leader.
                Check(SetFlags(ref attributes, SetProcessGroup));
                Check(Spawn(out int pid, start.FileName, ref actions, ref attributes, argv, env));
                return pid;
            }
            finally { AttributesDestroy(ref attributes); }
        }
        finally { ActionsDestroy(ref actions); }
    }

    private static void Check(int error)
    {
        if (error != 0)
            throw new Win32Exception(error);
    }

    // glibc stores both opaque spawn objects inline on Linux x64 and arm64.
    [StructLayout(LayoutKind.Sequential, Size = 1024)]
    private struct SpawnStorage { private nint _alignment; }

    [DllImport("libc", EntryPoint = "posix_spawn_file_actions_init")]
    private static extern int ActionsInit(out SpawnStorage actions);
    [DllImport("libc", EntryPoint = "posix_spawn_file_actions_destroy")]
    private static extern int ActionsDestroy(ref SpawnStorage actions);
    [DllImport("libc", EntryPoint = "posix_spawn_file_actions_addopen")]
    private static extern int AddOpen(ref SpawnStorage actions, int fd, string path, int flags, uint mode);
    [DllImport("libc", EntryPoint = "posix_spawn_file_actions_addclosefrom_np")]
    private static extern int CloseFrom(ref SpawnStorage actions, int fd);
    [DllImport("libc", EntryPoint = "posix_spawnattr_init")]
    private static extern int AttributesInit(out SpawnStorage attributes);
    [DllImport("libc", EntryPoint = "posix_spawnattr_destroy")]
    private static extern int AttributesDestroy(ref SpawnStorage attributes);
    [DllImport("libc", EntryPoint = "posix_spawnattr_setflags")]
    private static extern int SetFlags(ref SpawnStorage attributes, short flags);
    [DllImport("libc", EntryPoint = "posix_spawnp")]
    private static extern int Spawn(out int pid, string executable, ref SpawnStorage actions,
        ref SpawnStorage attributes, string?[] argv, string?[] env);
    [DllImport("libc", EntryPoint = "waitpid", SetLastError = true)]
    private static extern int WaitPid(int pid, out int status, int options);
    [DllImport("libc", EntryPoint = "kill", SetLastError = true)]
    private static extern int Kill(int pid, int signal);
}
