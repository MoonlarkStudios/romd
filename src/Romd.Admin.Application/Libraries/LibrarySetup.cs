using ErrorOr;
using Romd.Domain.Libraries;

namespace Romd.Admin.Application.Libraries;

public sealed record LibraryShelf(int CollectionId, bool IsFeatured);

/// <summary>Setup edits sources and limits without transferring or replacing individual choices.</summary>
public static class LibrarySetup
{
    public static ErrorOr<LibraryConfiguration> Resolve(Library library, LibraryConfiguration proposal)
    {
        if (!library.HasValidConfiguration)
            return LibraryErrors.InvalidConfiguration();
        var saved = library.Configuration;
        if (proposal.TitleSelectionMode != saved.TitleSelectionMode ||
            proposal.IncludeTitleIds.Count != 0 || proposal.ExcludeTitleIds.Count != 0)
            return LibraryErrors.InvalidConfiguration();

        return proposal with
        {
            IncludeTitleIds = saved.IncludeTitleIds,
            ExcludeTitleIds = saved.ExcludeTitleIds,
            CatalogRules = saved.CatalogRules
        };
    }
}
