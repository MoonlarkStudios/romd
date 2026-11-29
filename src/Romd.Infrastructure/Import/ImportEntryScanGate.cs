namespace Romd.Infrastructure.Import;

/// <summary>
///     Lets at most one request-time archive metadata scan run per host. A scan holds it until its
///     reads really finish, including after its request stopped waiting, so a stalled mount ties up
///     at most one thread; requests that find it taken skip the scan instead of queueing.
/// </summary>
public sealed class ImportEntryScanGate
{
    private int _taken;

    internal bool TryEnter() => Interlocked.CompareExchange(ref _taken, 1, 0) == 0;

    internal void Exit() => Volatile.Write(ref _taken, 0);
}
