using System.Text.Json.Serialization;
using Romd.Contracts.Common.Models;

namespace Romd.Contracts.Management.Libraries;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record LiveSelectionDefinition(int Version, LibraryBrowseOrder Order, string? CollectionId = null,
    string? Query = null, string? SystemKey = null, string? Genre = null,
    LibraryCoverage Coverage = LibraryCoverage.All, LibraryCompleteness Completeness = LibraryCompleteness.All);

public enum LiveSelectionAction { Include, Exclude, Range, All, KeepMatching, Restore, Clear }
public enum LiveSelectionSection { Selected, Outside, Excluded }

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record EditLiveSelectionRequest(string LibraryId, LiveSelectionAction Action, LiveSelectionDefinition Definition,
    string ObservationId, string[]? TitleIds = null, bool Replace = false);

public sealed record LiveSelectionReceipt(string Revision);
public sealed record LiveSelectionGame(int Position, LibraryPreviewTitle Title, bool Outside);
public sealed record LiveSelectionPage(string Revision, string? LibraryId, string? LibraryName, DateTimeOffset? ExpiresAt,
    int Selected, int Excluded, int Outside, int Unavailable, bool Stale, string? ObservationId,
    string[] CheckedIds, Page<LiveSelectionGame> Games, CatalogSelectionScope? DynamicScope = null,
    string? DynamicUnavailableReason = null);
