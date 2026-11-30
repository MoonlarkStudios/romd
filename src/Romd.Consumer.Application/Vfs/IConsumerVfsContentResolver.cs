using Romd.Application.Common.Content;

namespace Romd.Consumer.Application.Vfs;

/// <summary>Opens a seekable stream for a file that <see cref="ConsumerVfsService"/> authorized in this request.</summary>
public interface IConsumerVfsContentResolver
{
    /// <param name="demand">The decoder share a decoded read may hold; the stream stays seekable either way.</param>
    Task<Stream?> OpenAsync(ConsumerVfsFile file, CancellationToken ct = default,
        RomReadDemand demand = RomReadDemand.Interactive);
}
