using Romd.Admin.Application.Export;
using Romd.Application.Common.Content;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Systems;
using Romd.Contracts.Management.Libraries;
using Romd.Contracts.Management.Realtime;
using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Libraries;

using ContractContentRatingPolicy = Romd.Contracts.Management.Libraries.ContentRatingPolicy;
using ContractLibrary = Romd.Contracts.Management.Libraries.Library;
using ContractLibraryConfiguration = Romd.Contracts.Management.Libraries.LibraryConfiguration;
using ContractLibraryTitleReleaseDiagnostics = Romd.Contracts.Management.Libraries.LibraryTitleReleaseDiagnostics;

using ContentRatingPolicy = Romd.Domain.Libraries.ContentRatingPolicy;
using Library = Romd.Domain.Libraries.Library;
using LibraryConfiguration = Romd.Domain.Libraries.LibraryConfiguration;

namespace Romd.Admin.Application.Libraries;

public static class LibraryMapping
{
    public static ContractLibrary WithShelves(this ContractLibrary library, IReadOnlyList<LibraryShelf> shelves) =>
        library with
        {
            Configuration = library.Configuration! with
            {
                Shelves = shelves.Select(s => new LibraryAttachmentRequest(IdCoder.Encode(s.CollectionId), s.IsFeatured)).ToArray()
            }
        };

    public static ContractLibrary ToContract(this Library library, SystemKeys systemKeys, RomDeliveryPolicy deliveryPolicy,
        int? publishedGameCount = null, bool setupOnly = false) =>
        new()
        {
            Id = IdCoder.Encode(library.Id),
            Name = library.Name,
            CatalogRuleCount = library.HasValidConfiguration ? library.Configuration.CatalogRules.Filters.Count : 0,
            Configuration = library.HasValidConfiguration ? ToContract(library.Configuration, systemKeys, setupOnly) : null,
            Revision = setupOnly && library.HasValidConfiguration ? library.MaterializationRevision.ToString() : null,
            HandpickedCount = library.HasValidConfiguration ? library.Configuration.IncludeTitleIds.Count : 0,
            ExcludedCount = library.HasValidConfiguration ? library.Configuration.ExcludeTitleIds.Count : 0,
            ConfigurationState = library.ConfigurationState.ToString(),
            ConfigurationError = library.ConfigurationError,
            StarterSetupComplete = library.IsStarter ? library.MaterializationGeneration > 0 : null,
            IsDefault = library.IsDefault,
            NeedsMaterialization = library.NeedsMaterialization,
            LastMaterializedAt = library.LastMaterializedAt,
            ItemCount = library.ItemCount,
            PublishedGameCount = publishedGameCount,
            ExportFormats = ArchiveFormatMapping.ToContract(
                ExportArchivePlanner.StoredFormats(ExportSystems(library, systemKeys, deliveryPolicy), deliveryPolicy),
                deliveryPolicy.Formats),
            CreatedAt = library.CreatedAt,
            UpdatedAt = library.UpdatedAt
        };

    /// <summary>
    ///     The systems a library export may hold: its allowed systems, or every system the delivery policy covers when it
    ///     allows all. An invalid configuration exports nothing.
    /// </summary>
    private static IEnumerable<string> ExportSystems(Library library, SystemKeys systemKeys, RomDeliveryPolicy deliveryPolicy) =>
        !library.HasValidConfiguration ? []
        : library.Configuration.AllowedPlatformIds.Count == 0 ? deliveryPolicy.PlatformKeys
        : library.Configuration.AllowedPlatformIds.Select(systemKeys.Required);

    public static LibraryFacet ToContract(this PlatformFacet facet, SystemKeys systemKeys) =>
        new(systemKeys.Required(facet.PlatformId), facet.PlatformName, facet.Count);

    public static LibraryFacet ToContract(this GenreFacet facet) =>
        new(facet.Genre, facet.Genre, facet.Count);

    public static LibraryCollection ToContract(this CollectionFacet facet) =>
        new(
            IdCoder.Encode(facet.CollectionId),
            facet.CollectionName,
            facet.MatchingCount,
            facet.TotalCount);

    public static ContractLibraryTitleReleaseDiagnostics ToContract(
        this LibraryTitleReleaseDiagnostics release) =>
        new()
        {
            Id = IdCoder.Encode(release.ReleaseId),
            DatId = IdCoder.Encode(release.DatFileId),
            Name = release.Name,
            IsEligible = release.IsEligible,
            IsBlocked = release.IsBlocked,
            BlockReason = release.BlockReason,
            IsExposed = release.IsExposed,
            ExposureReason = release.ExposureReason,
            VfsPathError = release.VfsPathError
        };

    public static AdminRealtimeLibraryUpdatedPayload ToUpdatedPayload(this Library library) =>
        new(
            IdCoder.Encode(library.Id),
            library.Name,
            library.NeedsMaterialization,
            library.ItemCount,
            library.ConfigurationState.ToString());

    private static ContractLibraryConfiguration ToContract(LibraryConfiguration config, SystemKeys systemKeys, bool setupOnly) =>
        new()
        {
            SourceLibraryId = config.SourceLibraryId is int sourceId ? IdCoder.Encode(sourceId) : null,
            SourceMode = config.SourceMode.ToContract(),
            InheritCollections = config.InheritCollections,
            TitleSelectionMode = config.TitleSelectionMode.ToContract(),
            AllowedSystemKeys = config.AllowedPlatformIds.Select(systemKeys.Required).ToList(),
            ExcludedDatIds = config.ExcludedDatIds.Select(IdCoder.Encode).ToList(),
            ContentRatingPolicy = ToContract(config.ContentRatingPolicy),
            AllowedGenres = config.AllowedGenres.ToList(),
            UnknownGenrePolicy = config.UnknownGenrePolicy.ToContract(),
            IncludeUntrackedTitles = config.IncludeUntrackedTitles,
            ShowMissingGames = config.ShowMissingGames,
            SelectedDiscSetIds = config.SelectedDiscSetIds.Select(IdCoder.Encode).ToList(),
            RequiredCollectionIds = config.RequiredCollectionIds.Select(IdCoder.Encode).ToArray(),
            ExcludedCollectionIds = config.ExcludedCollectionIds.Select(IdCoder.Encode).ToArray(),
            LibraryInputs = config.LibraryInputs.Select(i => new Romd.Contracts.Management.Libraries.LibraryInput(
                IdCoder.Encode(i.LibraryId), i.Mode.ToContract(), i.Role.ToContract())).ToArray(),
            IncludeAllTitles = config.IncludeAllTitles,
            IncludeAllTrackedGames = config.IncludeAllTrackedGames,
            IncludeMatchingGames = config.IncludeMatchingGames,
            MatchingSystemKeys = config.MatchingPlatformIds.Select(systemKeys.Required).ToArray(),
            MatchingGenres = config.MatchingGenres,
            Bundles = config.Bundles.Select(b => new LibraryBundle(IdCoder.Encode(b.BundleId), b.Name,
                b.Revision.ToString(), b.CollectionIds.Select(IdCoder.Encode).ToArray(),
                b.SkippedCollectionIds.Select(IdCoder.Encode).ToArray())).ToArray(),
            SourceCollectionIds = config.SourceCollectionIds.Select(IdCoder.Encode).ToArray(),
            IncludeTitleIds = setupOnly ? [] : config.IncludeTitleIds.Select(IdCoder.Encode).ToList(),
            ExcludeTitleIds = setupOnly ? [] : config.ExcludeTitleIds.Select(IdCoder.Encode).ToList()
        };

    public static ContractContentRatingPolicy ToContract(this ContentRatingPolicy policy) =>
        new()
        {
            BasisSelection = policy.BasisSelection.ToContract(),
            BoardPreference = policy.BoardPreference.Select(board => board.ToContract()).ToList(),
            MaxMinimumAge = policy.MaxMinimumAge,
            AllowRefusedClassification = policy.AllowRefusedClassification,
            UnknownRatingPolicy = policy.UnknownRatingPolicy.ToContract()
        };
}
