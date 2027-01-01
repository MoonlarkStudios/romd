using System.Text.Json;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryDraftEvaluator : ILiveCuration
{
    private static Error MissingView() => Error.NotFound("Libraries.ViewNotFound", "This view is no longer available.");

    public async Task<ErrorOr<Page<SavedLibraryView>>> ViewsAsync(Guid owner, int library, string? cursor, int limit, CancellationToken ct)
    {
        if (limit is < 1 or > 100)
            return LiveCurationInput.Invalid();
        var fingerprint = KeysetCursor.Fingerprint("admin.live.views.v1", owner, library);
        var after = KeysetCursor.Decode<IntegerPosition>(cursor, fingerprint, p => p.IsValid);
        if (after.IsError)
            return after.Errors;
        if (!await context.Libraries.AnyAsync(l => l.Id == library, ct))
            return LibraryErrors.NotFound();

        int start = after.Value?.Id ?? 0;
        var views = await context.LibraryViews.Where(v => v.UserId == owner && v.LibraryId == library && v.Id > start)
            .OrderBy(v => v.Id).Take(limit + 1).ToListAsync(ct);
        bool more = views.Count > limit;
        if (more)
            views.RemoveAt(limit);
        return new Page<SavedLibraryView>
        {
            Items = await DescribeViewsAsync(library, views, ct),
            HasNextPage = more,
            NextCursor = more ? KeysetCursor.Encode(new IntegerPosition(views[^1].Id), fingerprint) : null
        };
    }

    public async Task<ErrorOr<SavedLibraryView>> GetViewAsync(Guid owner, int id, CancellationToken ct)
    {
        var view = await context.LibraryViews.SingleOrDefaultAsync(v => v.Id == id && v.UserId == owner, ct);
        if (view is null)
            return MissingView();
        return (await DescribeViewsAsync(view.LibraryId, [view], ct))[0];
    }

    private static LibraryViewDefinition? ParseView(string json)
    {
        try
        {
            var input = JsonSerializer.Deserialize<LibraryViewDefinition>(json);
            return LiveCurationInput.Valid(input) ? input : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private async Task<SavedLibraryView[]> DescribeViewsAsync(int library, List<LibraryViewEntity> views, CancellationToken ct)
    {
        var definitions = views.Select(v => ParseView(v.Definition)).ToArray();
        var keys = definitions.Select(v => v?.SystemKey).OfType<string>().Distinct().ToArray();
        var ids = definitions.Select(v => v?.CollectionId).OfType<string>()
            .Select(id => IdCoder.TryDecode(id, out var value) ? value : 0).Distinct().ToArray();
        HashSet<string?> systems = keys.Length == 0 ? [] : await context.Platforms
            .Where(p => p.Ownership != null && !p.Retired && keys.Contains(p.CanonicalKey!))
            .Select(p => p.CanonicalKey).ToHashSetAsync(ct);
        HashSet<int> shelves = ids.Length == 0 ? [] : await context.PublishedLibraryShelves
            .Where(s => s.LibraryId == library && ids.Contains(s.CollectionId)).Select(s => s.CollectionId).ToHashSetAsync(ct);
        return views.Select((row, index) =>
        {
            var view = definitions[index];
            string? reason = view is null ? "This view uses an unsupported filter." :
                view.SystemKey is not null && !systems.Contains(view.SystemKey) ? "This system is no longer available." :
                IdCoder.TryDecode(view.CollectionId, out var shelf) && !shelves.Contains(shelf) ? "This shelf is no longer in Live." : null;
            return new SavedLibraryView(IdCoder.Encode(row.Id), IdCoder.Encode(library), row.Name, view, reason, row.Revision);
        }).ToArray();
    }

    public async Task<ErrorOr<SavedLibraryView>> SaveViewStagedAsync(Guid owner, int? library, int? id, string name,
        LibraryViewDefinition? definition, RevisionPrecondition? condition, CancellationToken ct)
    {
        var current = id.HasValue
            ? await context.LibraryViews.SingleOrDefaultAsync(v => v.Id == id && v.UserId == owner, ct)
            : null;
        if (id.HasValue && current is null)
            return MissingView();
        if (current is not null && condition?.IsSatisfiedBy(current.Revision) != true)
            return LiveCurationInput.Changed();
        int target = current?.LibraryId ?? library!.Value;
        if (!await context.Libraries.AnyAsync(l => l.Id == target && l.LastMaterializedAt != null, ct))
            return LibraryErrors.NotFound();

        var row = new LibraryViewEntity
        {
            Id = id ?? 0,
            UserId = owner,
            LibraryId = target,
            Name = name,
            Definition = definition is null ? current!.Definition : JsonSerializer.Serialize(definition),
            Revision = Guid.NewGuid().ToString("N")
        };
        var saved = (await DescribeViewsAsync(target, [row], ct))[0];
        if (definition is not null && saved.RepairReason is not null)
            return Error.Conflict("Libraries.ViewNeedsRepair", saved.RepairReason);

        if (current is null)
        {
            var result = await context.Database.SqlQuery<int>($"""
                INSERT INTO romd."LibraryViews" ("UserId", "LibraryId", "Name", "Definition", "Revision")
                VALUES ({owner}, {target}, {name}, {row.Definition}::jsonb, {row.Revision}) RETURNING "Id" AS "Value"
                """).ToListAsync(ct);
            return saved with { Id = IdCoder.Encode(result.Single()) };
        }

        int updated = await context.LibraryViews.Where(v => v.Id == id && v.UserId == owner && v.Revision == current.Revision)
            .ExecuteUpdateAsync(update => update.SetProperty(v => v.Name, name).SetProperty(v => v.Definition, row.Definition)
                .SetProperty(v => v.Revision, row.Revision), ct);
        if (updated == 0)
            return LiveCurationInput.Changed();
        return saved;
    }

    public async Task<ErrorOr<Success>> DeleteViewStagedAsync(Guid owner, int id, RevisionPrecondition condition, CancellationToken ct)
    {
        var views = context.LibraryViews.Where(v => v.UserId == owner && v.Id == id);
        string? revision = await views.Select(v => v.Revision).SingleOrDefaultAsync(ct);
        if (revision is null)
            return MissingView();
        if (!condition.IsSatisfiedBy(revision) || await views.Where(v => v.Revision == revision).ExecuteDeleteAsync(ct) == 0)
            return LiveCurationInput.Changed();
        return Result.Success;
    }
}
