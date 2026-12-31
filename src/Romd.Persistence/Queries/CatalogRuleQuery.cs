using Microsoft.EntityFrameworkCore;
using Romd.Domain.Libraries;
using Romd.Persistence.Entities;
using Romd.Persistence.MetadataProviders;

namespace Romd.Persistence.Queries;

internal static class CatalogRuleQuery
{
    // Keep presented genre (including provisional metadata) consistent across
    // selection, directory suggestions, and the reviewed write.
    internal static IQueryable<TitleEntity> MatchingTitles(this RomdDbContext context, CatalogFilter filter)
    {
        var titles = filter.Genre is null ? context.Titles.AsNoTracking() :
            context.PresentedTitles().Where(t => t.Genre == filter.Genre);
        if (filter.PlatformId is int platformId)
            titles = titles.Where(t => t.PlatformId == platformId);
        if (filter.LocalFilesOnly)
            titles = titles.Where(t => t.HasLocalPayload);
        return titles;
    }
}
