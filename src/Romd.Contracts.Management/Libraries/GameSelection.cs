using Romd.Contracts.Common.Models;
using Romd.Contracts.Common.ReferenceCatalog;

namespace Romd.Contracts.Management.Libraries;

public enum GameSelectionTarget { Library, Collection }

/// <summary>One-time capture of the addable games in a filtered catalog, independent of the displayed page.</summary>
public sealed record GameSelectionFilter(string MatchKey, string? Query, string? SystemKey, string? Genre, bool LocalFilesOnly);

public sealed record GameSelection(GameSelectionTarget Target, string TargetId, string Revision,
    IReadOnlyList<GameSelectionFilter> Filters, IReadOnlyList<string> Add, IReadOnlyList<string> Remove,
    IReadOnlyList<string> Except);

public sealed record PreviewGameSelectionRequest(GameSelection Selection, bool Review,
    IReadOnlyList<string>? VisibleIds = null, string? AudienceId = null, string? Outcome = null, string? Cursor = null);

public sealed record ApplyGameSelectionRequest(GameSelection Selection, string ReviewKey);

public sealed record GameSelectionOutcome(string Reason, int Count);

public sealed record GameSelectionAudience(string Id, string Name, bool IsShelf, int ShelfAdditions, bool IsSource,
    int DraftGains, int DraftLosses, int GainsVsLive, int LossesVsLive, IReadOnlyList<GameSelectionOutcome> Outcomes,
    ContentRatingPolicy? Ratings);

public sealed record GameSelectionItem(string Id, string Name, SystemSummary System, string? CoverUrl,
    bool Removing, bool Matched, string? Reason);

public sealed record GameSelectionPreview(int AddCount, int RemoveCount, int ExceptionCount,
    IReadOnlyList<string> VisibleMatches, IReadOnlyList<GameSelectionAudience> Audiences,
    Page<GameSelectionItem> Items, string? ReviewKey);
