using Romd.Contracts.Common.Models;
namespace Romd.Contracts.Management.Libraries;

public sealed record LibraryCollectionChange(string CollectionId, IReadOnlyList<string> TitleIds, bool Adding);

public sealed record LibraryEvaluationRequest(
    LibraryConfiguration Configuration,
    string View = "matching",
    string? Query = null,
    string? Cursor = null, int Limit = 48, LibraryCollectionChange? CollectionChange = null, string? ResumeAfterTitleId = null, bool UseSavedChoices = false);

public sealed record LibraryEvaluationTitle(
    string Id, string Name, string PlatformName, string? CoverUrl,
    bool WasEligible, bool IsEligible, bool IsOwned, bool IsPlayable,
    string? Reason, string? RatingBoard, string? RatingCategory, int? RatingAge,
    int AttachedCollectionCount)
{
    public IReadOnlyList<LibraryInput> MatchedInputs { get; init; } = [];
    public bool FromAllTrackedGames { get; init; }
    public bool RuleMatched { get; init; }
    public IReadOnlyList<string> AudienceBlocks { get; init; } = [];
    public IReadOnlyList<string> SourceCollectionIds { get; init; } = [];
}

public sealed record LibraryEvaluationReason(string Reason, int Count);

public sealed record LibraryEvaluation(
    DateTimeOffset EvaluatedAt,
    int SavedCount, int MatchingCount, int AddedCount, int RemovedCount,
    IReadOnlyList<LibraryEvaluationReason> RemovalReasons,
    Page<LibraryEvaluationTitle> Page, int? VisibleOwnedCount = null, int? PlayableCount = null, string? SetupRevision = null,
    IReadOnlyDictionary<string, int>? EligibleByCollection = null);
