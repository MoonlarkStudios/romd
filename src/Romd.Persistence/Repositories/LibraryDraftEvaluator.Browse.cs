using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Application.Common.Validation;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.MetadataProviders;
using Romd.Persistence.Search;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator : ILibraryBrowser
{
    private sealed record BrowsePosition(int Id, string Observation);
    private sealed record BrowseScope(string Name, DateTimeOffset? PublishedAt, bool Pending, string Observation, string Generation);
    private sealed class BrowseRow
    {
        public required int Id { get; init; }
        public required string Name { get; init; }
        public required string SystemName { get; init; }
        public required bool Playable { get; init; }
        public required int Position { get; init; }
    }

    public async Task<ErrorOr<LibraryBrowseCount>> CountAsync(LibraryBrowseFilters filters, CancellationToken ct)
    {
        var scope = await BrowseScopeAsync(filters, ct);
        if (scope.IsError)
            return scope.Errors;

        int count = scope.Value.PublishedAt.HasValue ? await BrowseRows(filters).CountAsync(ct) : 0;
        return new LibraryBrowseCount(scope.Value.Observation, count);
    }

    public async Task<ErrorOr<LibraryBrowsePage>> BrowseAsync(BrowseLibraryQuery query, CancellationToken ct)
    {
        var filters = query.Filters;
        if (!Enum.IsDefined(query.Order) || (query.Order == LibraryBrowseOrder.Shelf && filters.CollectionId is null))
            return FieldErrors.Validation("Libraries.InvalidOrder", "Choose a shelf before sorting by its order.", "order");
        if (query.Limit is < 1 or > 100)
            return FieldErrors.Validation("Libraries.InvalidLimit", "Use a limit between 1 and 100.", "limit");

        string fingerprint = KeysetCursor.Fingerprint("library.browse.v1", filters, query.Order);
        var cursor = KeysetCursor.Decode<BrowsePosition>(query.Cursor, fingerprint,
            p => p.Id > 0 && p.Observation is { Length: 32 });
        if (cursor.IsError)
            return cursor.Errors;
        var scope = await BrowseScopeAsync(filters, ct);
        if (scope.IsError)
            return scope.Errors;
        var library = scope.Value;
        var rows = BrowseRows(filters);
        if (cursor.Value is { } after)
        {
            if (after.Observation != library.Observation)
                return Error.Conflict("Libraries.BrowseExpired", "The games or shelves changed. Refresh the list.");

            // Resolve the seek key by ID under the same version. Long Unicode titles never go into URLs.
            var last = await rows.SingleOrDefaultAsync(r => r.Id == after.Id, ct);
            if (last is null)
                return FieldErrors.Validation("Libraries.InvalidCursor", "This position is outside the results.", "cursor");
            rows = query.Order switch
            {
                LibraryBrowseOrder.Shelf => rows.Where(r => r.Position > last.Position ||
                    (r.Position == last.Position && r.Id > last.Id)),
                LibraryBrowseOrder.System => rows.Where(r => string.Compare(r.SystemName, last.SystemName) > 0 ||
                    (r.SystemName == last.SystemName && (string.Compare(r.Name, last.Name) > 0 ||
                        (r.Name == last.Name && r.Id > last.Id)))),
                _ => rows.Where(r => string.Compare(r.Name, last.Name) > 0 || (r.Name == last.Name && r.Id > last.Id))
            };
        }

        var ordered = query.Order switch
        {
            LibraryBrowseOrder.Shelf => rows.OrderBy(r => r.Position),
            LibraryBrowseOrder.System => rows.OrderBy(r => r.SystemName).ThenBy(r => r.Name),
            _ => rows.OrderBy(r => r.Name)
        };
        List<BrowseRow> page = library.PublishedAt.HasValue
            ? await ordered.ThenBy(r => r.Id).Take(query.Limit + 1).ToListAsync(ct)
            : [];
        bool more = page.Count > query.Limit;
        if (more)
            page.RemoveAt(query.Limit);
        int[] ids = page.Select(r => r.Id).ToArray();
        var placements = await (from item in context.PublishedLibraryShelfItems
                                join shelf in context.PublishedLibraryShelves on new { item.LibraryId, item.CollectionId }
                                    equals new { shelf.LibraryId, shelf.CollectionId }
                                where shelf.LibraryId == filters.LibraryId && ids.Contains(item.TitleId)
                                orderby shelf.SortOrder, shelf.CollectionId
                                select new { item.TitleId, shelf.CollectionId }).ToListAsync(ct);
        var shelves = placements.GroupBy(p => p.TitleId).ToDictionary(
            g => IdCoder.Encode(g.Key), g => g.Select(p => IdCoder.Encode(p.CollectionId)).ToArray());
        var tracked = await context.TrackedTitles.Where(t => ids.Contains(t.TitleId)).Select(t => t.TitleId).ToHashSetAsync(ct);
        var facts = page.Select(r => new TitleFact(r.Id, r.Name, r.Position, true, tracked.Contains(r.Id), null,
            true, true, r.Playable, null, shelves.GetValueOrDefault(IdCoder.Encode(r.Id))?.Length ?? 0)).ToList();
        var titles = new Page<LibraryPreviewTitle>
        {
            Items = await PresentAsync(facts, ct),
            HasNextPage = more,
            NextCursor = more ? KeysetCursor.Encode(new BrowsePosition(page[^1].Id, library.Observation), fingerprint) : null
        };
        return new LibraryBrowsePage(library.Name, library.PublishedAt, library.Pending, library.Observation, titles, shelves);
    }

    private async Task<ErrorOr<BrowseScope>> BrowseScopeAsync(LibraryBrowseFilters filters, CancellationToken ct)
    {
        if (!Enum.IsDefined(filters.Coverage) || !Enum.IsDefined(filters.Completeness))
            return Error.Validation("Libraries.InvalidFilter", "Choose a valid coverage and completeness filter.");

        // Do not hydrate ConfigurationJson, dependencies or handpicks on the Live path.
        var library = await context.Libraries.Where(l => l.Id == filters.LibraryId)
            .Select(l => new
            {
                l.Name,
                l.LastMaterializedAt,
                l.MaterializationGeneration,
                l.ConfigurationState,
                Pending = l.NeedsMaterialization || l.UpdatedAt > l.LastMaterializedAt
            })
            .SingleOrDefaultAsync(ct);
        if (library is null)
            return LibraryErrors.NotFound();
        if (library.ConfigurationState != "Valid")
            return Error.Conflict("Libraries.InvalidBaseline", "Repair the saved library rules before browsing.");
        if (filters.CollectionId is int shelf && !await context.PublishedLibraryShelves.AnyAsync(
                a => a.LibraryId == filters.LibraryId && a.CollectionId == shelf, ct))
            return CollectionErrors.NotFound();

        var versions = await BrowseVersionsAsync(ct);
        string observation = KeysetCursor.Fingerprint("library.live.browse.v1", filters, library.MaterializationGeneration,
            library.LastMaterializedAt, versions);
        var generation = KeysetCursor.Fingerprint("library.live.generation.v1", filters.LibraryId,
            library.MaterializationGeneration, library.LastMaterializedAt, versions);
        return new BrowseScope(library.Name, library.LastMaterializedAt, library.Pending, observation, generation);
    }

    private Task<long[]> BrowseVersionsAsync(CancellationToken ct) =>
        context.Database.SqlQuery<long>(
            $"""SELECT writer AS "Value" FROM romd.library_browse_versions""").OrderBy(v => v).ToArrayAsync(ct);

    private IQueryable<BrowseRow> BrowseRows(LibraryBrowseFilters filters)
    {
        var published = context.MaterializedLibraryTitles.Where(t => t.LibraryId == filters.LibraryId && t.IsOwned);
        var titles = filters.Genre is null ? context.Titles.AsNoTracking() : context.PresentedTitles().Where(t => t.Genre == filters.Genre);
        if (!string.IsNullOrWhiteSpace(filters.Query))
            titles = SearchQuery.MatchTitles(titles, context.TitleLookupNames, filters.Query, allowOmittedPossessive: true);
        if (filters.SystemId is int systemId)
            titles = titles.Where(t => t.PlatformId == systemId);
        if (filters.Completeness != LibraryCompleteness.All)
            published = published.Where(t => t.IsPlayable == (filters.Completeness == LibraryCompleteness.Playable));

        var attached = context.PublishedLibraryShelfItems.Where(i => i.LibraryId == filters.LibraryId);
        var members = attached.Where(i => i.CollectionId == filters.CollectionId);
        if (filters.CollectionId.HasValue)
            published = published.Where(t => members.Any(i => i.TitleId == t.TitleId));
        if (filters.Coverage != LibraryCoverage.All)
        {
            published = filters.Coverage == LibraryCoverage.Uncovered
                ? published.Where(t => !attached.Any(i => i.TitleId == t.TitleId))
                : published.Where(t => attached.Count(i => i.TitleId == t.TitleId) > 1);
        }

        return from visible in published
               join title in titles on visible.TitleId equals title.Id
               join system in context.Platforms on title.PlatformId equals system.Id
               select new BrowseRow
               {
                   Id = title.Id,
                   Name = title.Name,
                   SystemName = system.NameOverride ?? system.BaseName ?? system.Name,
                   Playable = visible.IsPlayable,
                   Position = filters.CollectionId.HasValue
                       ? members.Where(i => i.TitleId == title.Id).Select(i => i.SortOrder).First() : 0
               };
    }
}
