using Romd.Contracts.Common.Models;
using ErrorOr;
using Romd.Application.Common.Concurrency;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Libraries;

public interface ILibraryExperienceRepository
{
    Task<ErrorOr<Page<CollectionLibraryPlacement>>> GetCollectionPlacementsPageAsync(int collectionId, string? cursor, int limit, CancellationToken ct);

    Task<IReadOnlyDictionary<int, IReadOnlyList<string>>> GetCollectionIdsByLibraryAsync(CancellationToken ct, IReadOnlyList<int>? libraryIds = null);
    Task<IReadOnlyDictionary<int, int>> GetPublishedGameCountsAsync(IReadOnlyList<int> libraryIds, CancellationToken ct);
    Task<IReadOnlyList<CollectionLibraryPlacement>> GetCollectionPlacementsAsync(int collectionId, CancellationToken ct);
    Task<IReadOnlyList<LibraryAttachment>> GetAttachmentsAsync(int libraryId, CancellationToken ct);
    /// <summary>Stages a replacement inside the caller-owned transaction. The caller commits.</summary>
    Task<ErrorOr<Success>> SetAttachmentsAsync(int libraryId, IReadOnlyList<(int CollectionId, bool IsFeatured)> items,
        RevisionPrecondition setupPrecondition, CancellationToken ct, IReadOnlyList<int>? confirmedSmart = null);
}
