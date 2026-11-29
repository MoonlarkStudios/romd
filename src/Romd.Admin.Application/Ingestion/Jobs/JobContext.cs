namespace Romd.Admin.Application.Ingestion.Jobs;

public sealed class JobContext
{
    public const int MaxUploadDeferrals = 8;
    private readonly Action<string, bool>? _onDeferral;
    private readonly Action<string>? _onCapacityDeferral;
    private bool _deferralRecorded;
    private readonly Action? _onUploadProgress;
    private bool _madeUploadProgress;
    private readonly Func<CancellationToken, Task> _checkpointDelegate;
    private readonly Func<CancellationToken, Task<bool>> _hasExecutionOwnershipDelegate;
    private readonly Func<Func<CancellationToken, Task>, CancellationToken, Task> _ownedMutationDelegate;

    public JobContext(
        string? workspacePath,
        Func<CancellationToken, Task> checkpointDelegate,
        CancellationToken cancellationToken,
        Func<CancellationToken, Task<bool>>? hasExecutionOwnershipDelegate = null,
        Func<Func<CancellationToken, Task>, CancellationToken, Task>? ownedMutationDelegate = null, Guid? jobId = null,
        Action<string, bool>? onDeferral = null, Action? onUploadProgress = null, Action<string>? onCapacityDeferral = null)
    {
        _onDeferral = onDeferral;
        _onCapacityDeferral = onCapacityDeferral;
        _onUploadProgress = onUploadProgress;
        WorkspacePath = workspacePath;
        JobId = jobId;
        _checkpointDelegate = checkpointDelegate;
        _hasExecutionOwnershipDelegate = hasExecutionOwnershipDelegate ?? (_ => Task.FromResult(true));
        _ownedMutationDelegate = ownedMutationDelegate ?? ((mutation, ct) => mutation(ct));
        CancellationToken = cancellationToken;
    }

    /// <summary>The earliest instant at which this unfinished job may execute again.</summary>
    public DateTimeOffset? DeferredUntil { get; private set; }

    public void RequestDeferral(DateTimeOffset until, string reason = "Temporary resource or outcome failure.")
    {
        if (!_deferralRecorded)
        {
            _deferralRecorded = true;
            _onDeferral?.Invoke(reason, _madeUploadProgress);
        }
        ExtendDeferral(until);
    }

    /// <summary>
    ///     Waiting for a slot held by a live run is not a failure to make progress: it neither spends nor starts the
    ///     retry budget. Shortages that may persist, such as staging space or unresolved custody, use
    ///     <see cref="RequestDeferral" />. A budgeted deferral requested in the same attempt is still counted.
    /// </summary>
    public void RequestCapacityDeferral(DateTimeOffset until, string reason)
    {
        if (DeferredUntil is null)
            _onCapacityDeferral?.Invoke(reason);
        ExtendDeferral(until);
    }

    private void ExtendDeferral(DateTimeOffset until)
    {
        if (DeferredUntil is null || until > DeferredUntil)
            DeferredUntil = until;
    }

    /// <summary>Call only after new outcomes are durable, including recovery after a lost checkpoint.</summary>
    public void ReportUploadProgress() => ReportProgress();

    public void ReportProgress()
    {
        _madeUploadProgress = true;
        _onUploadProgress?.Invoke();
    }

    /// <summary>Refresh an unpublished retry after the final outcome flush has established progress.</summary>
    public void RefreshUploadRetry(DateTimeOffset now, int noProgressDeferrals)
    {
        // The pending deferral is already counted. Back off using the preceding stalled attempts.
        if (DeferredUntil is not null)
            DeferredUntil = now.Add(UploadRetryDelay(Math.Max(0, noProgressDeferrals - 1)));
    }

    /// <summary>Exponential backoff with jitter, from 15–30 seconds up to 15–30 minutes.</summary>
    public static TimeSpan UploadRetryDelay(int noProgressDeferrals)
    {
        int seconds = Math.Min(900, 15 << Math.Clamp(noProgressDeferrals, 0, 6));
        return TimeSpan.FromSeconds(Random.Shared.Next(seconds, seconds * 2 + 1));
    }

    /// <summary>Fixed 60–120 second wait with jitter for shared capacity; it does not grow because waiting is not failing.</summary>
    public static TimeSpan CapacityRetryDelay() => TimeSpan.FromSeconds(Random.Shared.Next(60, 121));

    public Guid? JobId { get; }

    public string? WorkspacePath { get; }

    public CancellationToken CancellationToken { get; }

    public Task CheckpointAsync(CancellationToken ct = default)
        => _checkpointDelegate(ct);

    public async Task EnsureExecutionOwnershipAsync(CancellationToken ct = default)
    {
        if (!await _hasExecutionOwnershipDelegate(ct))
        {
            throw new JobExecutionOwnershipLostException();
        }
    }

    public Task ExecuteOwnedMutationAsync(
        Func<CancellationToken, Task> mutation,
        CancellationToken ct = default) =>
        _ownedMutationDelegate(mutation, ct);
}
