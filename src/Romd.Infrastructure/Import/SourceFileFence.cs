namespace Romd.Infrastructure.Import;

/// <summary>
///     Guards an import read in place from the source (a <see cref="ImportManifestEntryKind.Source" />
///     entry) against the identity staging recorded for it. A mismatch throws
///     <see cref="InvalidDataException" /> so the item fails before any bytes are published.
/// </summary>
public sealed record SourceFileFence(string ImportRoot, SourceFileIdentity Staged)
{
    /// <summary>
    ///     Opens the original for reading. A missing or unreadable file fails its item, and so does
    ///     anything but a regular file: a symbolic link is never followed and a FIFO or device is
    ///     rejected without waiting on it. A missing import root is retryable I/O, so an unmounted
    ///     share defers the job instead of failing every item.
    /// </summary>
    public Stream Open(string path)
    {
        FileStream stream;
        try
        {
            stream = SourceFileIdentity.OpenRegularFile(path);
        }
        catch (Exception error) when (RootUnavailable(error))
        {
            throw new IOException("The import source folder is not available.", error);
        }
        catch (UnauthorizedAccessException error)
        {
            // The runtime wraps EACCES around an IOException, which would defer the job on every
            // attempt. Drop the inner fault so an unreadable original fails only its own item.
            throw new UnauthorizedAccessException($"The source file is not readable: {error.Message}");
        }

        try
        {
            var opened = SourceFileIdentity.Of(stream.SafeFileHandle);
            if (opened != Staged)
                throw new InvalidDataException("The source file changed after it was staged.");
            return new FencedStream(this, stream, path, opened);
        }
        catch
        {
            stream.Dispose();
            throw;
        }
    }

    /// <summary>
    ///     Fails a read past the staged size, and re-stats the path whenever a read delivers the last
    ///     byte or reports the end. A reader that rewinds, as CUE intake does, is checked again before
    ///     it can publish. <see cref="Length" /> and <see cref="Seek" /> pass through.
    /// </summary>
    private bool RootUnavailable(Exception error) =>
        error is FileNotFoundException or DirectoryNotFoundException && !Directory.Exists(ImportRoot);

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
                return SourceFileIdentity.Of(path) == opened;
            }
            catch (Exception error) when (fence.RootUnavailable(error))
            {
                throw new IOException("The import source folder is not available.", error);
            }
            catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
            {
                return false;
            }
        }

        private static InvalidDataException Changed() => new("The source file changed while it was being read.");
    }
}
