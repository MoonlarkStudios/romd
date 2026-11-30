using Romd.Domain.Source.Dat;

namespace Romd.Admin.Application.Source.Dat;

/// <summary>
///     Result of activating a pending DAT version: the now-Active version and the platforms
///     whose catalog projection this activation's commit marked Dirty.
/// </summary>
public sealed record DatActivationResult
{
    public required DatFile DatFile { get; init; }

    /// <summary>
    ///     Platforms marked Dirty in this call's activation commit. Empty when the call converged
    ///     on an earlier activation; that commit's Dirty state is already durable for recovery.
    /// </summary>
    public required IReadOnlyList<int> DirtiedPlatformIds { get; init; }
}
