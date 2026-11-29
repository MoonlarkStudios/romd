using Romd.Application.Common.Content;

namespace Romd.Infrastructure.Storage;

/// <param name="PeakQueued">Lifetime peak of both queues together.</param>
/// <param name="PeakQueuedPerLane">Lifetime peak of either queue alone, which <c>maximumQueued</c> bounds.</param>
internal readonly record struct ReadAdmissionSnapshot(int Active, int InteractiveQueued, int BulkQueued, int PeakQueued,
    int PeakQueuedPerLane)
{
    internal int Queued => InteractiveQueued + BulkQueued;
}

/// <summary>
///     One bounded admission for every decoded reader; a returned lease transfers its slot to the oldest eligible waiter.
///     Interactive reads queue FIFO and may use every slot. Bulk reads queue FIFO in their own lane, hold at most
///     <c>maximumConcurrent - interactiveReserve</c> slots and receive a slot only while no interactive read waits.
/// </summary>
internal sealed class ReadDecoderAdmission : IDisposable
{
    private readonly object _gate = new();
    private readonly int _maximumConcurrent;
    private readonly int _maximumBulk;
    private readonly int _maximumQueued;
    private readonly LinkedList<Waiter> _interactive = [];
    private readonly LinkedList<Waiter> _bulk = [];
    private int _active;
    private int _activeBulk;
    private int _peakQueued;
    private int _peakQueuedPerLane;
    private bool _disposed;

    /// <param name="maximumQueued">The waiter bound of each lane, so waiting bulk transfers never refuse an interactive read.</param>
    internal ReadDecoderAdmission(int maximumConcurrent, int maximumQueued, int interactiveReserve)
    {
        _maximumConcurrent = maximumConcurrent;
        _maximumQueued = maximumQueued;
        _maximumBulk = maximumConcurrent - interactiveReserve;
    }

    internal ValueTask<Lease> EnterAsync(RomReadDemand demand, TimeSpan timeout, CancellationToken ct)
    {
        bool bulk = demand == RomReadDemand.Bulk;
        Waiter waiter;
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            ct.ThrowIfCancellationRequested();
            var lane = bulk ? _bulk : _interactive;
            if (lane.Count == 0 && CanGrant(bulk))
                return ValueTask.FromResult(Grant(bulk));
            if (timeout == TimeSpan.Zero || lane.Count >= _maximumQueued)
                throw CapacityUnavailable();
            waiter = new Waiter(bulk);
            waiter.Node = lane.AddLast(waiter);
            _peakQueued = Math.Max(_peakQueued, _interactive.Count + _bulk.Count);
            _peakQueuedPerLane = Math.Max(_peakQueuedPerLane, lane.Count);
        }
        return WaitAsync(waiter, timeout, ct);
    }

    // Bulk never takes a reserved slot or a slot an interactive waiter is owed.
    private bool CanGrant(bool bulk) =>
        _active < _maximumConcurrent && (!bulk || (_activeBulk < _maximumBulk && _interactive.Count == 0));

    private Lease Grant(bool bulk)
    {
        _active++;
        if (bulk)
            _activeBulk++;
        return new Lease(this, bulk);
    }

    private void GrantWaiters()
    {
        while (!_disposed && (_interactive.First ?? _bulk.First) is { } next && CanGrant(next.Value.Bulk))
        {
            next.List!.Remove(next);
            next.Value.Completion.SetResult(Grant(next.Value.Bulk));
        }
    }

    private async ValueTask<Lease> WaitAsync(Waiter waiter, TimeSpan timeout, CancellationToken ct)
    {
        try
        {
            return await waiter.Completion.Task.WaitAsync(timeout, ct);
        }
        catch (Exception error)
        {
            Lease? granted = null;
            lock (_gate)
            {
                if (waiter.Node!.List is { } lane)
                {
                    lane.Remove(waiter.Node);
                    waiter.Completion.TrySetCanceled();
                    GrantWaiters();
                }
                else if (waiter.Completion.Task.IsCompletedSuccessfully)
                {
                    // Grant can win just after WaitAsync observes cancellation/timeout.
                    // This caller never received the lease, so it must return that slot itself.
                    granted = waiter.Completion.Task.Result;
                }
                else if (waiter.Completion.Task.IsFaulted)
                {
                    _ = waiter.Completion.Task.Exception;
                }
            }
            granted?.Dispose();
            if (error is TimeoutException)
                throw CapacityUnavailable();
            throw;
        }
    }

    internal ReadAdmissionSnapshot Observe()
    {
        lock (_gate)
            return new(_active, _interactive.Count, _bulk.Count, _peakQueued, _peakQueuedPerLane);
    }

    private void Release(bool bulk)
    {
        lock (_gate)
        {
            _active--;
            if (bulk)
                _activeBulk--;
            if (_active < 0 || _activeBulk < 0)
                throw new InvalidOperationException("Decoded reader capacity was returned twice.");
            GrantWaiters();
        }
    }

    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposed)
                return;
            _disposed = true;
            foreach (var lane in (LinkedList<Waiter>[])[_interactive, _bulk])
                while (lane.First is { } waiter)
                {
                    lane.RemoveFirst();
                    waiter.Value.Completion.SetException(new ObjectDisposedException(nameof(RomRepresentationDecoder)));
                }
        }
    }

    private static ResourceCapacityException CapacityUnavailable() =>
        new("Media read capacity is occupied; retry later.");

    private sealed class Waiter(bool bulk)
    {
        internal bool Bulk { get; } = bulk;
        internal LinkedListNode<Waiter>? Node;
        internal TaskCompletionSource<Lease> Completion { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    internal sealed class Lease : IDisposable
    {
        private readonly bool _bulk;
        private ReadDecoderAdmission? _owner;

        internal Lease(ReadDecoderAdmission owner, bool bulk) => (_owner, _bulk) = (owner, bulk);

        public void Dispose() => Interlocked.Exchange(ref _owner, null)?.Release(_bulk);
    }
}
