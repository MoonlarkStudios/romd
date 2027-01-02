namespace Romd.Contracts.Management.Libraries;

public enum LibraryInputRole { Include, Require, Exclude }

public sealed record LibraryInput(string LibraryId, LibrarySourceMode Mode = LibrarySourceMode.Published,
    LibraryInputRole Role = LibraryInputRole.Include);

/// <summary>Observed flat bundle. The server rechecks this snapshot before preview and save.</summary>
public sealed record LibraryBundle(string Id, string Name, string Version, IReadOnlyList<string> CollectionIds,
    IReadOnlyList<string>? SkippedCollectionIds = null);

public sealed record LibraryConfiguration
{
    public IReadOnlyList<LibraryBundle> Bundles { get; init; } = [];
    public IReadOnlyList<string> SourceCollectionIds { get; init; } = [];
    public IReadOnlyList<string> RequiredCollectionIds { get; init; } = [];
    public IReadOnlyList<string> ExcludedCollectionIds { get; init; } = [];
    public IReadOnlyList<LibraryInput> LibraryInputs { get; init; } = [];
    public IReadOnlyList<LibraryAttachmentRequest>? Shelves { get; init; }
    public bool IncludeAllTitles { get; init; }
    public bool IncludeAllTrackedGames { get; init; }
    public bool IncludeMatchingGames { get; init; }
    public IReadOnlyList<string> MatchingSystemKeys { get; init; } = [];
    public IReadOnlyList<string> MatchingGenres { get; init; } = [];
    public string? SourceLibraryId { get; init; }
    public LibrarySourceMode SourceMode { get; init; } = LibrarySourceMode.Published;
    public bool InheritCollections { get; init; }
    public bool IncludeUntrackedTitles { get; init; }
    public LibraryTitleSelectionMode TitleSelectionMode { get; init; } = LibraryTitleSelectionMode.Rules;
    public IReadOnlyList<string> AllowedSystemKeys { get; init; } = [];
    public IReadOnlyList<string> ExcludedDatIds { get; init; } = [];
    public ContentRatingPolicy? ContentRatingPolicy { get; init; } = new();
    public IReadOnlyList<string> AllowedGenres { get; init; } = [];
    public UnknownMetadataPolicy UnknownGenrePolicy { get; init; } = UnknownMetadataPolicy.Allow;
    public IReadOnlyList<string> SelectedDiscSetIds { get; init; } = [];
    public bool ShowMissingGames { get; init; }
    public IReadOnlyList<string> IncludeTitleIds { get; init; } = [];
    public IReadOnlyList<string> ExcludeTitleIds { get; init; } = [];
}
