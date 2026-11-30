using Romd.Admin.Application.Titles.ReadModels;
using Romd.Domain.Catalog;

namespace Romd.Admin.Application.Titles;

/// <summary>Read port for title enrichment status: bulk selection and progress counts.</summary>
public interface ITitleEnrichmentStatusReader
{
    /// <summary>
    ///     Gets, in one read ordered by name, a platform's titles whose status is None, Pending, or LowConfidence, together
    ///     with any of <paramref name="heldTitleIds" /> whatever their status. A bulk run passes the titles it left
    ///     unresolved, so a status another writer commits during selection cannot drop them. <paramref name="scope" />
    ///     restricts both to tracked titles or includes every title.
    /// </summary>
    Task<IReadOnlyList<EnrichmentCandidate>> GetCandidatesAsync(
        int platformId,
        EnrichmentScope scope,
        IReadOnlyCollection<int> heldTitleIds,
        CancellationToken cancellationToken = default);

    /// <summary>Counts enrichment status over the tracked title set, the default bulk scope.</summary>
    Task<TitleEnrichmentStats> GetStatsAsync(CancellationToken cancellationToken = default);
}
