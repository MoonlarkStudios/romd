using ErrorOr;
using Romd.Application.Common.Pagination;
using Romd.Domain.Libraries;

namespace Romd.Admin.Application.Libraries;

public interface ILibraryRepository
{
    Task<ErrorOr<PagedList<Library>>> GetPageAsync(string? query, string? cursor, int limit, CancellationToken ct);
    Task<ErrorOr<PagedList<GenreFacet>>> GetGenrePageAsync(int libraryId, int minimumItems, string? cursor, int limit, CancellationToken ct);
    Task<ErrorOr<PagedList<CollectionFacet>>> GetCollectionPageAsync(int libraryId, int minimumItems, string? cursor, int limit, CancellationToken ct);
    Task<ErrorOr<PagedList<LibraryTitleReleaseDiagnostics>>> GetReleaseDiagnosticsPageAsync(int libraryId, int titleId, string? cursor, int limit, CancellationToken ct);

    Task<Library?> GetByIdAsync(int id, CancellationToken ct = default);
    Task<Library?> GetByNameAsync(string name, CancellationToken ct = default);
    Task<Library?> GetDefaultAsync(CancellationToken ct = default);
    Task<IReadOnlyList<Library>> GetAllAsync(CancellationToken ct = default);

    /// <summary>
    ///     Stages a library row without saving. The caller owns the flush and commit.
    /// </summary>
    Task AddStagedAsync(Library library, CancellationToken ct = default);

    /// <summary>
    ///     Stages a library update without saving. The caller owns the flush and commit.
    /// </summary>
    Task UpdateStagedAsync(Library library, CancellationToken ct = default);

    Task LockSelectionAudiencesAsync(int targetId, bool collection, CancellationToken ct);

    Task LockBundlesAsync(IReadOnlyList<int> bundleIds, CancellationToken ct);

    Task LockSelectionSourcesAsync(IReadOnlyList<int> collectionIds, CancellationToken ct);
    Task LockLibraryGraphAsync(int? proposedSourceId, CancellationToken ct, int[]? otherSources = null);
    Task<bool> PreservesHandpicksAsync(LibraryConfiguration previous, LibraryConfiguration proposed, CancellationToken ct);
    Task<bool> CanUseInputsAsync(int? libraryId, LibraryConfiguration config, CancellationToken ct);
    Task<bool> CanUseSourceAsync(int? libraryId, int sourceId, LibrarySourceMode mode, CancellationToken ct);
    Task InvalidateLiveDependentsAsync(int libraryId, LibraryConfiguration previous, LibraryConfiguration current, CancellationToken ct);
    Task<bool> HasMultipleLibraryMemberAsync(int libraryId, CancellationToken ct);
    Task<bool> HasDerivedLibrariesAsync(int libraryId, CancellationToken ct);
    Task<IReadOnlyList<LibraryShelf>?> GetSetupShelvesAsync(int libraryId, Guid revision, CancellationToken ct);
    Task<ErrorOr<Success>> SetSetupShelvesAsync(int libraryId, IReadOnlyList<LibraryShelf> shelves, CancellationToken ct);
    Task<ErrorOr<Success>> ResetInheritedShelvesAsync(int libraryId, CancellationToken ct);
    Task<bool> DeleteAsync(int id, CancellationToken ct = default);
    Task ClearDefaultAsync(CancellationToken ct = default);
    Task<string?> ValidateConfigurationReferencesAsync(LibraryConfiguration configuration, CancellationToken ct = default, int? existingLibraryId = null);
    Task MarkConfigurationInvalidAsync(int libraryId, string? error, CancellationToken ct = default);
    Task<IReadOnlyList<Library>> GetNeedingMaterializationAsync(CancellationToken ct = default);
    /// <summary>
    ///     Requests a refresh without revoking published access and returns the current state.
    ///     Executes immediately within the required caller-owned transaction.
    /// </summary>
    Task<Library?> FlagForRematerializationAsync(int libraryId, CancellationToken ct = default);
    Task<bool> FlagReviewedPublicationAsync(int libraryId, Guid revision, CancellationToken ct);
    Task<string?> GetExceptionReviewIdAsync(Library library, CancellationToken ct);
    /// <summary>
    ///     Captures a revision that subsequent input changes must invalidate. Call before reading
    ///     the projection inputs and outside any snapshot or publication transaction.
    ///     Returns <see cref="LibraryErrors.NotFound" /> for a missing library, or
    ///     <see cref="LibraryErrors.MaterializationInputsChanging" /> when input writers hold the claim guard
    ///     past the wait limit. That is temporary contention, not an observed revision change.
    /// </summary>
    Task<ErrorOr<Guid>> ClaimMaterializationRevisionAsync(int libraryId, CancellationToken ct);
    Task<IReadOnlyList<int>> GetSelectedPlatformIdsAsync(LibraryConfiguration configuration, CancellationToken ct);
    /// <summary>Marks additive ROM availability changes without revoking published access.</summary>
    Task MarkUpdatesAvailableByPlatformAsync(int platformId, CancellationToken ct = default);
    Task FlagAllForRematerializationAsync(CancellationToken ct = default);
    Task FlagForRematerializationByPlatformAsync(int platformId, CancellationToken ct = default);
    /// <summary>
    ///     Applies projection publication inside the caller's active transaction and returns whether
    ///     the materialization token was accepted. The caller owns the job outcome, outbox and commit.
    /// </summary>
    Task<bool> StageMaterializedProjectionsAndActivateAsync(
        int libraryId,
        MaterializedLibraryProjection projection,
        int itemCount,
        Guid materializationToken,
        CancellationToken ct = default);
    /// <summary>
    ///     Withdraws a projection immediately inside the required caller-owned transaction.
    ///     The caller owns the flush and commit, including any event intents.
    /// </summary>
    Task<bool> StageMaterializedProjectionsAndMarkConfigurationInvalidAsync(
        int libraryId,
        string? error,
        Guid materializationToken,
        CancellationToken ct = default);

    Task<LibraryContentCounts> GetContentCountsAsync(int libraryId, CancellationToken ct = default);
    Task<IReadOnlyList<PlatformFacet>> GetPlatformFacetsAsync(int libraryId, int minimumItems = 1, CancellationToken ct = default);
    Task<IReadOnlyList<GenreFacet>> GetGenreFacetsAsync(int libraryId, int minimumItems = 1, CancellationToken ct = default);
    Task<IReadOnlyList<CollectionFacet>> GetCollectionFacetsAsync(int libraryId, int minimumItems = 1, CancellationToken ct = default);
    Task<IReadOnlyList<LibraryTitleReleaseDiagnostics>> GetTitleReleaseDiagnosticsAsync(
        int libraryId,
        int titleId,
        CancellationToken ct = default);
}

public sealed record LibraryContentCounts(int OwnedTitleCount, int AvailableTitleCount, int CollectionCount);
public sealed record PlatformFacet(int PlatformId, string PlatformName, int Count);
public sealed record GenreFacet(string Genre, int Count);
public sealed record CollectionFacet(int CollectionId, string CollectionName, int MatchingCount, int TotalCount);
public sealed record LibraryTitleReleaseDiagnostics(
    int ReleaseId,
    int DatFileId,
    string Name,
    bool IsEligible,
    bool IsBlocked,
    string? BlockReason,
    bool IsExposed,
    string? ExposureReason,
    string? VfsPathError = null);
