using ErrorOr;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Ids;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Libraries;

public sealed record LiveSelectionRead(LibraryBrowseFilters Filters, LiveSelectionSection Section, int[] PageIds,
    string? Cursor, int Limit);

public interface ILiveCuration
{
    Task<ErrorOr<Page<SavedLibraryView>>> ViewsAsync(Guid owner, int library, string? cursor, int limit, CancellationToken ct);
    Task<ErrorOr<SavedLibraryView>> GetViewAsync(Guid owner, int id, CancellationToken ct);
    Task<ErrorOr<SavedLibraryView>> SaveViewStagedAsync(Guid owner, int? library, int? id, string name,
        LibraryViewDefinition? definition, RevisionPrecondition? condition, CancellationToken ct);
    Task<ErrorOr<Success>> DeleteViewStagedAsync(Guid owner, int id, RevisionPrecondition condition, CancellationToken ct);
    Task<ErrorOr<LiveSelectionPage>> InspectAsync(Guid owner, LiveSelectionRead read, CancellationToken ct);
    Task<ErrorOr<LiveSelectionReceipt>> EditStagedAsync(Guid owner, LibraryBrowseFilters filters,
        EditLiveSelectionRequest change, int[] ids, RevisionPrecondition condition, CancellationToken ct);
}

public static class LiveCurationInput
{
    public static Error Invalid() => Error.Validation("Libraries.InvalidSelection", "Check the Live filters and selected games.");
    public static Error Changed() => Error.Custom(412, "Libraries.PreconditionFailed", "Your selection or view changed. Review it again.");
    public static Error Expired() => Error.Conflict("Libraries.BrowseExpired", "Live games changed. Refresh and select again.");
    public static Error Unauthorized() => Error.Unauthorized("Auth.Unauthorized", "Sign in again.");

    public static bool Valid(LibraryViewDefinition? input) =>
        input is { Version: 1 } && Enum.IsDefined(input.Order) && Enum.IsDefined(input.Coverage) &&
        Enum.IsDefined(input.Completeness) && (input.Order != LibraryBrowseOrder.Shelf || input.CollectionId is not null) &&
        (input.CollectionId is null || IdCoder.TryDecode(input.CollectionId, out _)) &&
        input.Query is not { Length: > 200 } && input.Genre is not { Length: 0 or > 200 } &&
        input.SystemKey is not { Length: 0 or > 200 };

    public static async Task<ErrorOr<LibraryBrowseFilters>> ResolveAsync(IReferenceCatalogService catalog,
        string library, LibraryViewDefinition? input, CancellationToken ct)
    {
        if (input is null || !Valid(input) || !IdCoder.TryDecode(library, out var id))
            return Invalid();

        int? system = input.SystemKey is null ? null : await catalog.ResolveSystemIdAsync(input.SystemKey, ct);
        if (input.SystemKey is not null && system is null)
            return Invalid();
        return new LibraryBrowseFilters(id, IdCoder.TryDecode(input.CollectionId, out var shelf) ? shelf : null,
            input.Query, system, input.Genre, input.Coverage, input.Completeness);
    }
}
