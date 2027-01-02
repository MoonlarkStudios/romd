using Romd.Contracts.Common.Models;

namespace Romd.Contracts.Management.Libraries;

public enum LibraryBrowseOrder { Name, System, Shelf }
public enum LibraryCoverage { All, Uncovered, Multiple }
public enum LibraryCompleteness { All, Playable, Incomplete }

/// <summary>Lightweight published workspace. Never carries editable rules or handpick arrays.</summary>
public sealed record LibraryBrowsePage(
    string Name, DateTimeOffset? PublishedAt, bool HasPendingChanges, string ObservationId,
    Page<LibraryPreviewTitle> Titles, IReadOnlyDictionary<string, string[]> ShelvesByTitle);

public sealed record LibraryBrowseCount(string ObservationId, int Count);
