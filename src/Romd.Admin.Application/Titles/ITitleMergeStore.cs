using Romd.Domain.Catalog;

namespace Romd.Admin.Application.Titles;

/// <summary>Port for the writes a title merge stages inside the caller's transaction.</summary>
public interface ITitleMergeStore
{
    /// <summary>
    ///     Locks both title snapshots and the links and entries the merge depends on. Checks reviewed DAT evidence under
    ///     those locks, then stages the merge target written by <see cref="Title.Absorb" />. Returns false if the
    ///     DAT evidence is stale. Contended rows refuse the merge and the caller owns transaction settlement.
    /// </summary>
    Task<bool> TryApplyMergeStagedAsync(Title target, Title source, string? datGroupingEvidence, CancellationToken cancellationToken);

    /// <summary>
    ///     The providers the curator unlinked on the title, whose link and metadata a merge must not absorb. Read
    ///     before the merge's transaction: a later unlink rotates the title, so the staged merge rejects its snapshot.
    /// </summary>
    Task<IReadOnlyList<string>> GetUnlinkedProvidersAsync(int titleId, CancellationToken cancellationToken = default);

    /// <summary>
    ///     Moves retained artwork and consolidates role selections inside a caller-owned transaction.
    ///     The caller owns the flush and commit; source pending imports are invalidated.
    /// </summary>
    Task StageArtworkMergeAsync(int sourceTitleId, int targetTitleId, CancellationToken cancellationToken = default);

    /// <summary>Moves stable releases and player references inside the caller's transaction.</summary>
    Task ReassignTitleReferencesAsync(int sourceTitleId, int targetTitleId, CancellationToken cancellationToken);

    /// <summary>
    ///     Deletes the absorbed merge source, unless tracked intent still requires retaining it as
    ///     UserOnly. Merge consolidates tracking first, so the source is normally hard-deleted.
    /// </summary>
    Task DeleteAbsorbedSourceAsync(int sourceTitleId, CancellationToken cancellationToken = default);
}
