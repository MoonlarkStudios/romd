using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Libraries;
using Romd.Persistence.Entities;
using DomainLibrary = Romd.Domain.Libraries.Library;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Application.Common.Artwork;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Application.Common.Systems;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.MetadataProviders;
using Romd.Persistence.Queries;
using Romd.Persistence.Search;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private sealed record PickDestination(string Name, string Revision, int[] Picked, int[] Excluded, DomainLibrary? Library);

    private async Task<ErrorOr<PickDestination>> DestinationAsync(int id, bool collection, CancellationToken ct)
    {
        if (collection)
        {
            var row = await context.Collections.Where(c => c.Id == id)
                .Select(c => new { c.Name, c.IsSystem, c.MembershipRevision }).SingleOrDefaultAsync(ct);
            if (row is null)
                return CollectionErrors.NotFound();
            if (row.IsSystem)
                return Error.Conflict("Collections.ReadOnly", "System collections are read-only.");
            var members = await context.CollectionItems.Where(i => i.CollectionId == id)
                .OrderBy(i => i.SortOrder).ThenBy(i => i.Id).Select(i => i.TitleId).ToArrayAsync(ct);
            return new PickDestination(row.Name, row.MembershipRevision.ToString(), members, [], null);
        }

        var library = await libraries.GetByIdAsync(id, ct);
        if (library is null)
            return LibraryErrors.NotFound();
        if (!library.HasValidConfiguration)
            return Error.Conflict("Libraries.InvalidBaseline", "Repair the saved library rules before editing games.");
        return new PickDestination(library.Name, library.MaterializationRevision.ToString(),
            library.Configuration.IncludeTitleIds.Distinct().ToArray(), library.Configuration.ExcludeTitleIds.ToArray(), library);
    }

    private IQueryable<TitleEntity> FilteredTitles(string? query, int? systemId, string? genre, bool localFilesOnly)
    {
        var titles = genre is null ? context.Titles.AsNoTracking() : context.PresentedTitles().Where(t => t.Genre == genre);
        if (!string.IsNullOrWhiteSpace(query))
            titles = SearchQuery.MatchTitles(titles, context.TitleLookupNames, query, allowOmittedPossessive: true);
        if (systemId is int platformId)
            titles = titles.Where(t => t.PlatformId == platformId);
        if (localFilesOnly)
            titles = titles.Where(t => t.HasLocalPayload);
        return titles;
    }

    private static string CaptureKey(int id, bool collection, string observation, string? query, int? systemId,
        string? genre, bool localFilesOnly, int count) =>
        KeysetCursor.Fingerprint("selection.v1", id, collection, observation, query, systemId, genre, localFilesOnly, count);

    public async Task<ErrorOr<LibraryPickPage>> ListPicksAsync(ListLibraryPicksQuery query, CancellationToken ct)
    {
        if (!Enum.IsDefined(query.Scope) || query.Limit is < 1 or > 100)
            return Error.Validation("Libraries.InvalidFilter", "Choose a valid selection and page size.");

        var result = await DestinationAsync(query.LibraryId, query.IsCollection, ct);
        if (result.IsError)
            return result.Errors;
        var destination = result.Value;
        var config = destination.Library?.Configuration;
        string fingerprint = KeysetCursor.Fingerprint("library.picks.v2", query.IsCollection, query.LibraryId, query.Scope,
            query.SystemId, query.Genre, query.Query, query.LocalFilesOnly);
        var cursor = KeysetCursor.Decode<BrowsePosition>(query.Cursor, fingerprint,
            p => p.Id > 0 && p.Observation is { Length: 32 });
        if (cursor.IsError)
            return cursor.Errors;

        var versions = await BrowseVersionsAsync(ct);
        string observation = KeysetCursor.Fingerprint(destination.Revision, versions);
        var picked = destination.Picked;
        var excluded = destination.Excluded;
        var titles = FilteredTitles(query.Query, query.SystemId, query.Genre, query.LocalFilesOnly);
        var available = titles.Where(t => !picked.Contains(t.Id) && !excluded.Contains(t.Id));
        titles = query.Scope switch
        {
            LibraryPickScope.Available => available,
            LibraryPickScope.Picked => titles.Where(t => picked.Contains(t.Id)),
            _ => titles
        };
        int count = await titles.CountAsync(ct);
        int remaining = query.Scope == LibraryPickScope.Available ? count :
            query.Scope == LibraryPickScope.All ? await available.CountAsync(ct) : 0;
        string matchKey = CaptureKey(query.LibraryId, query.IsCollection, observation, query.Query,
            query.SystemId, query.Genre, query.LocalFilesOnly, remaining);

        if (cursor.Value is { } after)
        {
            if (after.Observation != observation)
                return Error.Conflict("Libraries.BrowseExpired", "The catalog or draft changed. Refresh the list.");
            var name = await titles.Where(t => t.Id == after.Id).Select(t => t.Name).SingleOrDefaultAsync(ct);
            if (name is null)
                return Error.Validation("Libraries.InvalidCursor", "This position is outside the results.");
            titles = titles.Where(t => string.Compare(t.Name, name) > 0 || (t.Name == name && t.Id > after.Id));
        }

        // Seek and limit before resolving metadata, systems, ownership indicators or poster artwork.
        var ids = await titles.OrderBy(t => t.Name).ThenBy(t => t.Id).Select(t => t.Id)
            .Take(query.Limit + 1).ToArrayAsync(ct);
        bool more = ids.Length > query.Limit;
        if (more)
            ids = ids[..query.Limit];
        var details = await context.PresentedTitles().Where(t => ids.Contains(t.Id))
            .Select(t => new
            {
                t.Id,
                t.Name,
                t.PlatformId,
                t.ReleaseDate,
                t.HasLocalPayload,
                Tracked = context.TrackedTitles.Any(s => s.TitleId == t.Id),
                Live = !query.IsCollection && context.MaterializedLibraryTitles.Any(m => m.LibraryId == query.LibraryId && m.TitleId == t.Id && m.IsOwned)
            }).ToDictionaryAsync(t => t.Id, ct);
        var systems = await new SystemSummaryReader(context).ReadAsync(details.Values.Select(t => t.PlatformId), ct);
        var artwork = await new ArtworkReader(context).ResolveAsync(ids, ct);
        var picks = picked.ToHashSet();
        var exclusions = excluded.ToHashSet();
        var page = new Page<LibraryPickGame>
        {
            Items = ids.Select(id =>
            {
                var t = details[id];
                var cover = artwork[id].Select(ArtworkContractMapping.ToContract).FirstOrDefault(a => a.Role == "Poster");
                return new LibraryPickGame(IdCoder.Encode(id), t.Name, systems[t.PlatformId].ToContract(), t.ReleaseDate,
                    cover?.Url, t.HasLocalPayload, t.Tracked, t.Live, picks.Contains(id), exclusions.Contains(id));
            }).ToArray(),
            HasNextPage = more,
            NextCursor = more ? KeysetCursor.Encode(new BrowsePosition(ids[^1], observation), fingerprint) : null
        };
        return new LibraryPickPage(destination.Name, destination.Revision,
            config is null ? LibraryTitleSelectionMode.IncludeOnly : (LibraryTitleSelectionMode)config.TitleSelectionMode,
            config?.IncludeUntrackedTitles ?? true, config?.ShowMissingGames ?? true,
            picked.Length, page, count, remaining, matchKey);
    }
}
