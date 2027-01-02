using Romd.Contracts.Common.Models;
using Romd.Contracts.Common.ReferenceCatalog;

namespace Romd.Contracts.Management.Libraries;

public enum LibraryPickScope
{
    Available, Picked, All, Automatic, Skipped,
    Selected, Handpicked, Exceptions, Excluded, Rule, Source, Updates, Inspect
}

public sealed record SelectionSource(string Id, string Name, string Role, int Count, bool IsSystem,
    bool Direct = true, IReadOnlyList<string>? BundleNames = null);
public sealed record SelectionSummary(int SelectedCount, int HandpickedCount, int ExcludedCount,
    IReadOnlyList<SelectionSource> Collections, ContentRatingPolicy? Ratings);
public sealed record SelectionOrigin(string CollectionId, bool Handpicked, IReadOnlyList<string> Rules);
public sealed record GameProvenance(bool Selected, IReadOnlyList<string> RuleKeys, bool HasNote,
    IReadOnlyList<SelectionOrigin> Collections, IReadOnlyList<string> LibraryInputs, bool MatchesBuilder,
    string? DraftReason, IReadOnlyList<string> Limits, bool FromAllTrackedGames = false,
    int? MinimumAge = null, bool FromAllTitles = false);

/// <summary>Catalog facts and explicit picks, independent of draft eligibility or shelf placement.</summary>
public sealed record LibraryPickGame(string Id, string Name, SystemSummary System, DateOnly? ReleaseDate,
    string? CoverUrl, bool HasLocalFiles, bool IsTracked, bool IsLive, bool IsPicked, bool IsExcluded,
    bool IsAutomatic = false, bool IsSkipped = false, GameProvenance? Selection = null);

public sealed record SavedGameRule(string Key, SystemSummary? System, string? Genre, bool LocalFilesOnly, int MatchCount);

public sealed record LibraryPickPage(string Name, string Revision, LibraryTitleSelectionMode SelectionMode,
    bool IncludeUntrackedTitles, bool ShowMissingGames, int PickedCount, Page<LibraryPickGame> Titles,
    int MatchCount, int AvailableCount, string MatchKey, IReadOnlyList<SavedGameRule> Rules, int AutomaticCount,
    int SkippedCount, int PendingAddCount, int PendingRemoveCount, SelectionSummary? Summary = null, string? CollectionBehavior = null,
    string? RefreshState = null, DateTimeOffset? LastRefreshedAt = null);

public sealed record UpdateLibraryPicksRequest(IReadOnlyList<string> Add, IReadOnlyList<string> Remove);

public sealed record LibraryPickSummary(string Revision, int PickedCount, string? SourceCollectionId = null);
