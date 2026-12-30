using ErrorOr;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Libraries.Queries.BrowseLibrary;

public sealed record LibraryBrowseFilters(int LibraryId, int? CollectionId = null, string? Query = null,
    int? SystemId = null, string? Genre = null, LibraryCoverage Coverage = LibraryCoverage.All,
    LibraryCompleteness Completeness = LibraryCompleteness.All);

public sealed record BrowseLibraryQuery(LibraryBrowseFilters Filters, LibraryBrowseOrder Order = LibraryBrowseOrder.Name,
    string? Cursor = null, int Limit = 48) : IQuery<LibraryBrowsePage>;

public sealed record CountLibraryTitlesQuery(LibraryBrowseFilters Filters) : IQuery<LibraryBrowseCount>;

public sealed record ListLibraryPicksQuery(int LibraryId, LibraryPickScope Scope = LibraryPickScope.Available,
    string? Query = null, int? SystemId = null, string? Genre = null, bool LocalFilesOnly = false,
    string? Cursor = null, int Limit = 24, bool IsCollection = false,
    string? RuleKey = null, int? SourceId = null, int? TitleId = null) : IQuery<LibraryPickPage>;

public interface ILibraryBrowser
{
    Task<ErrorOr<SelectionPlan>> PlanSelectionAsync(
        SelectionInput input, CancellationToken ct);
    Task<ErrorOr<LibraryPickPage>> ListPicksAsync(ListLibraryPicksQuery query, CancellationToken ct);
    Task<ErrorOr<LibraryBrowsePage>> BrowseAsync(BrowseLibraryQuery query, CancellationToken ct);
    Task<ErrorOr<LibraryBrowseCount>> CountAsync(LibraryBrowseFilters filters, CancellationToken ct);
}

public sealed class ListLibraryPicksQueryHandler(ILibraryBrowser browser,
    IReadSnapshotTransactionFactory snapshots, ILogger<ListLibraryPicksQueryHandler> logger)
    : IQueryHandler<ListLibraryPicksQuery, LibraryPickPage>
{
    public Task<ErrorOr<LibraryPickPage>> HandleAsync(ListLibraryPicksQuery query, CancellationToken ct = default) =>
        snapshots.ExecuteReadSnapshotAsync(token => browser.ListPicksAsync(query, token), logger, ct);
}

public sealed class BrowseLibraryQueryHandler(ILibraryBrowser browser,
    IReadSnapshotTransactionFactory snapshots, ILogger<BrowseLibraryQueryHandler> logger)
    : IQueryHandler<BrowseLibraryQuery, LibraryBrowsePage>
{
    public Task<ErrorOr<LibraryBrowsePage>> HandleAsync(BrowseLibraryQuery query, CancellationToken ct = default) =>
        snapshots.ExecuteReadSnapshotAsync(token => browser.BrowseAsync(query, token), logger, ct);
}

public sealed class CountLibraryTitlesQueryHandler(ILibraryBrowser browser,
    IReadSnapshotTransactionFactory snapshots, ILogger<CountLibraryTitlesQueryHandler> logger)
    : IQueryHandler<CountLibraryTitlesQuery, LibraryBrowseCount>
{
    public Task<ErrorOr<LibraryBrowseCount>> HandleAsync(CountLibraryTitlesQuery query, CancellationToken ct = default) =>
        snapshots.ExecuteReadSnapshotAsync(token => browser.CountAsync(query.Filters, token), logger, ct);
}
