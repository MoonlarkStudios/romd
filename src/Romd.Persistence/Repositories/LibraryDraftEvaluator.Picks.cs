using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;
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
    public async Task<ErrorOr<LibraryPickPage>> ListPicksAsync(ListLibraryPicksQuery query, CancellationToken ct)
    {
        if (!Enum.IsDefined(query.Scope) || query.Limit is < 1 or > 100)
            return Error.Validation("Libraries.InvalidFilter", "Choose a valid selection and page size.");

        var library = await libraries.GetByIdAsync(query.LibraryId, ct);
        if (library is null)
            return LibraryErrors.NotFound();
        if (!library.HasValidConfiguration)
            return Error.Conflict("Libraries.InvalidBaseline", "Repair the saved library rules before editing games.");

        var config = library.Configuration;
        string fingerprint = KeysetCursor.Fingerprint("library.picks.v1", query.LibraryId, query.Scope,
            query.SystemId, query.Genre, query.Query, query.LocalFilesOnly);
        var cursor = KeysetCursor.Decode<BrowsePosition>(query.Cursor, fingerprint,
            p => p.Id > 0 && p.Observation is { Length: 32 });
        if (cursor.IsError)
            return cursor.Errors;

        var versions = await context.Database.SqlQuery<long>(
            $"""SELECT writer AS "Value" FROM romd.library_browse_versions""").OrderBy(v => v).ToArrayAsync(ct);
        string observation = KeysetCursor.Fingerprint(library.MaterializationRevision, versions);
        int[] picked = config.IncludeTitleIds.Distinct().ToArray();
        int[] excluded = config.ExcludeTitleIds.ToArray();
        var titles = query.Genre is null ? context.Titles.AsNoTracking() : context.PresentedTitles().Where(t => t.Genre == query.Genre);
        if (!string.IsNullOrWhiteSpace(query.Query))
            titles = SearchQuery.MatchTitles(titles, context.TitleLookupNames, query.Query, allowOmittedPossessive: true);
        if (query.SystemId is int systemId)
            titles = titles.Where(t => t.PlatformId == systemId);
        if (query.LocalFilesOnly)
            titles = titles.Where(t => t.HasLocalPayload);
        titles = query.Scope switch
        {
            LibraryPickScope.Available => titles.Where(t => !picked.Contains(t.Id) && !excluded.Contains(t.Id)),
            LibraryPickScope.Picked => titles.Where(t => picked.Contains(t.Id)),
            _ => titles
        };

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
                Live = context.MaterializedLibraryTitles.Any(m => m.LibraryId == query.LibraryId && m.TitleId == t.Id && m.IsOwned)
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
        return new LibraryPickPage(library.Name, library.MaterializationRevision.ToString(),
            (LibraryTitleSelectionMode)config.TitleSelectionMode, config.IncludeUntrackedTitles, config.ShowMissingGames,
            picked.Length, page);
    }
}
