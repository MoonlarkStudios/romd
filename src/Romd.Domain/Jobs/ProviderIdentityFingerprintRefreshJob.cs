namespace Romd.Domain.Jobs;

/// <summary>A worker-only pass through stale provider identity fingerprints.</summary>
public sealed class ProviderIdentityFingerprintRefreshJob : DirectLifecycleJob
{
    public const string Type = "provider-identity-fingerprint-refresh";
    private string _phase = "Pending";

    public override string Phase => _phase;
    public override bool IsTerminal => CompletedAt is not null;
    public override double ProgressPercent => IsTerminal ? 100 : 0;

    internal static ProviderIdentityFingerprintRefreshJob Restore(Guid id, Guid correlationId, string source,
        string phase, string? delivery, DateTimeOffset created, DateTimeOffset? started, DateTimeOffset? completed,
        IReadOnlyList<JobError> errors)
    {
        var job = new ProviderIdentityFingerprintRefreshJob
        {
            Id = id,
            CorrelationId = correlationId,
            SourceFilename = source,
            _phase = phase,
            HangfireJobId = delivery,
            CreatedAt = created,
            StartedAt = started,
            CompletedAt = completed
        };
        job._errors.AddRange(errors);
        return job;
    }

    protected override void TransitionFromPending() => _phase = "Refreshing";
    protected override void SetTerminalPhase(bool hasErrors) => _phase = hasErrors ? "CompletedWithErrors" : "Completed";
    protected override void SetFailedPhase() => _phase = "Failed";
}
