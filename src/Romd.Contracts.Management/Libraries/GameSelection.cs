using Romd.Contracts.Common.Models;
using Romd.Contracts.Common.ReferenceCatalog;

namespace Romd.Contracts.Management.Libraries;

public enum GameSelectionTarget { Library, Collection }

/// <summary>Reviewed capture of the addable games in a filtered catalog, independent of the displayed page.</summary>
public sealed record GameSelectionFilter(string MatchKey, string? Query, string? SystemKey, string? Genre, bool LocalFilesOnly,
    bool KeepUpdated = false);

/// <summary>Each group matches all of its conditions. An absent key creates a new group.</summary>
public sealed record CollectionRuleGroup(string? Key, string? SystemKey, string? Genre, bool LocalFilesOnly);

public sealed record GameRuleEdit(IReadOnlyList<string> Skip, IReadOnlyList<string> Restore,
    IReadOnlyList<string> Pin, bool Sync = false, string? StopKey = null,
    IReadOnlyList<string>? Release = null, IReadOnlyList<string>? Exclude = null, IReadOnlyList<string>? ClearExclusion = null,
    IReadOnlyList<CollectionRuleGroup>? ReplaceGroups = null, string? Behavior = null);

/// <summary>Choose one new collection name or compare an existing collection with the followed filters.</summary>
public sealed record LibrarySelectionSource(string Behavior, string? Name = null, string? CollectionId = null);

public sealed record LibrarySourcePreview(string Name, string Behavior, string? CollectionId, int MemberCount,
    int SkipCount, int PinCount, int LocalAddCount, int AdditionalCount, int MissingCount,
    int DifferentSkips, bool SameFilters, bool SameBehavior);

public sealed record GameSelection(GameSelectionTarget Target, string TargetId, string Revision,
    IReadOnlyList<GameSelectionFilter> Filters, IReadOnlyList<string> Add, IReadOnlyList<string> Remove,
    IReadOnlyList<string> Except, GameRuleEdit? Rules = null, LibrarySelectionSource? Source = null);

/// <summary>Supply explicit title IDs, a scoped capture or a private Live selection. Only a new collection can keep a filter.</summary>
public sealed record CatalogSelection(GameSelectionTarget Target, IReadOnlyList<string> Titles, IReadOnlyList<string> Except,
    string? TargetId = null, CatalogSelectionScope? Scope = null, string? MatchKey = null, NewCatalogCollection? Create = null,
    LibraryHandpicks? Handpicks = null, LiveSelectionSource? Live = null);

[System.Text.Json.Serialization.JsonUnmappedMemberHandling(System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow)]
public sealed record LiveSelectionSource(string LibraryId, string Version);

public sealed record LibraryHandpicks(string LibraryId, string Version, bool Replace);

public sealed record NewCatalogCollection(Guid RequestId, string Name, string Behavior, bool KeepUpdated);

public sealed record CatalogSelectionSummary(string Destination, int AlreadyPicked, int Automatic, int Blocked, int CatalogOnly = 0);

public sealed record PreviewGameSelectionRequest(GameSelection? Selection, bool Review,
    IReadOnlyList<string>? VisibleIds = null, string? AudienceId = null, string? Outcome = null, string? Cursor = null, string? Direction = null,
    CatalogSelection? Catalog = null);

public sealed record ApplyGameSelectionRequest(GameSelection? Selection, string ReviewKey, CatalogSelection? Catalog = null);

public sealed record GameSelectionOutcome(string Reason, int Count);

public sealed record GameSelectionAudience(string Id, string Name, bool IsShelf, int ShelfAdditions, bool IsSource,
    int DraftGains, int DraftLosses, int GainsVsLive, int LossesVsLive, IReadOnlyList<GameSelectionOutcome> Outcomes,
    ContentRatingPolicy? Ratings, int ShelfRemovals = 0)
{
    public IReadOnlyList<LibraryExceptionReview> Exceptions { get; init; } = [];
}

public sealed record GameSelectionItem(string Id, string Name, SystemSummary System, string? CoverUrl,
    bool Removing, bool Matched, string? Reason, string? RuleAction = null);

public sealed record CollectionRulePreview(int Selected, int UniqueMatches, int Overlap, int Skipped,
    IReadOnlyList<int> GroupCounts, int Arriving, int Leaving, string? Behavior = null, int KeptAsHandpicks = 0);

public sealed record GameSelectionPreview(int AddCount, int RemoveCount, int ExceptionCount,
    IReadOnlyList<string> VisibleMatches, IReadOnlyList<GameSelectionAudience> Audiences,
    Page<GameSelectionItem> Items, string? ReviewKey, int SavedSkips = 0, int PinCount = 0, int RestoreCount = 0,
    CollectionRulePreview? RulePreview = null, LibrarySourcePreview? Source = null, CatalogSelectionSummary? Catalog = null);
