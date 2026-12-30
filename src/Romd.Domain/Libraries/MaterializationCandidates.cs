using Romd.Domain.Catalog.Ratings;

namespace Romd.Domain.Libraries;

/// <summary>
///     Input record representing a title and all candidate DatGame releases for access projection.
/// </summary>
public sealed record TitleCandidates(
    int TitleId,
    int PlatformId,
    string? Genre,
    IReadOnlyList<ContentRating> ContentRatings,
    IReadOnlyList<GameCandidate> Candidates,
    bool IsTracked)
{
    public bool HasLocalPayload { get; init; }
    public string? CatalogGenre { get; init; }
    public IReadOnlyList<int> CollectionIds { get; init; } = [];
    public IReadOnlyList<LibraryInput> MatchedInputs { get; init; } = [];
    public IReadOnlyList<int> PublishedLibraryIds { get; init; } = [];
    // A handpick is a selection inside the source, never proof of membership.
    public int? SourceMemberId { get; init; }
}

/// <summary>
///     A single DatGame release candidate for access projection.
/// </summary>
public sealed record GameCandidate(
    int DatGameId,
    int? CatalogReleaseId,
    int DatFileId,
    string? Revision,
    bool HasOwnedRoms,
    bool IsComplete,
    IReadOnlyList<int> SourceDatFileIds,
    IReadOnlyList<int> RegionIds,
    IReadOnlyList<int> LanguageIds);
