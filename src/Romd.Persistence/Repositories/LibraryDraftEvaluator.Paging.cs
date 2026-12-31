using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;
using Romd.Application.Common.Artwork;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Application.Common.Systems;
using Romd.Application.Common.Validation;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.MetadataProviders;
using Romd.Persistence.Queries;
using Library = Romd.Domain.Libraries.Library;
using View = Romd.Contracts.Management.Libraries.LibraryPreviewView;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    public async Task<ErrorOr<Page<LibraryPreviewTitle>>> GetPreviewPageAsync(GetLibraryPreviewQuery query, CancellationToken ct)
    {
        if (ValidatePage(query) is { } error)
            return error;

        string? term = string.IsNullOrWhiteSpace(query.Query) ? null : query.Query.Trim().ToLowerInvariant();
        string fingerprint = KeysetCursor.Fingerprint("admin.library.audience.v1", query.LibraryId, query.View,
            query.CollectionId, query.ObservationId, query.Reason, term, "sortOrder,titleId:asc");
        var cursor = KeysetCursor.Decode<AudiencePosition>(query.Cursor, fingerprint,
            p => p.Id > 0 && IsObservation(p.ObservationId) && (query.CollectionId.HasValue || p.Order == 0) &&
                (query.ObservationId is null ? p.ObservationId[0] == 'L' : p.ObservationId == query.ObservationId));
        if (cursor.IsError)
            return FieldErrors.Validation("Libraries.InvalidCursor", "The cursor is invalid for this query.", "cursor");

        var observed = await ObserveAsync(query.LibraryId, null, query.ObservationId?[0] == 'D', ct);
        if (observed.IsError)
            return observed.Errors;
        var audience = observed.Value;
        string observation = query.ObservationId ?? cursor.Value?.ObservationId ?? audience.LiveId;
        if (observation != (observation[0] == 'L' ? audience.LiveId : audience.DraftId))
            return Error.Conflict("Libraries.PreviewExpired", "Library inputs or shelves changed. Refresh the preview.");
        if (query.CollectionId is int shelf && (query.View == View.Live
            ? !audience.LiveShelves.ContainsKey(shelf)
            : !audience.Shelves.Any(s => s.Id == shelf)))
            return CollectionErrors.NotFound();

        var rows = query.View == View.Live
            ? await LivePageAsync(audience.Library, query, term, cursor.Value, ct)
            : await DraftPageAsync(audience, query, term, cursor.Value, ct);
        bool more = rows.Count > query.Limit;
        if (more)
            rows.RemoveAt(query.Limit);
        return new Page<LibraryPreviewTitle>
        {
            Items = await PresentAsync(rows, ct),
            HasNextPage = more,
            NextCursor = more ? KeysetCursor.Encode(new AudiencePosition(rows[^1].Order, rows[^1].Id, observation), fingerprint) : null
        };
    }

    private static bool IsObservation(string? id) => id is { Length: 33 } && id[0] is 'L' or 'D'
        && id.AsSpan(1).IndexOfAnyExcept("0123456789ABCDEF") < 0;

    private static Error? ValidatePage(GetLibraryPreviewQuery query)
    {
        if (query.Limit is < 1 or > 100)
            return FieldErrors.Validation("Libraries.InvalidLimit", "Use a limit between 1 and 100.", "limit");
        if (query.Query?.Length > 200)
            return FieldErrors.Validation("Libraries.InvalidQuery", "Use at most 200 characters.", "query");
        if (!Enum.IsDefined(query.View))
            return FieldErrors.Validation("Libraries.InvalidView", "Choose a valid preview view.", "view");
        if (query.View == View.HiddenOnShelf && !query.CollectionId.HasValue)
            return FieldErrors.Validation("Libraries.CollectionRequired", "Choose an attached collection.", "collectionId");
        if ((query.ObservationId is not null && !IsObservation(query.ObservationId)) ||
            (query.View != View.Live && query.ObservationId?[0] != 'D'))
            return FieldErrors.Validation("Libraries.InvalidObservation", "Start with preview stats for this audience.", "observationId");
        if (query.Reason is not null &&
            (query.View is not (View.Hidden or View.HiddenOnShelf or View.Removed) ||
             query.Reason is not ("Untracked" or "SystemScope" or "ManualExclude" or "NotInIncludeList" or "OutsideSourceLibrary" or
                 "OutsideSourceCollections" or "ExcludedCollection" or "ExcludedLibrary" or
                 "OutsideRequiredCollection" or "OutsideRequiredLibrary" or
                 "RefusedClassification" or "ContentRating" or "UnknownRatingHidden" or "UnknownRatingNeedsReview" or
                 "UnknownGenreHidden" or "UnknownGenreNeedsReview" or "Genre" or "NoLinkedRelease" or "ExcludedDat" or "MissingRom")))
            return FieldErrors.Validation("Libraries.InvalidReason", "Choose a valid hidden or removed game reason.", "reason");
        return null;
    }

    private async Task<List<TitleFact>> DraftPageAsync(Audience audience, GetLibraryPreviewQuery query, string? term,
        AudiencePosition? position, CancellationToken ct)
    {
        var rows = new List<TitleFact>(query.Limit + 1);
        await foreach (var batch in ReadFactsAsync(audience.Library, audience.Source, query.CollectionId, term, position, null, ct))
        {
            foreach (var fact in batch)
            {
                if ((query.Reason is null || query.Reason == fact.Reason) && Matches(query.View, fact))
                    rows.Add(fact);
                if (rows.Count > query.Limit)
                    return rows;
            }
        }
        return rows;
    }

    private static bool Matches(View view, TitleFact fact) => view switch
    {
        View.Draft => fact.Owned,
        View.Added => fact.Owned && !fact.Published,
        View.Removed => !fact.Owned && fact.Published,
        View.Selected => fact.Selected == true,
        View.Playable => fact.Playable,
        View.Incomplete => fact.Owned && !fact.Playable,
        View.Untracked => fact.Selected == true && !fact.Tracked,
        View.Hidden => fact.Selected == true && !fact.Owned,
        View.Uncovered => fact.Owned && fact.Coverage == 0,
        View.Overlap => fact.Owned && fact.Coverage > 1,
        View.HiddenOnShelf => !fact.Owned,
        _ => throw new ArgumentOutOfRangeException(nameof(view))
    };

    private async Task<List<TitleFact>> LivePageAsync(Library library, GetLibraryPreviewQuery query, string? term,
        AudiencePosition? position, CancellationToken ct)
    {
        var titles = PublishedTitles(library);
        var members = context.PublishedLibraryShelfItems.Where(i => i.LibraryId == library.Id && i.CollectionId == query.CollectionId);
        if (query.CollectionId.HasValue)
            titles = titles.Where(t => members.Any(i => i.TitleId == t.TitleId));
        int order = position?.Order ?? int.MinValue;
        int id = position?.Id ?? 0;
        var rows = await titles.Join(context.Titles, p => p.TitleId, t => t.Id, (p, t) => new
        {
            t.Id,
            t.Name,
            p.IsPlayable,
            Order = query.CollectionId.HasValue ? members.Where(i => i.TitleId == t.Id).Select(i => i.SortOrder).First() : 0,
            Tracked = context.TrackedTitles.Any(tracked => tracked.TitleId == t.Id)
        }).Where(x => (term == null || x.Name.ToLower().Contains(term)) &&
            (x.Order > order || x.Order == order && x.Id > id))
            .OrderBy(x => x.Order).ThenBy(x => x.Id).Take(query.Limit + 1).ToListAsync(ct);
        var ids = rows.Select(r => r.Id).ToArray();
        var coverage = await context.PublishedLibraryShelfItems.Where(i => i.LibraryId == library.Id && ids.Contains(i.TitleId))
            .GroupBy(i => i.TitleId).Select(g => new { Id = g.Key, Count = g.Count() })
            .ToDictionaryAsync(g => g.Id, g => g.Count, ct);
        return rows.Select(r => new TitleFact(r.Id, r.Name, r.Order, true, r.Tracked, null,
            true, true, r.IsPlayable, null, coverage.GetValueOrDefault(r.Id))).ToList();
    }

    private async Task<LibraryPreviewTitle[]> PresentAsync(List<TitleFact> rows, CancellationToken ct)
    {
        if (rows.Count == 0)
            return [];
        var ids = rows.Select(r => r.Id).ToArray();
        var details = await context.PresentedTitles().Where(t => ids.Contains(t.Id))
            .Select(t => new { t.Id, t.Name, t.PlatformId, t.ReleaseDate }).ToDictionaryAsync(t => t.Id, ct);
        var systems = await new SystemSummaryReader(context).ReadAsync(details.Values.Select(t => t.PlatformId), ct);
        var artwork = await new ArtworkReader(context).ResolveAsync(ids, ct);
        return rows.Select(fact =>
        {
            var title = details[fact.Id];
            var system = systems[title.PlatformId].ToContract();
            var art = artwork[fact.Id].Select(ArtworkContractMapping.ToContract).ToArray();
            return new LibraryPreviewTitle(IdCoder.Encode(title.Id), title.Name, system.Name, art.FirstOrDefault(a => a.Role == "Poster")?.Url)
            {
                System = system,
                ReleaseDate = title.ReleaseDate,
                Artwork = art,
                IsPublished = fact.Published,
                IsSelected = fact.Selected,
                IsTracked = fact.Tracked,
                IsEligible = fact.Eligible,
                IsOwned = fact.Owned,
                IsPlayable = fact.Playable,
                Reason = fact.Reason,
                AttachedCollectionCount = fact.Coverage
            };
        }).ToArray();
    }
}
