using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Curation.Queries.CaptureCatalogGames;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Application.Common.Security;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Libraries;
using LibraryConfiguration = Romd.Domain.Libraries.LibraryConfiguration;

namespace Romd.Admin.Application.Curation.Queries.PreviewGameSelection;

public sealed record SelectionFilter(string MatchKey, string? Query, int? SystemId, string? Genre, bool LocalFilesOnly, bool KeepUpdated);

public sealed record RuleGroupInput(string? Key, CatalogFilter Filter);

public sealed record SourceInput(string Behavior, string? Name, int? CollectionId);

public sealed partial record SelectionInput(Guid ActorId, bool IsCollection, int TargetId, string Revision, SelectionFilter[] Filters,
    int[] Add, int[] Remove, int[] Except, int[] Skip, int[] Restore, int[] Pin, bool Sync, string? StopKey,
    int[] Release, int[] Exclude, int[] ClearExclusion, bool Review, int[] Visible, int? AudienceId, string? Outcome, string? Cursor,
    RuleGroupInput[]? ReplaceGroups, string? Direction, string? Behavior = null, SourceInput? Source = null,
    CatalogSelection? Catalog = null, CatalogFilter? Follow = null)
{
    public static Error Changed() => Error.Conflict("Selection.Changed",
        "The selection or audience changed. Review again before saving.");

    public static async Task<ErrorOr<SelectionInput>> ReadAsync(PreviewGameSelectionRequest request,
        IReferenceCatalogService catalog, Guid actorId, CancellationToken ct)
    {
        var selection = request.Selection;
        if (request.Catalog is { } batch)
            return ReadBatch(request, batch, actorId);

        if (selection is null || !Enum.IsDefined(selection.Target) || !IdCoder.TryDecode(selection.TargetId, out var id) ||
            !Guid.TryParseExact(selection.Revision, "D", out _) || selection.Filters is null or { Count: > 32 } ||
            !Decode(selection.Add, 1000, out var add) || !Decode(selection.Remove, 1000, out var remove) ||
            !Decode(selection.Except, 1000, out var except) || !Decode(request.VisibleIds ?? [], 100, out var visible) ||
            add.Intersect(except).Any() || add.Intersect(remove).Any() ||
            (selection.Target == GameSelectionTarget.Collection && remove.Length > 0) ||
            request.Outcome is { Length: > 100 } || request.Outcome is not null && request.AudienceId is null)
            return Error.Validation("Selection.Invalid", "Check the destination, selected games and exceptions.");

        var edit = selection.Rules ?? new GameRuleEdit([], [], []);
        if (!Decode(edit.Skip, 1000, out var skip) || !Decode(edit.Restore, 1000, out var restore) ||
            !Decode(edit.Pin, 1000, out var pin) || edit.StopKey is not null and not { Length: 32 } ||
            !Decode(edit.Release ?? [], 1000, out var release) || !Decode(edit.Exclude ?? [], 1000, out var exclude) ||
            !Decode(edit.ClearExclusion ?? [], 1000, out var clear) ||
            selection.Target == GameSelectionTarget.Collection && (exclude.Length != 0 || clear.Length != 0) ||
            edit.Sync && selection.Target != GameSelectionTarget.Collection)
            return Error.Validation("Selection.InvalidRules", "Check the changes to saved rules.");

        var choices = new[] { skip, pin, restore, release, exclude, clear, remove, add };
        int distinctTitles = choices.SelectMany(ids => ids).Distinct().Count();
        // A single handpick can explicitly undo the skip and/or exclusion that blocked it.
        bool restoreAndAdd = distinctTitles == 1 && add.Length == 1 && restore.Length + clear.Length > 0 &&
            skip.Length + pin.Length + release.Length + exclude.Length + remove.Length == 0 &&
            selection.Filters.Count == 0 && except.Length == 0 && !edit.Sync && edit.StopKey is null;
        if ((!restoreAndAdd && distinctTitles != choices.Sum(ids => ids.Length)) ||
            (release.Length + exclude.Length + clear.Length > 0 &&
                (selection.Filters.Count > 0 || edit.Sync || edit.StopKey is not null || except.Length > 0)))
            return Error.Validation("Selection.ConflictingChoices", "Choose one action per game and review updates separately.");

        if (edit.Behavior is not null && (selection.Target != GameSelectionTarget.Collection ||
            edit.Behavior is not ("Smart" or "Curated") || edit.StopKey is not null ||
            selection.Filters.Count != 0 || skip.Length + add.Length + restore.Length + release.Length != 0 ||
            edit.Behavior == "Curated" && (edit.ReplaceGroups is { Count: > 0 } || pin.Length + except.Length > 0)))
            return Error.Validation("Selection.InvalidBehavior", "Review a collection behavior switch separately.");

        if (request.Direction is not (null or "Arriving" or "Leaving") ||
            request.Direction is not null && (!request.Review || request.AudienceId is not null ||
                selection.Target != GameSelectionTarget.Collection))
            return Error.Validation("Selection.InvalidDirection", "Choose arrivals or departures in this collection review.");

        RuleGroupInput[]? groups = null;
        if (edit.ReplaceGroups is { } replacement)
        {
            if (selection.Target != GameSelectionTarget.Collection || replacement.Count > CatalogRuleSet.Limit ||
                edit.StopKey is not null || selection.Filters.Count != 0 ||
                add.Length + release.Length + skip.Length + restore.Length != 0)
                return Error.Validation("Selection.InvalidGroups", "Review up to 32 collection rules together, separately from other edits.");
            groups = new RuleGroupInput[replacement.Count];
            var keys = new HashSet<string>(StringComparer.Ordinal);
            var conditions = new HashSet<CatalogFilter>();
            for (int index = 0; index < replacement.Count; index++)
            {
                var group = replacement[index];
                if (group is null || group.Key is not null && (group.Key.Length != 32 || !keys.Add(group.Key)) ||
                    group.SystemKey is { Length: 0 or > 200 } ||
                    group.Genre is not null && (group.Genre.Length > 200 || string.IsNullOrWhiteSpace(group.Genre)))
                    return Error.Validation("Selection.InvalidGroup", "Check the system, genre and saved rule.");
                int? system = group.SystemKey is null ? null : await catalog.ResolveSystemIdAsync(group.SystemKey, ct);
                if (group.SystemKey is not null && system is null)
                    return Error.Validation("Selection.InvalidSystem", "Choose a known system.");
                var condition = new CatalogFilter(system, group.Genre, group.LocalFilesOnly);
                if (!conditions.Add(condition))
                    return Error.Validation("Selection.DuplicateRule", "Two rules have the same conditions. Change or remove one.");
                groups[index] = new RuleGroupInput(group.Key, condition);
            }
        }

        int? audience = null;
        if (request.AudienceId is not null)
        {
            if (!IdCoder.TryDecode(request.AudienceId, out var audienceId))
                return Error.Validation("Selection.InvalidAudience", "Choose an audience in this review.");
            audience = audienceId;
        }

        var filters = new List<SelectionFilter>();
        foreach (var f in selection.Filters)
        {
            if (f is null || f.MatchKey is not { Length: 32 } || f.Query is { Length: > 200 } ||
                f.Genre is { Length: 0 or > 200 } || f.SystemKey is { Length: 0 or > 200 })
                return Error.Validation("Selection.InvalidFilter", "Choose a valid catalog filter.");
            if (f.KeepUpdated && (!string.IsNullOrWhiteSpace(f.Query) || f.Genre is not null && string.IsNullOrWhiteSpace(f.Genre)))
                return Error.Validation("Selection.Search", "Clear title search before creating a rule.");
            int? system = f.SystemKey is null ? null : await catalog.ResolveSystemIdAsync(f.SystemKey, ct);
            if (f.SystemKey is not null && system is null)
                return Error.Validation("Selection.InvalidSystem", "Choose a known system.");
            filters.Add(new(f.MatchKey, f.Query, system, f.Genre, f.LocalFilesOnly, f.KeepUpdated));
        }
        if (selection.Target == GameSelectionTarget.Library && selection.Source is null && filters.Any(f => f.KeepUpdated))
            return Error.Validation("Selection.CollectionRequired", "Create or choose a collection to keep a filter updated.");
        SourceInput? source = null;
        if (selection.Source is { } requested)
        {
            if (selection.Target != GameSelectionTarget.Library || requested.Behavior is not ("Smart" or "Curated") ||
                !filters.Any(f => f.KeepUpdated) || (requested.CollectionId is null) == (requested.Name is null) ||
                selection.Rules is not null)
                return Error.Validation("Selection.InvalidSource", "Choose a collection for the filters you want to keep updated.");
            if (requested.CollectionId is { } existing)
            {
                if (!IdCoder.TryDecode(existing, out int collectionId))
                    return Error.Validation("Selection.InvalidSource", "Choose an existing collection.");
                source = new(requested.Behavior, null, collectionId);
            }
            else
            {
                if (CollectionInputValidation.DetailsError(requested.Name, null) is { } invalid)
                    return invalid;
                source = new(requested.Behavior, requested.Name!.Trim(), null);
            }
        }
        return new SelectionInput(actorId, selection.Target == GameSelectionTarget.Collection, id, selection.Revision,
            filters.ToArray(), add, remove, except, skip, restore, pin, edit.Behavior != "Curated" && (edit.Sync || groups is not null || edit.Behavior == "Smart"), edit.StopKey,
            release, exclude, clear, request.Review, visible, audience, request.Outcome, request.Cursor, groups, request.Direction, edit.Behavior, source);
    }
}

public sealed record SelectionWrite(int[] Add, int[] Remove, int[] Automatic, int[] Pin, CatalogRuleSet Rules,
    int[] Release, int[] Exclude, int[] ClearExclusion, string? Behavior = null, string? SmartObservation = null)
{
    public LibraryConfiguration Apply(LibraryConfiguration saved) => saved with
    {
        CatalogRules = Rules,
        ExcludeTitleIds = [.. saved.ExcludeTitleIds.Except(ClearExclusion), .. Exclude],
        IncludeTitleIds = [.. saved.IncludeTitleIds.Except(Remove).Except(Release).Except(Exclude), .. Add.Except(Automatic), .. Pin]
    };
}

public sealed record SourcePlan(LibrarySourcePreview Preview, int[] Members, CatalogRuleSet Rules, string? Observation);

public sealed record SelectionPlan(GameSelectionPreview Preview, SelectionWrite Write, SourcePlan? Source = null);

public sealed record PreviewGameSelectionQuery(PreviewGameSelectionRequest Request) : IQuery<GameSelectionPreview>;

public sealed class PreviewGameSelectionQueryHandler(ILibraryBrowser browser, IReferenceCatalogService catalog,
    IAuditContext audit, CatalogCaptureService captures, IReadSnapshotTransactionFactory snapshots, ILogger<PreviewGameSelectionQueryHandler> logger)
    : IQueryHandler<PreviewGameSelectionQuery, GameSelectionPreview>
{
    public async Task<ErrorOr<GameSelectionPreview>> HandleAsync(PreviewGameSelectionQuery query, CancellationToken ct = default)
    {
        var input = await SelectionInput.ReadAsync(query.Request, catalog, audit.ActorId, ct);
        if (input.IsError)
            return input.Errors;
        var result = await snapshots.ExecuteReadSnapshotAsync(token => input.Value.PlanAsync(browser, captures, token), logger, ct);
        return result.IsError ? result.Errors : result.Value.Preview;
    }
}
