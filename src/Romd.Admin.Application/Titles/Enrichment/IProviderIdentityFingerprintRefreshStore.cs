namespace Romd.Admin.Application.Titles.Enrichment;

public interface IProviderIdentityFingerprintRefreshStore
{
    Task<ProviderIdentityFingerprintBacklog> ReadBacklogAsync(CancellationToken ct);

    /// <summary>
    ///     Refreshes and clears invalidations in the caller's owned ReadCommitted transaction.
    ///     A null result means the refresh guard is held elsewhere.
    /// </summary>
    Task<ProviderIdentityFingerprintBatch?> TryRefreshStagedAsync(int afterTitleId, int limit, CancellationToken ct);
}

public sealed record ProviderIdentityFingerprintBacklog(long StaleTitles, bool HasOrphanedInvalidations);
public sealed record ProviderIdentityFingerprintBatch(int LastTitleId, int RefreshedTitles, int RemovedOrphanedInvalidations);
