namespace Romd.Contracts.Management.Libraries;

public enum LibraryPreviewStatsView { Draft, Live }

public enum LibraryPreviewView
{
    Live, Draft, Added, Removed, Selected, Playable, Incomplete, Untracked, Hidden, Uncovered, Overlap, HiddenOnShelf
}

/// <summary>Live counts are null before first publication. Live-only reads omit all draft counts.</summary>
public sealed record LibraryPreviewStats(
    string ObservationId, DateTimeOffset CheckedAt, DateTimeOffset? PublishedAt, int? LiveCount,
    LibraryDraftHealth? Draft, IReadOnlyList<LibraryPreviewCollection> Collections);

public sealed record LibraryDraftHealth(
    int SelectedCount, int VisibleCount, int PlayableCount, int IncompleteCount, int UntrackedCount,
    int HiddenCount, IReadOnlyList<LibraryEvaluationReason> HiddenReasons,
    int UncoveredCount, int OverlapCount, int AddedCount, int RemovedCount,
    int EmptyCollectionCount, int VisibleFeaturedCount, int NewlyVisibleCollectionCount, int EmptiedCollectionCount);

public sealed record LibraryPreviewCollection(
    string CollectionId, string Name, string? Description, string? CoverUrl, int SortOrder, bool IsFeatured,
    int TotalCount, int? LiveCount, int? DraftCount);
