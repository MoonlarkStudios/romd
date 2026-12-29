namespace Romd.Contracts.Management.Libraries;

public sealed record LibraryConfiguration
{
    public IReadOnlyList<string> SourceCollectionIds { get; init; } = [];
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
