using System.Text.Json;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator : ILiveCuration
{
    private sealed record LiveOrigin(LiveSelectionDefinition? Filters, int? SystemId, bool All)
    {
        public string? RuleUnavailable => !All || Filters is null
            ? "Choose Select all matches to make a Dynamic collection."
            : Filters.CollectionId is not null || Filters.Coverage != LibraryCoverage.All
                ? "Shelf filters belong to this library. Clear them and select all matches to use a Dynamic rule."
                : Filters.Completeness != LibraryCompleteness.All || !string.IsNullOrWhiteSpace(Filters.Query)
                    ? "Clear search and availability, then select all matches to follow a system or genre."
                    : null;

        public CatalogSelectionScope? Rule => RuleUnavailable is null
            ? new CatalogSelectionScope(SystemKey: Filters!.SystemKey, Genre: Filters.Genre) : null;

        public static LiveOrigin Read(LiveSelectionEntity selection) =>
            JsonSerializer.Deserialize<LiveOrigin>(selection.Definition) ?? new(null, null, false);
    }

    private const string EmptyRevision = "empty";

    public async Task<ErrorOr<LiveSelectionPage>> InspectAsync(Guid owner, LiveSelectionRead read, CancellationToken ct)
    {
        if (read.Limit is < 1 or > 48 || read.PageIds.Length > 48 || !Enum.IsDefined(read.Section))
            return LiveCurationInput.Invalid();
        var filters = read.Filters;
        var scope = await BrowseScopeAsync(filters, ct);
        if (scope.IsError)
            return scope.Errors;

        var now = clock.GetUtcNow();
        var active = await context.LiveSelections.SingleOrDefaultAsync(s => s.UserId == owner && s.ExpiresAt > now, ct);
        string revision = active?.Revision ?? EmptyRevision;
        var fingerprint = KeysetCursor.Fingerprint("admin.live.selection.v1", owner, revision, scope.Value.Observation, read.Section);
        var cursor = KeysetCursor.Decode<IntegerPosition>(read.Cursor, fingerprint, p => p.IsValid);
        if (cursor.IsError)
            return cursor.Errors;
        if (active is null)
            return new LiveSelectionPage(revision, null, null, null, 0, 0, 0, 0, false, scope.Value.Observation, [],
                new Page<LiveSelectionGame> { Items = [], HasNextPage = false });

        var items = context.LiveSelectionItems.Where(i => i.UserId == owner);
        var selected = items.Where(i => !i.Excluded);
        int count = await selected.CountAsync(ct);
        int excluded = await items.CountAsync(i => i.Excluded, ct);
        var library = IdCoder.Encode(active.LibraryId);
        if (active.LibraryId != filters.LibraryId)
        {
            var name = await context.Libraries.Where(l => l.Id == active.LibraryId).Select(l => l.Name).SingleAsync(ct);
            return new LiveSelectionPage(revision, library, name, active.ExpiresAt, count, excluded, 0, 0, false,
                scope.Value.Observation, [], new Page<LiveSelectionGame> { Items = [], HasNextPage = false });
        }

        bool stale = active.Generation != scope.Value.Generation;
        int unavailable = stale ? await selected.CountAsync(i => !context.MaterializedLibraryTitles
            .Any(t => t.LibraryId == active.LibraryId && t.TitleId == i.TitleId && t.IsOwned), ct) : 0;
        var matches = BrowseRows(filters).Select(r => r.Id);
        var outside = selected.Where(i => !matches.Contains(i.TitleId));
        int elsewhere = await outside.CountAsync(ct);
        var checkedIds = await selected.Where(i => read.PageIds.Contains(i.TitleId)).Select(i => i.TitleId).ToListAsync(ct);
        var review = read.Section switch
        {
            LiveSelectionSection.Excluded => items.Where(i => i.Excluded),
            LiveSelectionSection.Outside => outside,
            _ => selected
        };
        int after = cursor.Value?.Id ?? 0;
        var page = await review.Where(i => i.Position > after).OrderBy(i => i.Position)
            .Select(i => new { i.TitleId, i.Position, Matches = matches.Contains(i.TitleId) })
            .Take(read.Limit + 1).ToListAsync(ct);
        bool more = page.Count > read.Limit;
        if (more)
            page.RemoveAt(read.Limit);

        int[] ids = page.Select(i => i.TitleId).ToArray();
        var owned = await context.MaterializedLibraryTitles.Where(t => t.LibraryId == filters.LibraryId && t.IsOwned &&
            ids.Contains(t.TitleId)).Select(t => new { t.TitleId, t.IsPlayable }).ToDictionaryAsync(t => t.TitleId, ct);
        var tracked = await context.TrackedTitles.Where(t => ids.Contains(t.TitleId)).Select(t => t.TitleId).ToHashSetAsync(ct);
        var facts = page.Where(row => owned.ContainsKey(row.TitleId)).Select(row =>
            new TitleFact(row.TitleId, "", row.Position, true, tracked.Contains(row.TitleId), read.Section != LiveSelectionSection.Excluded,
                true, true, owned[row.TitleId].IsPlayable, null, 0)).ToList();
        var details = (await PresentAsync(facts, ct)).ToDictionary(t => t.Id);
        var games = page.Select(row =>
        {
            string id = IdCoder.Encode(row.TitleId);
            var title = details.GetValueOrDefault(id) ?? new LibraryPreviewTitle(id, "No longer in Live", "", null);
            return new LiveSelectionGame(row.Position, title, !row.Matches);
        }).ToArray();
        var origin = LiveOrigin.Read(active);
        return new LiveSelectionPage(revision, library, scope.Value.Name, active.ExpiresAt, count, excluded, elsewhere,
            unavailable, stale, scope.Value.Observation, checkedIds.Select(IdCoder.Encode).ToArray(),
            new Page<LiveSelectionGame>
            {
                Items = games,
                HasNextPage = more,
                NextCursor = more ? KeysetCursor.Encode(new IntegerPosition(page[^1].Position), fingerprint) : null
            }, origin.Rule, origin.RuleUnavailable);
    }

    // Serialize edits and Add to against the same private selection, even when it was empty.
    private Task LockLiveOwnerAsync(Guid owner, CancellationToken ct) =>
        context.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT 1 FROM romd.\"AspNetUsers\" WHERE \"Id\" = {owner} FOR UPDATE", ct);

    public async Task<ErrorOr<LiveSelectionReceipt>> EditStagedAsync(Guid owner, LibraryBrowseFilters filters,
        EditLiveSelectionRequest change, int[] ids, RevisionPrecondition condition, CancellationToken ct)
    {
        await LockLiveOwnerAsync(owner, ct);
        var now = clock.GetUtcNow();
        await context.LiveSelections.Where(s => s.ExpiresAt <= now).ExecuteDeleteAsync(ct);
        var active = await context.LiveSelections.SingleOrDefaultAsync(s => s.UserId == owner, ct);
        if (!condition.IsSatisfiedBy(active?.Revision ?? EmptyRevision))
            return LiveCurationInput.Changed();

        if (change.Action == LiveSelectionAction.Clear)
        {
            if (active?.LibraryId != filters.LibraryId)
                return LiveCurationInput.Invalid();
            await context.LiveSelections.Where(s => s.UserId == owner).ExecuteDeleteAsync(ct);
            return new LiveSelectionReceipt(EmptyRevision);
        }

        var scope = await BrowseScopeAsync(filters, ct);
        if (scope.IsError)
            return scope.Errors;
        if (scope.Value.PublishedAt is null || scope.Value.Observation != change.ObservationId)
            return LiveCurationInput.Expired();
        if (active is not null && !change.Replace &&
            (active.LibraryId != filters.LibraryId || active.Generation != scope.Value.Generation || change.Action == LiveSelectionAction.All))
            return LiveCurationInput.Expired();

        string revision = Guid.NewGuid().ToString("N");
        var expires = now.AddMinutes(30);
        if (active is null || change.Replace)
        {
            if (change.Action is not (LiveSelectionAction.Include or LiveSelectionAction.All or LiveSelectionAction.Range))
                return LiveCurationInput.Invalid();
            if (active is not null)
                await context.LiveSelections.Where(s => s.UserId == owner).ExecuteDeleteAsync(ct);
            var origin = new LiveOrigin(change.Definition, filters.SystemId, change.Action == LiveSelectionAction.All);
            await context.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO romd."LiveSelections" ("UserId", "LibraryId", "Generation", "Definition", "Revision", "ExpiresAt")
                VALUES ({owner}, {filters.LibraryId}, {scope.Value.Generation}, {JsonSerializer.Serialize(origin)}::jsonb,
                        {revision}, {expires.ToUnixTimeMilliseconds()})
                """, ct);
        }
        else
        {
            await context.LiveSelections.Where(s => s.UserId == owner).ExecuteUpdateAsync(update =>
                update.SetProperty(s => s.Revision, revision).SetProperty(s => s.ExpiresAt, expires), ct);
        }

        var items = context.LiveSelectionItems.Where(i => i.UserId == owner);
        var rows = BrowseRows(filters);
        // Rechecking an exception preserves the original rule. Adding new IDs
        // or trimming the selection turns it into an explicit, ordered list.
        var previous = active is not null && !change.Replace ? LiveOrigin.Read(active) : null;
        int? originalSize = previous?.All == true && change.Action is
            LiveSelectionAction.Include or LiveSelectionAction.Range or LiveSelectionAction.KeepMatching
            ? await items.CountAsync(ct) : null;
        switch (change.Action)
        {
            case LiveSelectionAction.Exclude:
            case LiveSelectionAction.Restore:
                bool exclude = change.Action == LiveSelectionAction.Exclude;
                if (await items.Where(i => ids.Contains(i.TitleId)).ExecuteUpdateAsync(update =>
                        update.SetProperty(i => i.Excluded, exclude), ct) != ids.Length)
                    return LiveCurationInput.Invalid();
                break;
            case LiveSelectionAction.KeepMatching:
                await items.Where(i => !rows.Any(r => r.Id == i.TitleId)).ExecuteDeleteAsync(ct);
                break;
            case LiveSelectionAction.Include:
                if (await rows.CountAsync(r => ids.Contains(r.Id), ct) != ids.Length)
                    return LiveCurationInput.Invalid();
                await context.Database.ExecuteSqlInterpolatedAsync($"""
                    INSERT INTO romd."LiveSelectionItems" ("UserId", "TitleId", "Position", "Excluded")
                    SELECT {owner}, id, last.pos + (row_number() OVER (ORDER BY ordinal))::integer, false
                    FROM unnest({ids}) WITH ORDINALITY AS picks(id, ordinal)
                    CROSS JOIN (SELECT COALESCE(MAX("Position"), 0) pos FROM romd."LiveSelectionItems" WHERE "UserId" = {owner}) last
                    WHERE NOT EXISTS (SELECT 1 FROM romd."LiveSelectionItems" WHERE "UserId" = {owner} AND "TitleId" = id)
                    """, ct);
                await items.Where(i => i.Excluded && ids.Contains(i.TitleId))
                    .ExecuteUpdateAsync(update => update.SetProperty(i => i.Excluded, false), ct);
                break;
            case LiveSelectionAction.All:
            case LiveSelectionAction.Range:
                if (ids.Length != 0 && await rows.CountAsync(r => ids.Contains(r.Id), ct) != ids.Length)
                    return LiveCurationInput.Invalid();
                if (await CaptureAsync(owner, rows, change.Definition.Order, ids, ct) == 0)
                    return LiveCurationInput.Invalid();
                break;
            default:
                return LiveCurationInput.Invalid();
        }

        if (originalSize.HasValue && await items.CountAsync(ct) != originalSize)
        {
            string updated = JsonSerializer.Serialize(previous! with { All = false });
            await context.LiveSelections.Where(s => s.UserId == owner).ExecuteUpdateAsync(update =>
                update.SetProperty(s => s.Definition, updated), ct);
        }

        // The write is read-committed. Detect publication, membership and sort changes during capture.
        var check = await BrowseScopeAsync(filters, ct);
        if (check.IsError || check.Value.Generation != scope.Value.Generation)
            return LiveCurationInput.Expired();
        if (!await items.AnyAsync(ct))
        {
            await context.LiveSelections.Where(s => s.UserId == owner).ExecuteDeleteAsync(ct);
            return new LiveSelectionReceipt(EmptyRevision);
        }
        return new LiveSelectionReceipt(revision);
    }

    private async Task<int> CaptureAsync(Guid owner, IQueryable<BrowseRow> rows, LibraryBrowseOrder order, int[] bounds, CancellationToken ct)
    {
        // Embed the same parameterized Live query used by the browser. Only PostgreSQL sees the full set.
        string sort = order switch
        {
            LibraryBrowseOrder.Shelf => """r."Position", r."Id" """,
            LibraryBrowseOrder.System => """r."SystemName", r."Name", r."Id" """,
            _ => """r."Name", r."Id" """
        };
        await using var command = rows.CreateDbCommand();
        command.Transaction = context.Database.CurrentTransaction!.GetDbTransaction();
        command.Parameters.Add(new NpgsqlParameter("romd_owner", owner));
        command.Parameters.Add(new NpgsqlParameter("romd_bounds", bounds));
        command.CommandText = $"""
            WITH ranked AS (
                SELECT r."Id", row_number() OVER (ORDER BY {sort}) AS pos FROM ({command.CommandText}) r
            ), span AS (
                SELECT min(pos) AS start_pos, max(pos) AS end_pos FROM ranked WHERE "Id" = ANY(@romd_bounds)
            ), batch AS (
                SELECT r.* FROM ranked r CROSS JOIN span
                WHERE cardinality(@romd_bounds) = 0 OR r.pos BETWEEN span.start_pos AND span.end_pos
            ), previous AS (
                SELECT * FROM romd."LiveSelectionItems" WHERE "UserId" = @romd_owner
            )
            INSERT INTO romd."LiveSelectionItems" ("UserId", "TitleId", "Position", "Excluded")
            SELECT @romd_owner, b."Id", coalesce(p."Position",
                (SELECT coalesce(max("Position"), 0) FROM previous) +
                (count(*) FILTER (WHERE p."TitleId" IS NULL) OVER (ORDER BY b.pos))::integer), false
            FROM batch b LEFT JOIN previous p ON p."TitleId" = b."Id"
            ON CONFLICT ("UserId", "TitleId") DO UPDATE SET "Excluded" = false
            """;
        return await command.ExecuteNonQueryAsync(ct);
    }
}
