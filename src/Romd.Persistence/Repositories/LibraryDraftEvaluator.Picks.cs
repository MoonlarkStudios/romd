using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Libraries;
using Romd.Persistence.Entities;
using CatalogFilter = Romd.Domain.Libraries.CatalogFilter;
using CatalogRuleSet = Romd.Domain.Libraries.CatalogRuleSet;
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
    private sealed record PickDestination(string Name, string Revision, int[] Picked, int[] Excluded,
        DomainLibrary? Library, CatalogRuleSet Rules, Dictionary<CatalogFilter, int[]> Matches, int[] Automatic,
        string? Behavior = null)
    {
        public int[] Blocked => [.. Excluded, .. Rules.Skipped, .. Automatic];
        public string Observation(long[] versions) => Library is null
            ? KeysetCursor.Fingerprint(Revision, versions, Picked, Automatic)
            : KeysetCursor.Fingerprint(Revision, versions);
        public string RuleKey(CatalogFilter filter) =>
            Rules.RuleKeys?[Rules.Filters.IndexOf(filter)] ?? KeysetCursor.Fingerprint("catalog-rule.v1", filter);
        public HashSet<int> CurrentMatches() => Matches.Values.SelectMany(ids => ids).Except(Rules.Skipped).ToHashSet();
    }

    private async Task<Dictionary<CatalogFilter, int[]>> ResolveFiltersAsync(CatalogRuleSet rules, CancellationToken ct)
    {
        var resolved = new Dictionary<CatalogFilter, int[]>();
        foreach (var filter in rules.Filters)
            resolved.Add(filter, await FilteredTitles(null, filter.PlatformId, filter.Genre, filter.LocalFilesOnly)
                .Select(t => t.Id).ToArrayAsync(ct));
        return resolved;
    }

    private async Task<ErrorOr<PickDestination>> DestinationAsync(int id, bool collection, CancellationToken ct)
    {
        if (collection)
        {
            var row = await context.Collections.Where(c => c.Id == id)
                .Select(c => new { c.Name, c.IsSystem, c.Behavior, c.MembershipRevision, c.CatalogRulesJson }).SingleOrDefaultAsync(ct);
            if (row is null)
                return CollectionErrors.NotFound();
            if (row.IsSystem)
                return Error.Conflict("Collections.ReadOnly", "System collections are read-only.");
            var rules = CollectionEntity.ReadRules(row.CatalogRulesJson);
            var members = await context.CollectionItems.Where(i => i.CollectionId == id)
                .OrderBy(i => i.SortOrder).ThenBy(i => i.Id)
                .Select(i => new { i.TitleId, i.FollowsRule }).ToArrayAsync(ct);
            return new PickDestination(row.Name, row.MembershipRevision.ToString(),
                members.Select(i => i.TitleId).ToArray(), [], null, rules, await ResolveFiltersAsync(rules, ct),
                members.Where(i => i.FollowsRule).Select(i => i.TitleId).ToArray(), row.Behavior.ToString());
        }

        var library = await libraries.GetByIdAsync(id, ct);
        if (library is null)
            return LibraryErrors.NotFound();
        if (!library.HasValidConfiguration)
            return Error.Conflict("Libraries.InvalidBaseline", "Repair the saved library rules before editing games.");
        var config = library.Configuration;
        var matches = await ResolveFiltersAsync(config.CatalogRules, ct);
        var automatic = matches.Values.SelectMany(ids => ids).Except(config.CatalogRules.Skipped)
            .Except(config.IncludeTitleIds).Except(config.ExcludeTitleIds).Order().ToArray();
        return new PickDestination(library.Name, library.MaterializationRevision.ToString(),
            config.IncludeTitleIds.Distinct().ToArray(), config.ExcludeTitleIds.ToArray(), library,
            config.CatalogRules, matches, automatic);
    }

    private IQueryable<TitleEntity> FilteredTitles(string? query, int? systemId, string? genre, bool localFilesOnly)
    {
        var titles = context.MatchingTitles(new CatalogFilter(systemId, genre, localFilesOnly));
        if (!string.IsNullOrWhiteSpace(query))
            titles = SearchQuery.MatchTitles(titles, context.TitleLookupNames, query, allowOmittedPossessive: true);
        return titles;
    }

    private static string CaptureKey(int id, bool collection, string observation, string? query, int? systemId,
        string? genre, bool localFilesOnly, int count) =>
        KeysetCursor.Fingerprint("selection.v1", id, collection, observation, query, systemId, genre, localFilesOnly, count);

    public async Task<ErrorOr<LibraryPickPage>> ListPicksAsync(ListLibraryPicksQuery query, CancellationToken ct)
    {
        if (!Enum.IsDefined(query.Scope) || query.Limit is < 1 or > 100 ||
            (query.Scope == LibraryPickScope.Rule) != (query.RuleKey is not null) ||
            (query.Scope == LibraryPickScope.Source) != query.SourceId.HasValue ||
            (query.Scope == LibraryPickScope.Inspect) != query.TitleId.HasValue)
            return Error.Validation("Libraries.InvalidFilter", "Choose a valid selection and page size.");

        var result = await DestinationAsync(query.LibraryId, query.IsCollection, ct);
        if (result.IsError)
            return result.Errors;
        var destination = result.Value;
        var config = destination.Library?.Configuration;
        string fingerprint = KeysetCursor.Fingerprint("library.picks.v2", query.IsCollection, query.LibraryId, query.Scope,
            query.SystemId, query.Genre, query.Query, query.LocalFilesOnly, query.RuleKey, query.SourceId, query.TitleId);
        var cursor = KeysetCursor.Decode<BrowsePosition>(query.Cursor, fingerprint,
            p => p.Id > 0 && p.Observation is { Length: 32 });
        if (cursor.IsError)
            return cursor.Errors;

        var versions = await BrowseVersionsAsync(ct);
        string observation = destination.Observation(versions);
        var picked = destination.Picked;
        var excluded = destination.Blocked;
        var automatic = destination.Automatic;
        var skipped = destination.Rules.Skipped.ToArray();
        var titles = FilteredTitles(query.Query, query.SystemId, query.Genre, query.LocalFilesOnly);
        var available = titles.Where(t => !picked.Contains(t.Id) && !excluded.Contains(t.Id));
        SelectionIndex? index = null;
        if (query.Scope >= LibraryPickScope.Selected)
        {
            var selection = await IndexSelectionAsync(query, destination, ct);
            if (selection.IsError)
                return selection.Errors;
            index = selection.Value;
            var scope = index.ScopeIds;
            titles = index.ScopeQuery is { } scoped
                ? titles.Where(t => scoped.Contains(t.Id))
                : titles.Where(t => scope.Contains(t.Id));
        }
        titles = query.Scope switch
        {
            LibraryPickScope.Available => available,
            LibraryPickScope.Automatic => titles.Where(t => automatic.Contains(t.Id)),
            LibraryPickScope.Skipped => titles.Where(t => skipped.Contains(t.Id)),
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
                t.Genre,
                t.ReleaseDate,
                t.HasLocalPayload,
                Tracked = context.TrackedTitles.Any(s => s.TitleId == t.Id),
                Live = !query.IsCollection && context.MaterializedLibraryTitles.Any(m => m.LibraryId == query.LibraryId && m.TitleId == t.Id && m.IsOwned)
            }).ToDictionaryAsync(t => t.Id, ct);
        var systems = await new SystemSummaryReader(context).ReadAsync(details.Values.Select(t => t.PlatformId)
            .Concat(destination.Rules.Filters.Select(f => f.PlatformId).OfType<int>()), ct);
        var artwork = await new ArtworkReader(context).ResolveAsync(ids, ct);
        var picks = picked.ToHashSet();
        var exclusions = destination.Excluded.ToHashSet();
        var following = automatic.ToHashSet();
        var reasons = index is null || ids.Length == 0 ? null :
            await ExplainPageAsync(query, destination, index.Plan, ids, details[ids[0]].Genre, ct);
        var page = new Page<LibraryPickGame>
        {
            Items = ids.Select(id =>
            {
                var t = details[id];
                var cover = artwork[id].Select(ArtworkContractMapping.ToContract).FirstOrDefault(a => a.Role == "Poster");
                return new LibraryPickGame(IdCoder.Encode(id), t.Name, systems[t.PlatformId].ToContract(), t.ReleaseDate,
                    cover?.Url, t.HasLocalPayload, t.Tracked, t.Live, picks.Contains(id), exclusions.Contains(id),
                    following.Contains(id), destination.Rules.Skipped.Contains(id), reasons?.GetValueOrDefault(id));
            }).ToArray(),
            HasNextPage = more,
            NextCursor = more ? KeysetCursor.Encode(new BrowsePosition(ids[^1], observation), fingerprint) : null
        };
        var rules = destination.Matches.Select(pair => new SavedGameRule(destination.RuleKey(pair.Key),
            pair.Key.PlatformId is int platformId ? systems[platformId].ToContract() : null, pair.Key.Genre,
            pair.Key.LocalFilesOnly, index is not null ? pair.Value.Length :
            pair.Value.Count(id => !destination.Rules.Skipped.Contains(id) && !exclusions.Contains(id)))).ToArray();
        var current = destination.CurrentMatches();
        var refresh = destination.Behavior == "Smart"
            ? await SmartCollectionState.Read(context).SingleOrDefaultAsync(r => r.Id == query.LibraryId, ct) : null;
        return new LibraryPickPage(destination.Name, destination.Revision,
            config is null ? LibraryTitleSelectionMode.IncludeOnly : (LibraryTitleSelectionMode)config.TitleSelectionMode,
            config?.IncludeUntrackedTitles ?? true, config?.ShowMissingGames ?? true,
            picked.Length, page, count, remaining, matchKey, rules, automatic.Length, skipped.Length,
            query.IsCollection ? current.Count(id => !picks.Contains(id)) : 0,
            query.IsCollection ? following.Count(id => !current.Contains(id)) : 0, index?.Summary, destination.Behavior,
            refresh?.Label, refresh?.LastChecked);
    }
}
