using Romd.Contracts.Common.Models;
using Romd.Contracts.Common.ReferenceCatalog;

namespace Romd.Contracts.Management.Libraries;

public enum LibraryPickScope { Available, Picked, All, Automatic, Skipped }

/// <summary>Catalog facts and explicit picks, independent of draft eligibility or shelf placement.</summary>
public sealed record LibraryPickGame(string Id, string Name, SystemSummary System, DateOnly? ReleaseDate,
    string? CoverUrl, bool HasLocalFiles, bool IsTracked, bool IsLive, bool IsPicked, bool IsExcluded,
    bool IsAutomatic = false, bool IsSkipped = false);

public sealed record SavedGameRule(string Key, SystemSummary? System, string? Genre, bool LocalFilesOnly, int MatchCount);

public sealed record LibraryPickPage(string Name, string Revision, LibraryTitleSelectionMode SelectionMode,
    bool IncludeUntrackedTitles, bool ShowMissingGames, int PickedCount, Page<LibraryPickGame> Titles,
    int MatchCount, int AvailableCount, string MatchKey, IReadOnlyList<SavedGameRule> Rules, int AutomaticCount,
    int SkippedCount, int PendingAddCount, int PendingRemoveCount);

public sealed record UpdateLibraryPicksRequest(IReadOnlyList<string> Add, IReadOnlyList<string> Remove);

public sealed record LibraryPickSummary(string Revision, int PickedCount);
