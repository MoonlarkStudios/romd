using Romd.Domain.Libraries;

namespace Romd.Admin.Application.Libraries;

/// <summary>
///     Read-only title/release facts shared by draft evaluation and saved projections.
/// </summary>
public interface ILibraryCandidateReader
{
    Task<IReadOnlyList<TitleCandidates>> GetCandidatesAsync(
        LibraryConfiguration config,
        CancellationToken ct = default);

    /// <summary>
    ///     Release and ownership facts for one preview batch. The caller already has title
    ///     metadata and ratings. Region and language lists are omitted for this read.
    /// </summary>
    Task<IReadOnlyDictionary<int, IReadOnlyList<GameCandidate>>> GetPreviewGamesAsync(
        IReadOnlyList<int> titleIds,
        CancellationToken ct = default);
}
