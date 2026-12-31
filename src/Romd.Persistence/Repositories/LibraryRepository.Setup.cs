using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryRepository
{
    public async Task<IReadOnlyList<LibraryShelf>?> GetSetupShelvesAsync(int libraryId, Guid revision, CancellationToken ct)
    {
        // Check the validator in the same statement as the layout, including an empty layout.
        var result = await context.Libraries.AsNoTracking().AsSingleQuery()
            .Where(l => l.Id == libraryId && l.MaterializationRevision == revision)
            .Select(l => new
            {
                Shelves = context.LibraryCollections.Where(s => s.LibraryId == l.Id)
                    .OrderBy(s => s.SortOrder).ThenBy(s => s.CollectionId)
                    .Select(s => new LibraryShelf(s.CollectionId, s.IsFeatured)).ToList()
            }).SingleOrDefaultAsync(ct);
        return result?.Shelves;
    }

    public async Task<ErrorOr<Success>> SetSetupShelvesAsync(int libraryId, IReadOnlyList<LibraryShelf> shelves, CancellationToken ct)
    {
        if (shelves.Count > 500 || shelves.Select(s => s.CollectionId).Distinct().Count() != shelves.Count)
            return Error.Validation("Libraries.InvalidAttachments", "Choose each collection once, up to 500 collections.");
        var ids = shelves.Select(s => s.CollectionId).ToArray();
        if (await context.Collections.CountAsync(c => ids.Contains(c.Id), ct) != ids.Length)
            return Error.Validation("Libraries.CollectionNotFound", "One or more collections no longer exist.");

        // Local layout and sources are one draft. Dynamic shelf contents are reviewed on publish.
        return await new LibraryShelfInheritance(context).ReconcileAsync(libraryId,
            shelves.Select(s => (s.CollectionId, s.IsFeatured)).ToArray(), ct);
    }
}
