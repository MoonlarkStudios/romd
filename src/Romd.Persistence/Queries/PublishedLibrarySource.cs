using Romd.Domain.Libraries;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Queries;

/// <summary>Title membership only. A child evaluates its own releases, tracking and content policy.</summary>
internal static class PublishedLibrarySource
{
    public static IQueryable<LibraryEntity> PublishedLibraries(this RomdDbContext context) =>
        context.Libraries.Where(library => library.LastMaterializedAt != null && library.ConfigurationState == "Valid");

    public static IQueryable<int> PublishedTitleIds(this RomdDbContext context, int? sourceId) =>
        from title in context.MaterializedLibraryTitles
        join library in context.PublishedLibraries() on title.LibraryId equals library.Id
        where library.Id == sourceId && title.IsVisible
        select title.TitleId;

    public static int[] SourceAdditions(this LibraryConfiguration config) =>
        config.SourceLibraryId.HasValue && config.TitleSelectionMode == LibraryTitleSelectionMode.Rules
            ? config.IncludeTitleIds.ToArray() : [];
}
