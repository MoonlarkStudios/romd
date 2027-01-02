using ErrorOr;
using Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Libraries;

using LibraryConfiguration = Romd.Domain.Libraries.LibraryConfiguration;

namespace Romd.Admin.Application.Libraries;

public sealed record CollectionChange(int CollectionId, int[] TitleIds, bool Adding);

public interface ILibraryDraftEvaluator
{
    Task<ErrorOr<LibraryEvaluation>> EvaluateAsync(int libraryId, LibraryConfiguration configuration,
        string view, string? search, int afterId, CancellationToken ct, string? cursor = null, int limit = 48, CollectionChange? change = null, bool useSavedChoices = false);

    Task<ErrorOr<LibraryPreviewStats>> GetPreviewStatsAsync(GetLibraryPreviewStatsQuery query, Guid? claimedRevision, CancellationToken ct);
    Task<ErrorOr<Page<LibraryPreviewTitle>>> GetPreviewPageAsync(GetLibraryPreviewQuery query, CancellationToken ct);

    /// <summary>Compares the saved rules and published membership within the caller's read snapshot.</summary>
    Task<ErrorOr<LibraryTitleVisibility>> GetTitleVisibilityAsync(int libraryId, int titleId, CancellationToken ct);
    Task<ErrorOr<LibraryPublicationReview>> ReviewPublicationAsync(int libraryId, Guid reviewedRevision, CancellationToken ct);
}
