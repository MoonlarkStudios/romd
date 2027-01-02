using ErrorOr;
using Romd.Admin.Application.TrackedCollection;
using Romd.Application.Common.Validation;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Search;

/// <summary>Shared predicates for catalog pages, counts and exact selection captures.</summary>
public static class CatalogScopeParser
{
    public static ErrorOr<TitleSearchFilters> Parse(CatalogSelectionScope scope, int? systemId)
    {
        var errors = new List<Error>();
        void Reject(string field, string message) => errors.Add(FieldErrors.Validation("Catalog.InvalidQuery", message, field));

        if (scope.SystemKey is not null && systemId is null)
            Reject("systemKey", "Choose a known system.");
        if (scope.ArtworkStatus is not (null or "Poster" or "Backdrop" or "Logo" or "Hero" or "NeedsMatch"))
            Reject("artworkStatus", "Choose Poster, Backdrop, Logo, Hero, or NeedsMatch.");
        if (scope.EnrichmentStatus is not null && !EnrichmentFilterParser.IsLastAttemptStatus(scope.EnrichmentStatus))
            Reject("enrichmentStatus", "Choose a valid last-attempt status.");
        EnrichmentFlagFilter[]? flags = null;
        if (scope.Enrichment is { Length: > 0 } values)
        {
            var parsed = EnrichmentFilterParser.ParseFlags(values);
            if (parsed.IsError)
            {
                foreach (var error in parsed.Errors)
                    Reject("enrichment", error.Description);
            }
            else
                flags = parsed.Value;
        }
        if (scope.ReleaseReview is not (null or "all" or "missing" or "upgrades"))
            Reject("releaseReview", "Choose all, missing, or upgrades.");
        TrackedCollectionView? review = scope.ReleaseReview switch
        {
            "missing" => TrackedCollectionView.Missing,
            "upgrades" => TrackedCollectionView.Upgrades,
            _ => null
        };
        ReleaseCompletenessFilter? completeness = scope.ReleaseCompleteness switch
        {
            null or "all" => ReleaseCompletenessFilter.All,
            "complete" => ReleaseCompletenessFilter.Complete,
            "partial" => ReleaseCompletenessFilter.Partial,
            "none" => ReleaseCompletenessFilter.None,
            _ => null
        };
        if (completeness is null)
            Reject("releaseCompleteness", "Choose all, complete, partial, or none.");
        TrackedFilter? tracked = scope.Tracked switch
        {
            null or "all" => TrackedFilter.All,
            "tracked" => TrackedFilter.Tracked,
            "untracked" => TrackedFilter.Untracked,
            _ => null
        };
        if (tracked is null)
            Reject("tracked", "Choose all, tracked, or untracked.");
        if (errors.Count > 0)
            return errors;
        return SearchCursors.Normalize(new TitleSearchFilters(systemId, scope.Genre, completeness!.Value,
            scope.EnrichmentStatus, tracked!.Value, scope.ArtworkStatus, flags, review, scope.LocalFilesOnly));
    }
}
