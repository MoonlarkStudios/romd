namespace Romd.Admin.Application.Titles;

/// <summary>
///     Serializes enrichment-family writers of one title so a writer never commits over a snapshot another
///     enrichment writer is still working from. It covers the single title revision; it is not a row lock and
///     does not replace the revision check on every staged title write.
/// </summary>
public interface ITitleEnrichmentLock
{
    /// <summary>
    ///     Holds the title's enrichment lock on a dedicated connection until the returned lease is disposed, polling
    ///     until <paramref name="wait" /> elapses. Null when another enrichment writer still holds it. A dropped
    ///     connection releases the lock, so a crashed holder never leaves the title locked.
    /// </summary>
    Task<IAsyncDisposable?> TryAcquireSessionAsync(int titleId, TimeSpan wait, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Takes the title's enrichment lock until the caller's transaction ends, without waiting. False while another
    ///     enrichment writer holds it; the caller then leaves the title unwritten.
    /// </summary>
    Task<bool> TryLockInTransactionAsync(int titleId, CancellationToken cancellationToken = default);
}
