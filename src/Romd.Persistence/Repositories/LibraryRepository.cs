using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Consumer.Application.Libraries;
using Romd.Admin.Application.Libraries;
using Romd.Domain.Libraries;
using Romd.Persistence.MetadataProviders;
using Romd.Persistence.Entities;
using Romd.Persistence.Identity;
using Romd.Persistence.Queries;
using Romd.Domain.Paths;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryRepository(RomdDbContext context) : ILibraryRepository, IConsumerLibraryContextRepository
{
    private static readonly string ValidConfigurationState = LibraryConfigurationState.Valid.ToString();
    private readonly LiveConsumerLibraryQuery _liveConsumerLibrary = new(context);

    public async Task<Library?> GetByIdAsync(int id, CancellationToken ct = default)
    {
        var entity = await context.Libraries
            .Include(l => l.SelectionSources)
            .Include(l => l.Bundles).ThenInclude(link => link.Bundle).ThenInclude(b => b.Members)
            .AsSplitQuery()
            .AsNoTracking()
            .FirstOrDefaultAsync(l => l.Id == id, ct);

        return entity?.ToDomain();
    }

    public async Task<Library?> GetByNameAsync(string name, CancellationToken ct = default)
    {
        var entity = await context.Libraries
            .Include(l => l.SelectionSources)
            .Include(l => l.Bundles).ThenInclude(link => link.Bundle).ThenInclude(b => b.Members)
            .AsSplitQuery()
            .AsNoTracking()
            .FirstOrDefaultAsync(l => l.Name == name, ct);

        return entity?.ToDomain();
    }

    public async Task<Library?> GetDefaultAsync(CancellationToken ct = default)
    {
        var entity = await context.Libraries
            .Include(l => l.SelectionSources)
            .Include(l => l.Bundles).ThenInclude(link => link.Bundle).ThenInclude(b => b.Members)
            .AsSplitQuery()
            .AsNoTracking()
            .FirstOrDefaultAsync(l => l.IsDefault, ct);

        return entity?.ToDomain();
    }

    public async Task<IReadOnlyList<Library>> GetAllAsync(CancellationToken ct = default)
    {
        var entities = await context.Libraries
            .Include(l => l.SelectionSources)
            .Include(l => l.Bundles).ThenInclude(link => link.Bundle).ThenInclude(b => b.Members)
            .AsSplitQuery()
            .AsNoTracking()
            .OrderBy(l => l.Name)
            .ToListAsync(ct);

        return entities.Select(e => e.ToDomain()).ToList();
    }

    public Task AddStagedAsync(Library library, CancellationToken ct = default)
    {
        context.Libraries.Add(LibraryEntity.FromDomain(library));
        return Task.CompletedTask;
    }

    public Task UpdateStagedAsync(Library library, CancellationToken ct = default) =>
        ApplyMutableFieldsAsync(library, ct);

    public async Task<bool> DeleteAsync(int id, CancellationToken ct = default)
    {
        // The foreign key clears assignments. Order that change with conditional account writes.
        await AccountAccessGuard.LockAsync(context, ct);
        int deleted = await context.Libraries
            .Where(l => l.Id == id)
            .ExecuteDeleteAsync(ct);

        return deleted > 0;
    }

    public async Task ClearDefaultAsync(CancellationToken ct = default)
    {
        var now = DateTimeOffset.UtcNow;
        var revision = Guid.NewGuid();

        await context.Libraries
            .Where(l => l.IsDefault)
            .ExecuteUpdateAsync(s => s
                .SetProperty(l => l.IsDefault, false)
                .SetProperty(l => l.MaterializationRevision, revision)
                .SetProperty(l => l.UpdatedAt, l => l.UpdatedAt > now ? l.UpdatedAt : now), ct);
    }

    public async Task<string?> ValidateConfigurationReferencesAsync(
        LibraryConfiguration configuration,
        CancellationToken ct = default,
        int? existingLibraryId = null)
    {
        ArgumentNullException.ThrowIfNull(configuration);

        var validationError = LibraryConfigurationValidator.Validate(configuration);
        if (validationError is not null)
        {
            return validationError;
        }

        if (!await BundlesMatchAsync(context, configuration, ct))
            return "A selected bundle changed. Check its collections again.";

        if (configuration.CollectionInputs().Length > 0 && await FindMissingIdAsync(
                context.Collections.AsNoTracking().Select(c => c.Id), configuration.CollectionInputs(), ct) is not null)
            return "A selected collection no longer exists.";

        if (await FindMissingIdAsync(
                context.Platforms.AsNoTracking().Select(platform => platform.Id),
                configuration.AllowedPlatformIds.Concat(configuration.MatchingPlatformIds)
                    .Concat(configuration.CatalogRules.Filters.Select(f => f.PlatformId).OfType<int>()).Distinct().ToArray(),
                ct) is int missingPlatformId)
        {
            return $"Allowed platform ID {missingPlatformId} does not exist.";
        }

        if (await FindMissingIdAsync(
                context.DatFiles.AsNoTracking().Select(datFile => datFile.Id),
                configuration.ExcludedDatIds,
                ct) is int missingDatId)
        {
            return $"Excluded DAT ID {missingDatId} does not exist.";
        }

        if (await FindMissingIdAsync(
                context.Titles.AsNoTracking().Select(title => title.Id),
                configuration.IncludeTitleIds,
                ct) is int missingIncludedTitleId)
        {
            return $"Included title ID {missingIncludedTitleId} does not exist.";
        }

        if (await FindMissingIdAsync(
                context.Titles.AsNoTracking().Select(title => title.Id),
                configuration.ExcludeTitleIds,
                ct) is int missingExcludedTitleId)
        {
            return $"Excluded title ID {missingExcludedTitleId} does not exist.";
        }

        if (configuration.SelectedDiscSetIds.Count == 0)
            return null;

        // Group decisions can change after a Library saves its choices. Retain those
        // durable references for review; only newly selected sets must be accepted.
        var savedConfiguration = existingLibraryId is { } libraryId
            ? await context.Libraries.Where(x => x.Id == libraryId).Select(x => x.ConfigurationJson).SingleOrDefaultAsync(ct)
            : null;
        var retained = savedConfiguration is null ? [] : LibraryEntity.DeserializeConfig(savedConfiguration).SelectedDiscSetIds;
        if (await FindMissingIdAsync(context.DiscSets.Where(x => x.Decision == "accepted" || retained.Contains(x.Id)).Select(x => x.Id),
                configuration.SelectedDiscSetIds, ct) is int missingSetId)
            return $"Selected disc set ID {missingSetId} is not an accepted or retained set.";
        return null;
    }

    public async Task MarkConfigurationInvalidAsync(int libraryId, string? error, CancellationToken ct = default)
    {
        var now = DateTimeOffset.UtcNow;
        var revision = Guid.NewGuid();
        await context.Libraries
            .Where(l => l.Id == libraryId)
            .ExecuteUpdateAsync(s => s
                .SetProperty(l => l.ConfigurationState, LibraryConfigurationState.Invalid.ToString())
                .SetProperty(l => l.ConfigurationError, error ?? "Library configuration is invalid.")
                .SetProperty(l => l.NeedsMaterialization, false)
                .SetProperty(l => l.ItemCount, 0)
                .SetProperty(l => l.MaterializationRevision, revision)
                .SetProperty(l => l.UpdatedAt, now), ct);
        await InvalidateDerivedLibrariesAsync(libraryId, withdrawn: true, ct);
    }

    public async Task<IReadOnlyList<Library>> GetNeedingMaterializationAsync(CancellationToken ct = default)
    {
        var entities = await context.Libraries
            .Include(l => l.SelectionSources)
            .Include(l => l.Bundles).ThenInclude(link => link.Bundle).ThenInclude(b => b.Members)
            .AsSplitQuery()
            .AsNoTracking()
            .Where(l => l.NeedsMaterialization && l.ConfigurationState == ValidConfigurationState)
            .ToListAsync(ct);

        return entities.Select(e => e.ToDomain()).ToList();
    }

    public async Task<Library?> FlagForRematerializationAsync(int libraryId, CancellationToken ct = default)
    {
        int updated = await FlagPublicationRequestAsync(libraryId, null, ct);
        return updated == 0 ? null : await GetByIdAsync(libraryId, ct);
    }

    public async Task<bool> FlagReviewedPublicationAsync(int libraryId, Guid revision, CancellationToken ct) =>
        await FlagPublicationRequestAsync(libraryId, revision, ct) == 1;

    public Task<ErrorOr<Guid>> ClaimMaterializationRevisionAsync(int libraryId, CancellationToken ct) =>
        LibraryMaterializationClaim.GetRevisionAsync(context, libraryId, ct);

    private async Task<int> FlagPublicationRequestAsync(int libraryId, Guid? reviewedRevision, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Library invalidation requires a caller-owned transaction.");

        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (!await SmartCollectionState.ReadyAsync(context, libraryId, true, ct))
            return 0;
        bool isReviewed = reviewedRevision.HasValue;
        // An accepted review keeps its revision until activation or a real input change.
        var revision = reviewedRevision ?? Guid.NewGuid();
        return await context.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE romd."Libraries"
            SET "NeedsMaterialization" = "NeedsMaterialization" OR {isReviewed},
                "MaterializationRevision" = {revision},
                "UpdatedAt" = GREATEST({now}, "LastMaterializedAt" + 1)
            WHERE "Id" = {libraryId} AND (NOT {isReviewed} OR (
                "MaterializationRevision" = {revision} AND NOT "HasUnclaimedMaterializationUpdates"))
            """, ct);
    }

    public async Task<IReadOnlyList<int>> GetSelectedPlatformIdsAsync(LibraryConfiguration configuration, CancellationToken ct) =>
        await context.Titles.Where(title => context.CollectionItems.Any(item =>
                configuration.IncludedCollections().Contains(item.CollectionId) && item.TitleId == title.Id) ||
                configuration.IncludeTitleIds.Contains(title.Id))
            .Select(title => title.PlatformId).Distinct().ToArrayAsync(ct);

    public async Task FlagAllForRematerializationAsync(CancellationToken ct = default)
    {
        var now = DateTimeOffset.UtcNow;
        var revision = Guid.NewGuid();
        await context.Libraries
            .ExecuteUpdateAsync(s => s
                .SetProperty(l => l.NeedsMaterialization, true)
                .SetProperty(l => l.MaterializationRevision, revision)
                .SetProperty(l => l.UpdatedAt, now), ct);
    }

    public Task FlagForRematerializationByPlatformAsync(int platformId, CancellationToken ct = default) =>
        MarkPlatformChangedAsync(platformId, revokePublishedAccess: true, ct);

    public Task MarkUpdatesAvailableByPlatformAsync(int platformId, CancellationToken ct = default) =>
        MarkPlatformChangedAsync(platformId, revokePublishedAccess: false, ct);

    private async Task MarkPlatformChangedAsync(int platformId, bool revokePublishedAccess, CancellationToken ct)
    {
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT romd.mark_platform_library_materialization_changed({platformId}, {revokePublishedAccess}, {now})
            """, ct);
    }

    public async Task<bool> StageMaterializedProjectionsAndActivateAsync(
        int libraryId,
        MaterializedLibraryProjection projection,
        int itemCount,
        Guid materializationToken,
        CancellationToken ct = default)
    {
        await PrepareMaterializedPublicationAsync(libraryId, projection, ct);
        return await StagePreparedMaterializedPublicationAsync(libraryId, projection, itemCount, materializationToken, ct);
    }

    internal async Task PrepareMaterializedPublicationAsync(int libraryId, MaterializedLibraryProjection projection, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(projection);
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Library publication requires a caller-owned transaction.");

        await CopyPublicationToTemporaryTablesAsync(libraryId, projection, ct);
        await CatalogTopologyFence.AcquireSharedForPublicationAsync(context, ct);
    }

    internal async Task<bool> StagePreparedMaterializedPublicationAsync(int libraryId, MaterializedLibraryProjection projection,
        int itemCount, Guid materializationToken, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var revision = Guid.NewGuid();
        if (!await SmartCollectionState.ReadyAsync(context, libraryId, true, ct))
            return false;
        int activated = await context.Libraries
            .Where(l => l.Id == libraryId && l.MaterializationRevision == materializationToken &&
                !l.HasUnclaimedMaterializationUpdates)
            .ExecuteUpdateAsync(s => s
                .SetProperty(l => l.NeedsMaterialization, false)
                .SetProperty(l => l.LastMaterializedAt, now)
                .SetProperty(l => l.ItemCount, itemCount)
                .SetProperty(l => l.MaterializationGeneration, l => l.MaterializationGeneration + 1)
                .SetProperty(l => l.MaterializationRevision, revision)
                .SetProperty(l => l.UpdatedAt, now), ct);
        if (activated == 0)
            return false;

        await InvalidateDerivedLibrariesAsync(libraryId, withdrawn: false, ct);
        await MergeMaterializedTitlesAsync(libraryId, ct);
        await MergeMaterializedReleasesAsync(libraryId, ct);
        await PublishDiscSetsAsync(libraryId, projection, ct);
        return true;
    }

    private async Task ApplyMutableFieldsAsync(Library library, CancellationToken ct)
    {
        var entity = await context.Libraries
            .Include(l => l.SelectionSources)
            .AsTracking()
            .SingleAsync(candidate => candidate.Id == library.Id, ct);
        var updated = LibraryEntity.FromDomain(library);

        var wanted = updated.SelectionSources.ToDictionary(link => link.CollectionId);
        entity.SelectionSources.RemoveAll(link => !wanted.ContainsKey(link.CollectionId));
        foreach (var link in entity.SelectionSources)
        {
            link.Role = wanted[link.CollectionId].Role;
            wanted.Remove(link.CollectionId);
        }
        entity.SelectionSources.AddRange(wanted.Values);

        await context.Entry(entity).Collection(l => l.Bundles).LoadAsync(ct);
        var bundles = updated.Bundles.ToDictionary(link => link.BundleId);
        entity.Bundles.RemoveAll(link => !bundles.Remove(link.BundleId));
        entity.Bundles.AddRange(bundles.Values);

        await context.Entry(entity).Collection(l => l.Dependencies).LoadAsync(ct);
        var dependencies = updated.Dependencies.ToDictionary(link => (link.SourceId, link.Mode));
        entity.Dependencies.RemoveAll(link => !dependencies.Remove((link.SourceId, link.Mode)));
        entity.Dependencies.AddRange(dependencies.Values);

        entity.Name = updated.Name;
        entity.SourceLibraryId = updated.SourceLibraryId;
        entity.ConfigurationJson = updated.ConfigurationJson;
        entity.ConfigurationState = updated.ConfigurationState;
        entity.ConfigurationError = updated.ConfigurationError;
        entity.IsDefault = updated.IsDefault;
        entity.NeedsMaterialization = updated.NeedsMaterialization;
        // Projection state is store-owned and changes only with an atomic projection operation.
        // A stale aggregate must not rewind a committed generation, timestamp, or item count.
        entity.UpdatedAt = updated.UpdatedAt;
        entity.MaterializationRevision = Guid.NewGuid();
    }

    public async Task<bool> StageMaterializedProjectionsAndMarkConfigurationInvalidAsync(
        int libraryId,
        string? error,
        Guid materializationToken,
        CancellationToken ct = default)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Library publication requires a caller-owned transaction.");
        bool autoDetectChangesEnabled = context.ChangeTracker.AutoDetectChangesEnabled;
        context.ChangeTracker.AutoDetectChangesEnabled = false;
        try
        {
            var now = DateTimeOffset.UtcNow;
            var revision = Guid.NewGuid();
            // Deleting the projection withdraws the publication, so repaired rules await a first refresh
            // instead of serving an empty snapshot.
            int invalidated = await context.Libraries
                .Where(l => l.Id == libraryId && l.MaterializationRevision == materializationToken &&
                    !l.HasUnclaimedMaterializationUpdates)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(l => l.ConfigurationState, LibraryConfigurationState.Invalid.ToString())
                    .SetProperty(l => l.ConfigurationError, error ?? "Library configuration is invalid.")
                    .SetProperty(l => l.NeedsMaterialization, false)
                    .SetProperty(l => l.LastMaterializedAt, (DateTimeOffset?)null)
                    .SetProperty(l => l.ItemCount, 0)
                    .SetProperty(l => l.MaterializationRevision, revision)
                    .SetProperty(l => l.UpdatedAt, now), ct);

            if (invalidated == 0)
            {
                return false;
            }

            await InvalidateDerivedLibrariesAsync(libraryId, withdrawn: true, ct);
            await context.MaterializedLibraryDiscSets.Where(x => x.LibraryId == libraryId).ExecuteDeleteAsync(ct);

            await context.MaterializedLibraryReleases
                .Where(m => m.LibraryId == libraryId)
                .ExecuteDeleteAsync(ct);

            await context.MaterializedLibraryTitles
                .Where(m => m.LibraryId == libraryId)
                .ExecuteDeleteAsync(ct);

            return true;
        }
        finally
        {
            context.ChangeTracker.AutoDetectChangesEnabled = autoDetectChangesEnabled;
        }
    }

    public async Task<LibraryContentCounts> GetContentCountsAsync(int libraryId, CancellationToken ct = default)
    {
        int ownedTitleCount = await MaterializedTitlesForValidLibrary(libraryId)
            .Where(m => m.IsOwned)
            .CountAsync(ct);

        int availableTitleCount = await MaterializedTitlesForValidLibrary(libraryId)
            .Where(m => m.ExposedReleaseCount > 0)
            .CountAsync(ct);

        int collectionCount = await context.CollectionItems
            .Where(i => context.LibraryCollections.Any(a => a.LibraryId == libraryId && a.CollectionId == i.CollectionId))
            .Join(
                MaterializedTitlesForValidLibrary(libraryId).Where(m => m.IsOwned),
                ci => ci.TitleId,
                title => title.TitleId,
                (ci, _) => ci.CollectionId)
            .Distinct()
            .CountAsync(ct);

        return new LibraryContentCounts(ownedTitleCount, availableTitleCount, collectionCount);
    }

    public Task<ConsumerLibraryReadResult<ConsumerLibraryContextReadModel>> GetCurrentContextAsync(
        ConsumerLibraryScope scope,
        CancellationToken ct = default) =>
        _liveConsumerLibrary.ReadAsync<ConsumerLibraryContextReadModel>(
            scope,
            async (libraryId, token) =>
                new ConsumerLibraryProjectionResult<ConsumerLibraryContextReadModel>.Found(
                    await GetCurrentContextForLibraryAsync(libraryId, token)),
            ct);

    private async Task<ConsumerLibraryContextReadModel> GetCurrentContextForLibraryAsync(
        int libraryId,
        CancellationToken ct)
    {
        var library = await context.Libraries
            .AsNoTracking()
            .Where(candidate => candidate.Id == libraryId)
            .Select(candidate => new { candidate.Name })
            .SingleAsync(ct);

        // Library validity is already confirmed above, so scope facets directly by LibraryId and
        // aggregate in SQL rather than streaming every owned title to the app to group in memory.
        var ownedTitles = context.MaterializedLibraryTitles
            .AsNoTracking()
            .Where(title => title.LibraryId == libraryId && title.IsOwned);

        var platformFacetCounts = await ownedTitles
            .GroupBy(title => title.PlatformId)
            .Select(group => new PlatformFacetCount(group.Key, group.Count()))
            .ToListAsync(ct);
        int ownedTitleCount = platformFacetCounts.Sum(facet => facet.Count);

        var platformIds = platformFacetCounts.Select(facet => facet.PlatformId).ToList();
        var systemSummaries = await new SystemSummaryReader(context).ReadAsync(platformIds, ct);

        var platforms = platformFacetCounts
            .Select(facet => new ConsumerLibraryPlatformFacetReadModel(
                systemSummaries[facet.PlatformId].Key,
                systemSummaries[facet.PlatformId].Name,
                facet.Count))
            .OrderByDescending(facet => facet.Count)
            .ThenBy(facet => facet.PlatformName)
            .ToList();

        var genreFacetCounts = await ownedTitles
            .Join(context.PresentedTitles(), item => item.TitleId, title => title.Id, (_, title) => title)
            .Where(title => title.Genre != null)
            .GroupBy(title => title.Genre!)
            .Select(group => new { Genre = group.Key, Count = group.Count() })
            .ToListAsync(ct);
        var genres = genreFacetCounts
            .Select(facet => new ConsumerLibraryGenreFacetReadModel(facet.Genre, facet.Count))
            .OrderByDescending(facet => facet.Count)
            .ThenBy(facet => facet.Genre)
            .ToList();

        int availableTitleCount = await context.MaterializedLibraryTitles
            .AsNoTracking()
            .CountAsync(title => title.LibraryId == libraryId && title.ExposedReleaseCount > 0, ct);

        var collectionFacets = await context.CollectionItems
            .AsNoTracking()
            .Where(i => context.LibraryCollections.Any(a => a.LibraryId == libraryId && a.CollectionId == i.CollectionId))
            .Join(
                context.MaterializedLibraryTitles
                    .AsNoTracking()
                    .Where(title => title.LibraryId == libraryId && title.IsOwned),
                item => item.TitleId,
                title => title.TitleId,
                (item, _) => item.CollectionId)
            .GroupBy(collectionId => collectionId)
            .Select(group => new { CollectionId = group.Key, MatchingCount = group.Count() })
            .Join(
                context.Collections.AsNoTracking(),
                facet => facet.CollectionId,
                collection => collection.Id,
                (facet, collection) => new
                {
                    facet.CollectionId,
                    CollectionName = collection.Name,
                    facet.MatchingCount,
                    IsFeatured = context.LibraryCollections.Any(a => a.LibraryId == libraryId && a.CollectionId == facet.CollectionId && a.IsFeatured),
                    SortOrder = context.LibraryCollections.Where(a => a.LibraryId == libraryId && a.CollectionId == facet.CollectionId).Select(a => a.SortOrder).First()
                })
            .OrderBy(facet => facet.SortOrder)
            .ThenBy(facet => facet.CollectionName)
            .ToListAsync(ct);
        var collections = collectionFacets
            .Where(facet => facet.IsFeatured)
            .Select(facet => new ConsumerLibraryCollectionFacetReadModel(
                facet.CollectionId,
                facet.CollectionName,
                facet.MatchingCount))
            .ToList();

        return new ConsumerLibraryContextReadModel(
            library.Name,
            new ConsumerLibraryContentCountsReadModel(
                ownedTitleCount,
                availableTitleCount,
                collectionFacets.Count),
            platforms,
            genres,
            collections);
    }

    public async Task<IReadOnlyList<PlatformFacet>> GetPlatformFacetsAsync(
        int libraryId,
        int minimumItems = 1,
        CancellationToken ct = default)
    {
        var facets = await MaterializedTitlesForValidLibrary(libraryId)
            .Where(m => m.IsOwned)
            .GroupBy(m => m.PlatformId)
            .Select(g => new { PlatformId = g.Key, Count = g.Count() })
            .Where(f => f.Count >= minimumItems)
            .ToListAsync(ct);

        // Lookup platform names for the result set
        var platformIds = facets.Select(f => f.PlatformId).ToList();
        var platforms = await context.Platforms
            .Where(p => platformIds.Contains(p.Id))
            .Select(p => new { p.Id, p.Name })
            .ToDictionaryAsync(p => p.Id, p => p.Name, ct);

        return facets
            .Select(f => new PlatformFacet(f.PlatformId, platforms.GetValueOrDefault(f.PlatformId, "Unknown"), f.Count))
            .OrderByDescending(f => f.Count)
            .ThenBy(f => f.PlatformName)
            .ToList();
    }

    public async Task<IReadOnlyList<GenreFacet>> GetGenreFacetsAsync(
        int libraryId,
        int minimumItems = 1,
        CancellationToken ct = default)
    {
        var facets = await MaterializedTitlesForValidLibrary(libraryId)
            .Where(m => m.IsOwned)
            .Join(context.PresentedTitles(), item => item.TitleId, title => title.Id, (_, title) => title)
            .Where(title => title.Genre != null)
            .GroupBy(title => title.Genre!)
            .Select(g => new { Genre = g.Key, Count = g.Count() })
            .Where(f => f.Count >= minimumItems)
            .OrderByDescending(f => f.Count)
            .ThenBy(f => f.Genre)
            .ToListAsync(ct);

        return facets
            .Select(f => new GenreFacet(f.Genre, f.Count))
            .ToList();
    }

    public async Task<IReadOnlyList<CollectionFacet>> GetCollectionFacetsAsync(
        int libraryId,
        int minimumItems = 1,
        CancellationToken ct = default)
    {
        var facets = await context.CollectionItems
            .Where(i => context.LibraryCollections.Any(a => a.LibraryId == libraryId && a.CollectionId == i.CollectionId))
            .Join(
                MaterializedTitlesForValidLibrary(libraryId).Where(m => m.IsOwned),
                ci => ci.TitleId,
                title => title.TitleId,
                (ci, _) => ci.CollectionId)
            .GroupBy(collectionId => collectionId)
            .Select(g => new { CollectionId = g.Key, MatchingCount = g.Count() })
            .Where(f => f.MatchingCount >= minimumItems)
            .ToListAsync(ct);

        // Lookup collection names and total counts
        var collectionIds = facets.Select(f => f.CollectionId).ToList();
        var collections = await context.Collections
            .Where(c => collectionIds.Contains(c.Id))
            .Select(c => new { c.Id, c.Name })
            .ToDictionaryAsync(c => c.Id, c => c.Name, ct);

        var totalCounts = await context.CollectionItems
            .Where(ci => collectionIds.Contains(ci.CollectionId))
            .GroupBy(ci => ci.CollectionId)
            .Select(g => new { CollectionId = g.Key, TotalCount = g.Count() })
            .ToDictionaryAsync(c => c.CollectionId, c => c.TotalCount, ct);

        return facets
            .Select(f => new CollectionFacet(
                f.CollectionId,
                collections.GetValueOrDefault(f.CollectionId, "Unknown"),
                f.MatchingCount,
                totalCounts.GetValueOrDefault(f.CollectionId, 0)))
            .OrderByDescending(f => f.MatchingCount)
            .ThenBy(f => f.CollectionName)
            .ToList();
    }

    public Task<IReadOnlyList<LibraryTitleReleaseDiagnostics>> GetTitleReleaseDiagnosticsAsync(int libraryId, int titleId, CancellationToken ct = default) =>
        GetReleaseDiagnosticsCoreAsync(libraryId, titleId, null, ct);

    private async Task<IReadOnlyList<LibraryTitleReleaseDiagnostics>> GetReleaseDiagnosticsCoreAsync(int libraryId, int titleId, int[]? selectedIds, CancellationToken ct)
    {
        var rows = await context.MaterializedLibraryReleases
            .AsNoTracking()
            .Where(release => release.LibraryId == libraryId && release.TitleId == titleId && (selectedIds == null || selectedIds.Contains(release.DatGameId)))
            .Join(
                context.DatGames.AsNoTracking(),
                release => release.DatGameId,
                game => game.Id,
                (release, game) => new
                {
                    ReleaseId = release.DatGameId,
                    release.DatFileId,
                    game.Name,
                    release.IsEligible,
                    release.IsBlocked,
                    release.BlockReason,
                    release.IsExposed,
                    release.ExposureReason,
                    release.CatalogReleaseId
                })
            .OrderByDescending(release => release.IsExposed)
            .ThenBy(release => release.Name)
            .ThenBy(release => release.ReleaseId)
            .ToListAsync(ct);

        // Derived from current catalog paths with the default VFS layout's rule; nothing is stored.
        var catalogIds = rows.Where(release => release.CatalogReleaseId != null)
            .Select(release => release.CatalogReleaseId!.Value).Distinct().ToArray();
        var paths = (await context.CatalogReleaseFiles.AsNoTracking()
                .Where(file => catalogIds.Contains(file.CatalogReleaseId))
                .Select(file => new { file.CatalogReleaseId, file.Name })
                .ToListAsync(ct))
            .ToLookup(file => file.CatalogReleaseId, file => file.Name);

        return rows
            .Select(release => new LibraryTitleReleaseDiagnostics(
                release.ReleaseId,
                release.DatFileId,
                release.Name,
                release.IsEligible,
                release.IsBlocked,
                release.BlockReason,
                release.IsExposed,
                release.ExposureReason,
                release.CatalogReleaseId is { } catalogId ? PortablePathSet.Validate(paths[catalogId]) : null))
            .ToList();
    }

    private static async Task<int?> FindMissingIdAsync(
        IQueryable<int> existingIdsQuery,
        IReadOnlyList<int> requestedIds,
        CancellationToken ct)
    {
        var distinctIds = requestedIds.Distinct().ToList();
        if (distinctIds.Count == 0)
        {
            return null;
        }

        var existingIds = await existingIdsQuery
            .Where(id => distinctIds.Contains(id))
            .ToListAsync(ct);
        var existingSet = existingIds.ToHashSet();

        return distinctIds
            .Where(id => !existingSet.Contains(id))
            .Order()
            .Cast<int?>()
            .FirstOrDefault();
    }

    private IQueryable<MaterializedLibraryTitleEntity> MaterializedTitlesForValidLibrary(int libraryId) =>
        context.MaterializedLibraryTitles.Where(title =>
            title.LibraryId == libraryId &&
            context.Libraries.Any(library =>
                library.Id == title.LibraryId &&
                library.ConfigurationState == ValidConfigurationState));

    private readonly record struct PlatformFacetCount(int PlatformId, int Count);
}
