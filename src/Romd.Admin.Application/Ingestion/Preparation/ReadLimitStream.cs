namespace Romd.Admin.Application.Ingestion.Preparation;

/// <summary>
///     A forward-only view that ends after <paramref name="limit" /> bytes of <paramref name="inner" />,
///     which it does not own. Streaming one byte past a limit proves the input exceeds it without
///     reading the rest: acceptance bounds uploads by size, and preparation by free space.
/// </summary>
public sealed class ReadLimitStream(Stream inner, long limit) : Stream
{
    private long _remaining = Math.Max(0, limit);

    /// <summary>Whether the limit was read in full, so the input is at least that long.</summary>
    public bool LimitReached => _remaining == 0;

    public override bool CanRead => true;
    public override bool CanSeek => false;
    public override bool CanWrite => false;
    public override long Length => throw new NotSupportedException();

    public override long Position
    {
        get => throw new NotSupportedException();
        set => throw new NotSupportedException();
    }

    public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

    public override int Read(Span<byte> buffer)
    {
        int read = _remaining == 0 ? 0 : inner.Read(buffer[..Allowed(buffer.Length)]);
        _remaining -= read;
        return read;
    }

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
    {
        int read = _remaining == 0 ? 0 : await inner.ReadAsync(buffer[..Allowed(buffer.Length)], cancellationToken);
        _remaining -= read;
        return read;
    }

    public override void Flush() { }
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    private int Allowed(int requested) => (int)Math.Min(requested, _remaining);
}
