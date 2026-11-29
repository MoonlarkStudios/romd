namespace Romd.Infrastructure.Import;

/// <summary>
///     Lets at most one request-time archive metadata scan run per host. A scan holds it until its
///     reads really finish, including after its request stopped waiting, so a stalled mount ties up
///     at most one thread; requests that find it taken skip the scan instead of queueing. It records
///     when it was taken so a skipping request can report how long the running scan has held it.
/// </summary>
public sealed class ImportEntryScanGate
{
    private const long Free = long.MinValue;
    private long _enteredAt = Free;

    /// <summary>
    ///     Takes the gate, or reports how long the scan that holds it has been running.
    /// </summary>
    internal bool TryEnter(TimeProvider clock, out TimeSpan heldFor)
    {
        long now = clock.GetTimestamp();
        long holderEnteredAt = Interlocked.CompareExchange(ref _enteredAt, now, Free);
        bool entered = holderEnteredAt == Free;
        // A holder that entered after this request read the clock has held it for no time yet.
        heldFor = entered || holderEnteredAt > now ? TimeSpan.Zero : clock.GetElapsedTime(holderEnteredAt, now);
        return entered;
    }

    internal void Exit() => Interlocked.Exchange(ref _enteredAt, Free);
}
