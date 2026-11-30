namespace Romd.Admin.Application.Titles.Enrichment;

/// <summary>How a <see cref="ITitleEnrichmentPipeline" /> caller claims the title it enriches.</summary>
public enum TitleEnrichmentLockMode
{
    /// <summary>
    ///     A single-title job holds the lock from snapshot load to its last title write, across provider calls. A
    ///     title still held when the wait ends defers the job without spending its retry budget.
    /// </summary>
    Session,

    /// <summary>
    ///     Batch callers try the lock only in each commit transaction, so they never hold a connection across
    ///     provider calls. A held title is left unwritten and the job defers to retry it.
    /// </summary>
    Transaction
}
