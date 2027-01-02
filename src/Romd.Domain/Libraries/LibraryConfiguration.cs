namespace Romd.Domain.Libraries;

public enum UnknownMetadataPolicy
{
    Allow = 0,
    Hide = 1,
    NeedsReview = 2
}

public enum LibrarySourceMode
{
    Published = 0,
    LiveRules = 1
}

public enum LibraryTitleSelectionMode
{
    Rules = 0,
    IncludeOnly = 1,
    Builder = 2
}

public enum LibraryInputRole { Include, Require, Exclude }

public sealed record LibraryInput(int LibraryId, LibrarySourceMode Mode, LibraryInputRole Role);

public sealed record LibraryBundleInput(int BundleId, string Name, Guid Revision, IReadOnlyList<int> CollectionIds)
{
    public IReadOnlyList<int> SkippedCollectionIds { get; init; } = [];
    public IEnumerable<int> ActiveCollections() => CollectionIds.Except(SkippedCollectionIds);
}

public enum LibraryConfigurationState
{
    Valid = 0,
    Invalid = 1,
    RequiresMigration = 2
}

/// <summary>
///     Immutable configuration for a Library, controlling scope, access filters, and overrides.
/// </summary>
public sealed record LibraryConfiguration
{
    private IReadOnlyList<int> _allowedPlatformIds = Array.Empty<int>();
    private IReadOnlyList<int> _excludedDatIds = Array.Empty<int>();
    private IReadOnlyList<string> _allowedGenres = Array.Empty<string>();
    private IReadOnlyList<int> _selectedDiscSetIds = Array.Empty<int>();
    private IReadOnlyList<int> _includeTitleIds = Array.Empty<int>();
    private IReadOnlyList<int> _excludeTitleIds = Array.Empty<int>();

    public static LibraryConfiguration AllOwnedTitles { get; } = new()
    {
        IncludeUntrackedTitles = true,
        ContentRatingPolicy = new ContentRatingPolicy
        {
            MaxMinimumAge = null,
            AllowRefusedClassification = true,
            UnknownRatingPolicy = UnknownMetadataPolicy.Allow
        }
    };

    public static LibraryConfiguration InvalidFailClosedSentinel { get; } = new()
    {
        TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly,
        AllowedPlatformIds = [-1],
        ContentRatingPolicy = new ContentRatingPolicy
        {
            MaxMinimumAge = 0,
            UnknownRatingPolicy = UnknownMetadataPolicy.Hide
        },
        UnknownGenrePolicy = UnknownMetadataPolicy.Hide,
        ShowMissingGames = false
    };

    // LibraryCollectionSources owns these links. They are independent of shelf placement.
    private IReadOnlyList<int> _sourceCollectionIds = Array.Empty<int>();
    [System.Text.Json.Serialization.JsonIgnore]
    public IReadOnlyList<int> SourceCollectionIds
    {
        get => _sourceCollectionIds;
        init => _sourceCollectionIds = value is null ? null! : Array.AsReadOnly(value.Order().ToArray());
    }

    private IReadOnlyList<int> _requiredCollections = [];
    private IReadOnlyList<int> _excludedCollections = [];
    private IReadOnlyList<LibraryInput> _inputs = [];
    private IReadOnlyList<int> _matchingPlatforms = [];
    private IReadOnlyList<string> _matchingGenres = [];

    [System.Text.Json.Serialization.JsonIgnore]
    public IReadOnlyList<int> RequiredCollectionIds
    {
        get => _requiredCollections;
        init => _requiredCollections = value is null ? null! : Array.AsReadOnly(value.Order().ToArray());
    }

    [System.Text.Json.Serialization.JsonIgnore]
    public IReadOnlyList<int> ExcludedCollectionIds
    {
        get => _excludedCollections;
        init => _excludedCollections = value is null ? null! : Array.AsReadOnly(value.Order().ToArray());
    }

    public IReadOnlyList<LibraryInput> LibraryInputs
    {
        get => _inputs;
        init => _inputs = value is null ? null! : Array.AsReadOnly(value.ToArray());
    }

    public CatalogRuleSet CatalogRules { get; init; } = CatalogRuleSet.Empty;
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    public bool IncludeAllTitles { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    public bool IncludeAllTrackedGames { get; init; }
    public bool IncludeMatchingGames { get; init; }
    public IReadOnlyList<int> MatchingPlatformIds
    {
        get => _matchingPlatforms;
        init => _matchingPlatforms = value is null ? null! : Array.AsReadOnly(value.ToArray());
    }
    public IReadOnlyList<string> MatchingGenres
    {
        get => _matchingGenres;
        init => _matchingGenres = value is null ? null! : Array.AsReadOnly(value.ToArray());
    }

    private IReadOnlyList<LibraryBundleInput> _bundles = [];

    [System.Text.Json.Serialization.JsonIgnore]
    public IReadOnlyList<LibraryBundleInput> Bundles
    {
        get => _bundles;
        init => _bundles = Array.AsReadOnly(value.OrderBy(b => b.BundleId)
            .Select(b => b with
            {
                // Bundle members follow the picker order for shelf insertion.
                CollectionIds = Array.AsReadOnly(b.CollectionIds.ToArray()),
                SkippedCollectionIds = Array.AsReadOnly(b.SkippedCollectionIds.Order().ToArray())
            }).ToArray());
    }

    public bool IncludesCollection(int id) => SourceCollectionIds.Contains(id) || Bundles.Any(b => b.ActiveCollections().Contains(id));

    public int[] DirectCollections() => [.. SourceCollectionIds, .. RequiredCollectionIds, .. ExcludedCollectionIds];

    public int[] IncludedCollections() => SourceCollectionIds.Union(Bundles.SelectMany(b => b.ActiveCollections())).Order().ToArray();

    public int[] CollectionInputs() => [.. IncludedCollections(), .. RequiredCollectionIds, .. ExcludedCollectionIds];

    public IEnumerable<LibraryInput> Inputs()
    {
        if (SourceLibraryId is int id)
            yield return new(id, SourceMode, LibraryInputRole.Require);
        foreach (var input in LibraryInputs)
            yield return input;
    }

    public bool RequiresPublicationReview() => TitleSelectionMode == LibraryTitleSelectionMode.Builder ||
        CatalogRules.Filters.Count > 0;

    public bool CanBoundSelection() => TitleSelectionMode == LibraryTitleSelectionMode.Builder &&
        CatalogRules.Filters.Count == 0 && !IncludeAllTitles && !IncludeAllTrackedGames && !IncludeMatchingGames && !LibraryInputs.Any(i => i.Role == LibraryInputRole.Include && i.Mode == LibrarySourceMode.LiveRules);

    public bool HasOpenSelection() => TitleSelectionMode == LibraryTitleSelectionMode.Rules ||
        CatalogRules.Filters.Count > 0 || IncludeAllTitles || IncludeAllTrackedGames || IncludeMatchingGames || LibraryInputs.Any(input => input.Role == LibraryInputRole.Include);

    // Scope
    public int? SourceLibraryId { get; init; }
    public LibrarySourceMode SourceMode { get; init; } = LibrarySourceMode.Published;
    public bool InheritCollections { get; init; }
    public bool IncludeUntrackedTitles { get; init; } = false;
    public LibraryTitleSelectionMode TitleSelectionMode { get; init; } = LibraryTitleSelectionMode.Rules;
    public IReadOnlyList<int> AllowedPlatformIds
    {
        get => _allowedPlatformIds;
        init => _allowedPlatformIds = value is null ? null! : Array.AsReadOnly(value.ToArray());
    }

    public IReadOnlyList<int> ExcludedDatIds
    {
        get => _excludedDatIds;
        init => _excludedDatIds = value is null ? null! : Array.AsReadOnly(value.ToArray());
    }

    // Filters
    public ContentRatingPolicy ContentRatingPolicy { get; init; } = new();
    public IReadOnlyList<string> AllowedGenres
    {
        get => _allowedGenres;
        init => _allowedGenres = value is null ? null! : Array.AsReadOnly(value.ToArray());
    }

    public UnknownMetadataPolicy UnknownGenrePolicy { get; init; } = UnknownMetadataPolicy.Allow;

    // Display
    public bool ShowMissingGames { get; init; } = false;

    // Explicit group presentation selection, published only with materialized release policy.
    public IReadOnlyList<int> SelectedDiscSetIds
    {
        get => _selectedDiscSetIds;
        init => _selectedDiscSetIds = value is null ? null! : Array.AsReadOnly(value.ToArray());
    }

    // Overrides
    public IReadOnlyList<int> IncludeTitleIds
    {
        get => _includeTitleIds;
        init => _includeTitleIds = value is null ? null! : Array.AsReadOnly(value.ToArray());
    }

    public IReadOnlyList<int> ExcludeTitleIds
    {
        get => _excludeTitleIds;
        init => _excludeTitleIds = value is null ? null! : Array.AsReadOnly(value.ToArray());
    }
}

public static class LibraryConfigurationValidator
{
    public static string? Validate(LibraryConfiguration config)
    {
        ArgumentNullException.ThrowIfNull(config);

        if (config.ContentRatingPolicy is null)
            return "Content rating policy is required.";

        var ratingPolicy = config.ContentRatingPolicy;
        if (ratingPolicy.BoardPreference is null)
            return "Rating board preference is required.";

        if (!Enum.IsDefined(ratingPolicy.BasisSelection))
            return "Rating basis selection is invalid.";

        if (!Enum.IsDefined(ratingPolicy.UnknownRatingPolicy))
            return "Unknown rating policy is invalid.";

        if (ratingPolicy.MaxMinimumAge is < 0)
            return "Maximum minimum age must be zero or greater.";

        if (ratingPolicy.BoardPreference.Count == 0)
            return "Rating board preference must not be empty.";

        if (ratingPolicy.BoardPreference.Any(board => !Enum.IsDefined(board)))
            return "Rating board preference contains an invalid board.";

        if (ratingPolicy.BoardPreference.Distinct().Count() != ratingPolicy.BoardPreference.Count)
            return "Rating board preference must not contain duplicates.";

        if (!Enum.IsDefined(config.UnknownGenrePolicy))
            return "Unknown genre policy is invalid.";

        if (!Enum.IsDefined(config.SourceMode) || (config.SourceMode == LibrarySourceMode.LiveRules && config.SourceLibraryId is null))
            return "Live rules require a source library.";

        if (config.SourceLibraryId is <= 0 || (config.InheritCollections && config.SourceLibraryId is null))
            return "Choose a valid source library before inheriting collections.";

        if (!Enum.IsDefined(config.TitleSelectionMode))
            return "Title selection mode is invalid.";

        if (config.AllowedPlatformIds is null)
            return "Allowed platform IDs are required.";

        if (config.ExcludedDatIds is null)
            return "Excluded DAT IDs are required.";

        if (config.AllowedGenres is null)
            return "Allowed genres are required.";

        if (config.IncludeTitleIds is null)
            return "Included title IDs are required.";

        if (config.ExcludeTitleIds is null)
            return "Excluded title IDs are required.";

        if (config.SourceCollectionIds is null || config.RequiredCollectionIds is null ||
            config.ExcludedCollectionIds is null || config.LibraryInputs is null ||
            config.MatchingPlatformIds is null || config.MatchingGenres is null)
            return "Selection inputs are required.";

        if (config.SourceCollectionIds.Distinct().Count() != config.SourceCollectionIds.Count ||
            config.Bundles.Count > 100 || config.Bundles.Select(b => b.BundleId).Distinct().Count() != config.Bundles.Count ||
            config.Bundles.Count > 0 && config.TitleSelectionMode != LibraryTitleSelectionMode.Builder ||
            config.Bundles.Any(b => b.BundleId <= 0 || b.Revision == Guid.Empty || string.IsNullOrWhiteSpace(b.Name) ||
                b.SkippedCollectionIds.Intersect(b.CollectionIds).Count() != b.SkippedCollectionIds.Count ||
                b.CollectionIds.Count is 0 or > 500 || b.CollectionIds.Distinct().Count() != b.CollectionIds.Count))
            return "Choose distinct collections and up to 100 current bundles in the library builder.";

        var collections = config.CollectionInputs();
        if (collections.Length > 500 || collections.Any(id => id <= 0) ||
            collections.Distinct().Count() != collections.Length)
            return "Choose up to 500 distinct collections.";

        if (config.LibraryInputs.Count > 100 || config.LibraryInputs.Any(i => i is null || i.LibraryId <= 0 ||
                !Enum.IsDefined(i.Mode) || !Enum.IsDefined(i.Role)) ||
            config.Inputs().GroupBy(i => (i.LibraryId, i.Mode)).Any(group => group.Count() > 1))
            return "Choose distinct library inputs with valid modes and roles.";

        if (config.CatalogRules is null || !config.CatalogRules.IsValid())
            return "Choose valid catalog rules.";

        if (config.TitleSelectionMode == LibraryTitleSelectionMode.Rules && config.CatalogRules.Filters.Count > 0)
            return "Use the library builder to combine ongoing filters with other rules.";

        if (!config.IncludeMatchingGames && (config.MatchingPlatformIds.Count > 0 || config.MatchingGenres.Count > 0) ||
            config.MatchingPlatformIds.Any(id => id <= 0) || config.MatchingGenres.Any(string.IsNullOrWhiteSpace))
            return "Choose valid matching rules.";

        if (config.TitleSelectionMode != LibraryTitleSelectionMode.Builder &&
            (collections.Length > 0 || config.LibraryInputs.Count > 0 || config.IncludeAllTitles || config.IncludeAllTrackedGames || config.IncludeMatchingGames))
            return "Choose the builder to combine game sources.";

        if (config.TitleSelectionMode == LibraryTitleSelectionMode.Builder &&
            config.IncludeTitleIds.Intersect(config.ExcludeTitleIds).Any())
            return "A game cannot be both individually added and excluded.";

        if (config.AllowedPlatformIds.Any(id => id <= 0))
            return "Allowed platform IDs must be valid positive identifiers.";

        if (config.ExcludedDatIds.Any(id => id <= 0))
            return "Excluded DAT IDs must be valid positive identifiers.";

        if (config.IncludeTitleIds.Any(id => id <= 0))
            return "Included title IDs must be valid positive identifiers.";

        if (config.ExcludeTitleIds.Any(id => id <= 0))
            return "Excluded title IDs must be valid positive identifiers.";

        if (config.SelectedDiscSetIds is null || config.SelectedDiscSetIds.Any(id => id <= 0)
            || config.SelectedDiscSetIds.Distinct().Count() != config.SelectedDiscSetIds.Count)
            return "Selected disc set IDs must be unique positive identifiers.";

        return null;
    }
}
