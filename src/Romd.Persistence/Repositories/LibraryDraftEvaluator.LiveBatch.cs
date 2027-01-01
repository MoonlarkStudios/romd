using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Libraries;
using Romd.Persistence.Queries;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator
{
    private sealed record LiveBatch(SelectionInput Input, HashSet<int> Extra, HashSet<int> Excluded);

    public async Task<bool> ConsumeStagedAsync(Guid owner, string version, CancellationToken ct)
    {
        var now = clock.GetUtcNow();
        return await context.LiveSelections.Where(s => s.UserId == owner && s.Revision == version && s.ExpiresAt > now)
            .ExecuteDeleteAsync(ct) == 1;
    }

    private async Task<ErrorOr<LiveBatch>> ResolveLiveBatchAsync(SelectionInput input, LiveSelectionSource source, CancellationToken ct)
    {
        if (input.LockLiveSelection)
            await LockLiveOwnerAsync(input.ActorId, ct);

        var now = clock.GetUtcNow();
        var active = await context.LiveSelections.SingleOrDefaultAsync(s =>
            s.UserId == input.ActorId && s.Revision == source.Version && s.ExpiresAt > now, ct);
        if (active is null || IdCoder.Encode(active.LibraryId) != source.LibraryId)
            return Error.Conflict("Selection.LiveChanged", "The Live selection changed or expired. Return to Games and check your picks.");

        var scope = await BrowseScopeAsync(new(active.LibraryId), ct);
        if (scope.IsError || scope.Value.PublishedAt is null || active.Generation != scope.Value.Generation)
            return LiveCurationInput.Expired();

        var items = await context.LiveSelectionItems.Where(i => i.UserId == input.ActorId)
            .OrderBy(i => i.Position).Select(i => new { i.TitleId, i.Excluded }).ToListAsync(ct);
        var selected = items.Where(i => !i.Excluded).Select(i => i.TitleId).ToArray();
        if (selected.Length == 0 || await context.MaterializedLibraryTitles.CountAsync(t =>
                t.LibraryId == active.LibraryId && t.IsOwned && selected.Contains(t.TitleId), ct) != selected.Length)
            return SelectionInput.Changed();

        if (!input.Sync)
            return new LiveBatch(input with { Add = selected }, [], []);

        // Only an original, complete, transferable all-match selection can become a rule.
        // Derive the predicate from the server capture, never from current search controls.
        var origin = LiveOrigin.Read(active);
        if (origin.RuleUnavailable is { } reason)
            return Error.Validation("Selection.UnsupportedRule", reason);

        var rule = new CatalogFilter(origin.SystemId, origin.Filters!.Genre, false);
        var matches = await context.MatchingTitles(rule).Select(t => t.Id).OrderBy(id => id).ToArrayAsync(ct);
        var original = items.Select(i => i.TitleId).ToHashSet();
        var excluded = items.Where(i => i.Excluded).Select(i => i.TitleId).ToHashSet();
        if (!original.IsSubsetOf(matches) || excluded.Overlaps(input.Except))
            return SelectionInput.Changed();

        var expanded = input with { Add = matches, Follow = rule, Except = [.. excluded.Order(), .. input.Except] };
        return new LiveBatch(expanded, matches.Where(id => !original.Contains(id)).ToHashSet(), excluded);
    }
}
