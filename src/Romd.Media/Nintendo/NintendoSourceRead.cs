using Romd.Storage;

namespace Romd.Media.Nintendo;

/// <summary>Fills an encoder input range, observing cancellation even on short reads.</summary>
internal static class NintendoSourceRead
{
    public static async Task<bool> FillAsync(IRandomAccessContent source, long offset, Memory<byte> destination, CancellationToken ct)
    {
        int position = 0;
        while (position < destination.Length)
        {
            ct.ThrowIfCancellationRequested();
            int read;
            try
            { read = await source.ReadAtAsync(offset + position, destination[position..], ct); }
            catch (InvalidDataException) { return false; }
            ct.ThrowIfCancellationRequested();
            if (read <= 0 || read > destination.Length - position)
                return false;
            position += read;
        }
        return true;
    }
}
