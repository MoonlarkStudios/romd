using Microsoft.EntityFrameworkCore;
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

    // Keep nonmembers in a review batch so the projection can explain removals. A Rules
    // addition can be eligible outside the source, but it must never count as a member.
    public static async Task<IReadOnlyList<TitleCandidates>> WithSourceMembershipAsync(this RomdDbContext context,
        IReadOnlyList<TitleCandidates> candidates, int? sourceId, CancellationToken ct)
    {
        if (sourceId is null || candidates.Count == 0)
            return candidates;

        var ids = candidates.Select(candidate => candidate.TitleId).ToArray();
        var members = await context.PublishedTitleIds(sourceId).Where(id => ids.Contains(id)).ToHashSetAsync(ct);
        return candidates.Select(candidate => candidate with
        {
            PublishedSourceId = members.Contains(candidate.TitleId) ? sourceId : null
        }).ToArray();
    }
}
