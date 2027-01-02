using ErrorOr;
using Romd.Application.Common.Content;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Libraries.Queries.ListLibraries;

public sealed record ListLibrariesQuery(string? Query = null, string? Cursor = null, int Limit = 50, bool SetupOnly = false) : IQuery<Page<Library>>;

public sealed class ListLibrariesQueryHandler(IReferenceCatalogService referenceCatalog, ILibraryRepository libraryRepository, ILibraryExperienceRepository experienceRepository,
    RomDeliveryPolicy deliveryPolicy)
    : IQueryHandler<ListLibrariesQuery, Page<Library>>
{
    public async Task<ErrorOr<Page<Library>>> HandleAsync(
        ListLibrariesQuery query,
        CancellationToken ct = default)
    {
        var result = await libraryRepository.GetPageAsync(query.Query, query.Cursor, query.Limit, ct);
        if (result.IsError)
            return result.Errors;
        var libraries = result.Value.Items;
        var collections = await experienceRepository.GetCollectionIdsByLibraryAsync(ct, libraries.Select(l => l.Id).ToArray());
        var publishedIds = libraries.Where(library => library.HasValidConfiguration && library.LastMaterializedAt.HasValue)
            .Select(library => library.Id).ToHashSet();
        var gameCounts = publishedIds.Count > 0
            ? await experienceRepository.GetPublishedGameCountsAsync(publishedIds.ToArray(), ct)
            : null;
        var systemKeys = await referenceCatalog.GetSystemKeysAsync(ct);
        return new Page<Library>
        {
            Items = libraries.Select(library => library.ToContract(systemKeys, deliveryPolicy,
                publishedIds.Contains(library.Id) ? gameCounts!.GetValueOrDefault(library.Id) : null, query.SetupOnly) with
            {
                CollectionIds = collections.GetValueOrDefault(library.Id) ?? []
            }).ToArray(),
            NextCursor = result.Value.NextCursor,
            HasNextPage = result.Value.HasNextPage
        };
    }
}
