using System.Text.Json.Serialization;

namespace Romd.Contracts.Management.Libraries;

/// <summary>Catalog predicates before paging. A capture always orders matches by title then identity.</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record CatalogSelectionScope(string? Query = null, string? SystemKey = null, string? Genre = null,
    string? ReleaseCompleteness = null, string? ReleaseReview = null, string? EnrichmentStatus = null,
    string[]? Enrichment = null, string? ArtworkStatus = null, string? Tracked = null, bool LocalFilesOnly = false);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record CaptureCatalogGamesRequest(CatalogSelectionScope Scope);

public sealed record CatalogGameCapture(int Count, string MatchKey, bool CanKeepUpdated, string? Reason);
