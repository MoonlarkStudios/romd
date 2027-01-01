using System.Text.Json.Serialization;
using Romd.Contracts.Common.Models;

namespace Romd.Contracts.Management.Libraries;

// A saved view is a versioned Live question. No cursor, layout or game IDs are persisted here.
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record LibraryViewDefinition(int Version, LibraryBrowseOrder Order, string? CollectionId = null,
    string? Query = null, string? SystemKey = null, string? Genre = null,
    LibraryCoverage Coverage = LibraryCoverage.All, LibraryCompleteness Completeness = LibraryCompleteness.All);

public sealed record SaveLibraryViewRequest(string LibraryId, string Name, LibraryViewDefinition Definition);
public sealed record EditLibraryViewRequest(string Name, LibraryViewDefinition? Definition = null);
public sealed record SavedLibraryView(string Id, string LibraryId, string Name, LibraryViewDefinition? Definition,
    string? RepairReason, string Revision);

public enum LiveSelectionAction { Include, Exclude, Range, All, KeepMatching, Restore, Clear }
public enum LiveSelectionSection { Selected, Outside, Excluded }

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record EditLiveSelectionRequest(string LibraryId, LiveSelectionAction Action, LibraryViewDefinition Definition,
    string ObservationId, string[]? TitleIds = null, bool Replace = false);

public sealed record LiveSelectionReceipt(string Revision);
public sealed record LiveSelectionGame(int Position, LibraryPreviewTitle Title, bool Outside);
public sealed record LiveSelectionPage(string Revision, string? LibraryId, string? LibraryName, DateTimeOffset? ExpiresAt,
    int Selected, int Excluded, int Outside, int Unavailable, bool Stale, string? ObservationId,
    string[] CheckedIds, Page<LiveSelectionGame> Games);
