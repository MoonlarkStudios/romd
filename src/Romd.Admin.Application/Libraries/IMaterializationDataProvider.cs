using Romd.Domain.Libraries;

namespace Romd.Admin.Application.Libraries;

/// <summary>Worker materialization candidate port; shares the read-only contract with draft evaluation.</summary>
public interface IMaterializationDataProvider : ILibraryCandidateReader
{
    /// <summary>Null means the source is unavailable. An empty list is a valid projection.</summary>
    Task<IReadOnlyList<TitleCandidates>?> GetSourceCandidatesAsync(
        int libraryId, LibraryConfiguration config, CancellationToken ct);
}
