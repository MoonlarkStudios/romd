namespace Romd.Contracts.Management.Libraries;

public sealed record LibraryPublicationReview(
    Guid Revision,
    DateTimeOffset CheckedAt,
    DateTimeOffset? PublishedAt,
    int PublishedGames,
    int ProjectedGames,
    int AssignedAccounts,
    int AddedGames,
    int RemovedGames,
    IReadOnlyList<LibraryPublicationGame> AddedExamples,
    IReadOnlyList<LibraryPublicationGame> RemovedExamples,
    int ShelvesEmptied,
    IReadOnlyList<string> ShelvesEmptiedExamples)
{
    public string ObservationId { get; init; } = string.Empty;
    public IReadOnlyList<LibraryExceptionReview> Exceptions { get; init; } = [];
    public string? ExceptionReviewId { get; init; }
    public IReadOnlyList<LibraryPublicationShelfChange> ShelfChanges { get; init; } = [];
}

public sealed record LibraryPublicationShelfChange(
    string CollectionId,
    string Name,
    string Change,
    int LiveCount,
    int DraftCount,
    bool OrderChanged,
    bool FeaturedChanged,
    bool ContentChanged,
    bool DetailsChanged,
    int? LivePosition,
    int? DraftPosition,
    bool? LiveFeatured,
    bool? DraftFeatured);

public sealed record LibraryPublicationGame(string Id, string Name, string? Reason);

public sealed record LibraryPublicationAttempt(
    Guid JobId, string Phase, bool IsTerminal, string? Outcome,
    DateTimeOffset CreatedAt, DateTimeOffset? FinishedAt, int IncludedCount, int ExcludedCount);

public sealed record LibraryPublicationStatus(LibraryPublicationAttempt? LatestAttempt);
