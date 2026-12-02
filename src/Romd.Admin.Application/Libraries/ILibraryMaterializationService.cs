using Romd.Domain.Jobs;

namespace Romd.Admin.Application.Libraries;

/// <summary>
///     Orchestrates the materialization of a library's contents.
/// </summary>
public interface ILibraryMaterializationService
{
    /// <summary>
    ///     Materializes a single library: loads candidates, runs 1G1R, replaces materialized items.
    /// </summary>
    Task<MaterializationResult> MaterializeAsync(int libraryId, CancellationToken ct = default);

    /// <summary>
    ///     Publishes for an accepted job and settles its outcome. When concurrent input writers keep the
    ///     input claim busy past its wait limit, nothing is settled and the result is
    ///     <see cref="MaterializationOutcome.Busy" />: the caller retries the same job.
    /// </summary>
    Task<MaterializationResult> PublishForJobAsync(MaterializationJob job, CancellationToken ct = default);

    /// <summary>
    ///     Flags all libraries that include the given platform for rematerialization.
    /// </summary>
    Task FlagAffectedLibrariesAsync(int? platformId, CancellationToken ct = default);
}

/// <summary>
///     How a materialization run ended: publication, deferral because inputs are not stable, or a busy
///     input claim that left the run unsettled.
/// </summary>
public enum MaterializationOutcome
{
    Materialized = 0,
    Deferred = 1,

    /// <summary>
    ///     Input writers held the claim guard past its wait limit. No revision change was observed and
    ///     nothing was settled, so the same run can be retried.
    /// </summary>
    Busy = 2
}

/// <summary>
///     Result of a materialization run.
/// </summary>
public sealed record MaterializationResult(
    int IncludedReleaseCount,
    int ExcludedTitleCount,
    int TotalTitleCount,
    MaterializationOutcome Outcome = MaterializationOutcome.Materialized)
{
    /// <summary>
    ///     A run that could not publish because the catalog is pending or inputs changed; zero published counts.
    /// </summary>
    public static MaterializationResult Deferred() =>
        new(0, 0, 0, MaterializationOutcome.Deferred);

    /// <summary>
    ///     A run that could not claim its inputs because writers held the claim guard; zero published counts.
    /// </summary>
    public static MaterializationResult Busy() =>
        new(0, 0, 0, MaterializationOutcome.Busy);
}
