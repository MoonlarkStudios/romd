using ErrorOr;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Curation.Queries.CaptureCatalogGames;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Curation.Queries.PreviewGameSelection;

public sealed partial record SelectionInput
{
    public bool LockLiveSelection { get; init; }

    private static bool Decode(IReadOnlyList<string>? keys, int max, out int[] ids)
    {
        ids = [];
        if (keys is null || keys.Count > max)
            return false;
        ids = new int[keys.Count];
        for (int i = 0; i < keys.Count; i++)
            if (!IdCoder.TryDecode(keys[i], out ids[i]))
                return false;
        return ids.Distinct().Count() == keys.Count;
    }

    private static ErrorOr<SelectionInput> ReadBatch(PreviewGameSelectionRequest request, CatalogSelection batch, Guid actor)
    {
        int id = 0, audience = 0;
        if (batch.Live is { } live && (batch.Target != GameSelectionTarget.Collection ||
            !IdCoder.TryDecode(live.LibraryId, out _) || !Guid.TryParseExact(live.Version, "N", out _) ||
            batch.Scope is not null || batch.MatchKey is not null || batch.Handpicks is not null ||
            batch.Titles is not { Count: 0 } || batch.Create is { KeepUpdated: true, Behavior: not "Smart" }))
            return Error.Validation("Selection.InvalidLive", "Choose a collection and one current Live selection.");
        bool collection = batch.Target == GameSelectionTarget.Collection;
        if (batch.Target == GameSelectionTarget.Library && batch.Scope is not null)
            return Error.Validation("Selection.CollectionRequired", "Add all matching games to a collection. Choose individual games for a library exception.");
        if (batch.Handpicks is { Replace: true })
            return Error.Validation("Selection.CannotReplace", "Copy games into a collection without removing this library’s exceptions.");
        if (request.Selection is not null || !request.Review || request.Direction is not null || request.VisibleIds is not null ||
            !Enum.IsDefined(batch.Target) || !Decode(batch.Titles, 1000, out var titles) || !Decode(batch.Except, 1000, out var except) ||
            (batch.Scope is null ? batch.MatchKey is not null || batch.Handpicks is null && batch.Live is null && titles.Length == 0 : batch.MatchKey is not { Length: 32 } || titles.Length > 0) ||
            (batch.Create is null ? !IdCoder.TryDecode(batch.TargetId, out id) : !collection || batch.TargetId is not null) ||
            request.Outcome is { Length: > 100 } || request.Outcome is not null && request.AudienceId is null ||
            request.AudienceId is not null && !IdCoder.TryDecode(request.AudienceId, out audience))
            return Error.Validation("Selection.InvalidBatch", "Check the destination, selected games and exceptions.");

        if (batch.Handpicks is { } picks &&
            (batch.Create is not { Behavior: "Curated", KeepUpdated: false } || batch.Scope is not null ||
                !IdCoder.TryDecode(picks.LibraryId, out id) || !Guid.TryParseExact(picks.Version, "D", out _)))
            return Error.Validation("Selection.InvalidHandpicks", "Choose a current library and a new Curated collection.");

        if (batch.Create is { } create)
        {
            if (CollectionInputValidation.DetailsError(create.Name, null) is { } invalid)
                return invalid;
            if (create.RequestId == Guid.Empty || create.Behavior is not ("Smart" or "Curated") ||
                create.KeepUpdated && batch.Scope is null && batch.Live is null || !create.KeepUpdated && create.Behavior == "Smart")
                return Error.Validation("Selection.InvalidCollection", "Choose a supported filter to keep the collection updated.");
        }
        return new SelectionInput(actor, collection, id, batch.Create?.RequestId.ToString() ?? string.Empty,
            [], titles, [], except, [], [], [], batch.Create?.Behavior == "Smart", null, [], [], [], true, [],
            request.AudienceId is null ? null : audience, request.Outcome, request.Cursor, null, null, Catalog: batch);
    }

    // Always resolve after the read snapshot or write locks, never from the visible Catalog page.
    public async Task<ErrorOr<SelectionPlan>> PlanAsync(ILibraryBrowser browser, CatalogCaptureService captures, CancellationToken ct)
    {
        if (Catalog?.Scope is not { } scope)
            return await browser.PlanSelectionAsync(this, ct);

        var result = await captures.CaptureAsync(scope, ActorId, ct);
        if (result.IsError)
            return result.Errors;
        var captured = result.Value;
        if (captured.Capture.MatchKey != Catalog.MatchKey)
            return Error.Conflict("Selection.FilterChanged", "Catalog matches changed. Check all matches again.");
        bool follow = Catalog.Create?.KeepUpdated == true;
        if (follow && captured.Rule is null)
            return Error.Validation("Selection.UnsupportedRule", captured.Capture.Reason ?? "This filter can only be added once.");
        return await browser.PlanSelectionAsync(this with { Add = captured.Ids, Follow = follow ? captured.Rule : null }, ct);
    }
}
