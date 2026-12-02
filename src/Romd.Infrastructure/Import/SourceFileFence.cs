using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Hashing;

namespace Romd.Infrastructure.Import;

/// <summary>
///     Guards an import read in place from the source (a <see cref="ImportManifestEntryKind.Source" />
///     entry) against the identity staging recorded for it. A mismatch throws
///     <see cref="InvalidDataException" /> so the item fails before any bytes are published.
/// </summary>
public sealed record SourceFileFence(string ImportRoot, SourceFileIdentity Staged) : IVerifiedUploadSource
{
    private string? _sourcePath;
    /// <summary>
    ///     The import root's device and inode at staging. A network share can come back on another
    ///     device after a remount; then the file's size, mtime, inode and change time must still
    ///     match. The inode tells the root itself, emptied by deleting its originals, apart from an
    ///     empty mount point that is another directory. A root staged without an inode is on a
    ///     filesystem that does not keep inode numbers stable, and then no file's inode is compared:
    ///     staging decided that once, so a later remount cannot turn the inode check off.
    /// </summary>
    public SourceRootIdentity? StagedRoot { get; init; }

    /// <summary>
    ///     Applied to the root's and every file's identity the fence measures (not to the root's
    ///     parent), so tests can stand in for a remount.
    /// </summary>
    internal Func<SourceFileIdentity, SourceFileIdentity> Measured { get; init; } = static identity => identity;

    /// <summary>
    ///     This delivery read through the exact staged identity. A remount accepted by the delivery
    ///     fence can still import safely, but is insufficient proof for a later cross-run cache hit.
    /// </summary>
    internal bool ReadExactStagedIdentity { get; private set; }

    /// <summary>
    ///     Opens the original for reading. A missing or unreadable file fails its item, and so does
    ///     anything but a regular file: a symbolic link is never followed and a FIFO or device is
    ///     rejected without waiting on it. A missing file under an unmounted import root is retryable
    ///     I/O (see <see cref="RootUnavailable" />), so an unmounted share defers the job instead of
    ///     failing every remaining item.
    /// </summary>
    public Stream Open(string path)
    {
        ReadExactStagedIdentity = false;
        FileStream stream;
        try
        {
            stream = SourceFileIdentity.OpenRegularFile(path);
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            if (RootUnavailable())
                throw Unavailable(error);
            throw;
        }
        catch (UnauthorizedAccessException error)
        {
            // The runtime wraps EACCES around an IOException, which would defer the job on every
            // attempt. Drop the inner fault so an unreadable original fails only its own item.
            throw new UnauthorizedAccessException($"The source file is not readable: {error.Message}");
        }

        try
        {
            var opened = Measured(SourceFileIdentity.Of(stream.SafeFileHandle));
            var (current, staged) = (Comparable(opened), Comparable(Staged));
            if (current != staged && !(current with { Device = staged.Device } == staged && RootRemounted()))
                throw new InvalidDataException("The source file changed after it was staged.");
            _sourcePath = path;
            return new FencedStream(this, stream, path, opened);
        }
        catch
        {
            stream.Dispose();
            throw;
        }
    }

    Sha256? IVerifiedUploadSource.ReadWitness() =>
        ReadExactStagedIdentity && StagedRoot is { KeepsInodes: true } && _sourcePath is { } path
            ? ImportSourceFingerprint.From(Staged.SizeBytes, Staged.LastWriteTimeUtc, Staged.Device, Staged.Inode,
                Staged.ChangeTimeNanoseconds, inodesAreStable: true)?.Witness(path)
            : null;

    /// <summary>
    ///     Whether the import root looks unmounted: it is gone, or it left the device staging recorded
    ///     for its parent's device, as a share's mount point does once the share is unmounted, or it
    ///     is an empty directory other than the staged one. The staged root itself (its inode, on
    ///     the staged device or remounted on another device of its own) is available even when
    ///     empty, so a file deleted from it fails only its own item. A root that cannot be looked
    ///     up or listed because access is denied is there: each original under it fails as denied.
    /// </summary>
    internal bool RootUnavailable()
    {
        try
        {
            if (StagedRoot is { Device: { } staged } recorded)
            {
                var root = Measured(SourceFileIdentity.Of(ImportRoot));
                if (root.Device != staged &&
                    Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(ImportRoot)) is { Length: > 0 } parent &&
                    root.Device == SourceFileIdentity.DeviceOf(parent))
                    return true;
                if (recorded.Inode is { } inode && root.Inode == inode)
                    return false;
            }
            else if (!Directory.Exists(ImportRoot))
            {
                return true;
            }
            return IsMissingOrEmpty(ImportRoot);
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            return true;
        }
        catch (UnauthorizedAccessException)
        {
            return false;
        }
    }

    internal static bool IsMissingOrEmpty(string root)
    {
        try
        {
            return !Directory.EnumerateFileSystemEntries(root).Any();
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            return true;
        }
    }

    internal static IOException Unavailable(Exception? error = null) => new("The import source folder is not available.", error);

    /// <summary>The identity a file is compared by: without its inode where the root does not keep inodes.</summary>
    private SourceFileIdentity Comparable(SourceFileIdentity identity) =>
        StagedRoot is { KeepsInodes: false } ? identity with { Inode = null } : identity;

    private bool RootRemounted()
    {
        if (StagedRoot?.Device is not { } staged)
            return false;
        try
        {
            return Measured(SourceFileIdentity.Of(ImportRoot)).Device != staged;
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            throw Unavailable(error);
        }
    }

    /// <summary>
    ///     Fails a read past the staged size, and re-stats the path whenever a read delivers the last
    ///     byte or reports the end. A reader that rewinds, as CUE intake does, is checked again before
    ///     it can publish. <see cref="Length" /> and <see cref="Seek" /> pass through.
    /// </summary>
    private sealed class FencedStream(SourceFileFence fence, FileStream inner, string path, SourceFileIdentity opened) : Stream
    {
        public override bool CanRead => inner.CanRead;
        public override bool CanSeek => inner.CanSeek;
        public override bool CanWrite => false;
        public override long Length => inner.Length;

        public override long Position
        {
            get => inner.Position;
            set => inner.Position = value;
        }

        public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

        public override int Read(Span<byte> buffer) => Observe(inner.Read(buffer), buffer.Length);

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            Observe(await inner.ReadAsync(buffer, cancellationToken), buffer.Length);

        public override long Seek(long offset, SeekOrigin origin) => inner.Seek(offset, origin);
        public override void Flush() { }
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing)
                inner.Dispose();
            base.Dispose(disposing);
        }

        public override async ValueTask DisposeAsync()
        {
            await inner.DisposeAsync();
            await base.DisposeAsync();
        }

        private int Observe(int read, int requested)
        {
            long position = inner.Position;
            if (position > opened.SizeBytes || (read == 0 && requested > 0 && position != opened.SizeBytes))
                throw Changed();
            if (position == opened.SizeBytes && (read > 0 || requested > 0) && !Unchanged())
                throw Changed();
            return read;
        }

        private bool Unchanged()
        {
            try
            {
                var current = fence.Measured(SourceFileIdentity.Of(path));
                if (fence.Comparable(current) != fence.Comparable(opened))
                    return false;
                fence.ReadExactStagedIdentity = opened == fence.Staged && current == fence.Staged;
                return true;
            }
            catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
            {
                return fence.RootUnavailable() ? throw Unavailable(error) : false;
            }
        }

        private static InvalidDataException Changed() => new("The source file changed while it was being read.");
    }
}
