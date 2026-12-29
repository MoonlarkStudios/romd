using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

/// <summary>
/// Keeps LibraryCollections as the effective layout for all readers. The caller holds the
/// library graph lock and commits the entire branch together. No game access changes here.
/// </summary>
internal sealed class LibraryShelfInheritance(RomdDbContext context)
{
    private readonly record struct Shelf(int Id, bool Featured, bool Inherited);

    internal async Task<ErrorOr<Success>> ReconcileAsync(int libraryId,
        IReadOnlyList<(int CollectionId, bool IsFeatured)>? requested, CancellationToken ct)
    {
        var root = await context.Libraries.AsTracking().SingleOrDefaultAsync(l => l.Id == libraryId, ct);
        if (root is null)
            return LibraryErrors.NotFound();

        var parent = root.SourceLibraryId is int sourceId && Inherits(root)
            ? await context.LibraryCollections.Where(a => a.LibraryId == sourceId)
                .OrderBy(a => a.SortOrder).ThenBy(a => a.CollectionId)
                .Select(a => new Shelf(a.CollectionId, a.IsFeatured, true)).ToArrayAsync(ct)
            : [];
        var pending = new Queue<(LibraryEntity Library, Shelf[] Source)>();
        pending.Enqueue((root, parent));
        var visited = new HashSet<int>();
        while (pending.TryDequeue(out var step))
        {
            var (library, source) = step;
            if (!visited.Add(library.Id))
                return LibraryErrors.SourceUnavailable();

            var rows = await context.LibraryCollections.AsTracking().Where(a => a.LibraryId == library.Id)
                .OrderBy(a => a.SortOrder).ThenBy(a => a.CollectionId).ToListAsync(ct);
            var current = rows.Select(a => new Shelf(a.CollectionId, a.IsFeatured, a.IsInherited)).ToArray();
            Shelf[] layout;
            if (library.Id == libraryId && requested is not null)
            {
                layout = Customize(library, current, source, requested);
            }
            else
            {
                if (library.Id == libraryId)
                {
                    // A different parent or an opt-in change starts a fresh inheritance relationship.
                    library.HasCustomShelfOrder = false;
                    library.HiddenInheritedCollectionIds = [];
                }
                layout = Inherit(library, current, source);
            }

            if (layout.Length > 500)
                return Error.Validation("Libraries.InvalidAttachments",
                    "This change would give a library more than 500 collections. Remove a collection first.");
            if (layout.SequenceEqual(current))
                continue;
            Apply(library.Id, rows, layout);

            var children = await context.Libraries.AsTracking().Where(l => l.SourceLibraryId == library.Id)
                .OrderBy(l => l.Id).ToListAsync(ct);
            foreach (var child in children.Where(Inherits))
                pending.Enqueue((child, layout));
        }

        return Result.Success;
    }

    private static bool Inherits(LibraryEntity library) =>
        LibraryEntity.DeserializeConfig(library.ConfigurationJson).InheritCollections;

    private static Shelf[] Customize(LibraryEntity library, Shelf[] current, Shelf[] source,
        IReadOnlyList<(int CollectionId, bool IsFeatured)> requested)
    {
        var inherited = source.Select(s => s.Id).Except(current.Where(s => !s.Inherited).Select(s => s.Id)).ToHashSet();
        var next = requested.Select(item => new Shelf(item.CollectionId, item.IsFeatured, inherited.Contains(item.CollectionId))).ToArray();
        if (library.SourceLibraryId.HasValue && Inherits(library))
        {
            var visible = next.Select(s => s.Id).ToHashSet();
            library.HiddenInheritedCollectionIds = library.HiddenInheritedCollectionIds.Union(inherited)
                .Where(id => !visible.Contains(id)).Order().ToArray();
            // A simple hide keeps the source ordering. A local rearrangement or feature
            // change pins the existing layout and new inherited shelves append to it.
            if (!current.Where(s => visible.Contains(s.Id)).SequenceEqual(next))
                library.HasCustomShelfOrder = true;
        }
        return next;
    }

    private static Shelf[] Inherit(LibraryEntity library, Shelf[] current, Shelf[] source)
    {
        var localIds = current.Where(s => !s.Inherited).Select(s => s.Id).ToHashSet();
        var inherited = source.Where(s => !localIds.Contains(s.Id) && !library.HiddenInheritedCollectionIds.Contains(s.Id))
            .Select(s => s with { Inherited = true }).ToArray();
        if (!library.HasCustomShelfOrder)
            return [.. inherited, .. current.Where(s => !s.Inherited)];

        var available = inherited.Select(s => s.Id).ToHashSet();
        var existing = current.Select(s => s.Id).ToHashSet();
        return [.. current.Where(s => !s.Inherited || available.Contains(s.Id)),
            .. inherited.Where(s => !existing.Contains(s.Id))];
    }

    private void Apply(int libraryId, List<LibraryCollectionEntity> rows, Shelf[] layout)
    {
        var remaining = rows.ToDictionary(a => a.CollectionId);
        for (int index = 0; index < layout.Length; index++)
        {
            var shelf = layout[index];
            if (!remaining.Remove(shelf.Id, out var row))
            {
                row = new LibraryCollectionEntity { LibraryId = libraryId, CollectionId = shelf.Id };
                context.LibraryCollections.Add(row);
            }
            row.SortOrder = index;
            row.IsFeatured = shelf.Featured;
            row.IsInherited = shelf.Inherited;
        }
        context.LibraryCollections.RemoveRange(remaining.Values);
    }
}
