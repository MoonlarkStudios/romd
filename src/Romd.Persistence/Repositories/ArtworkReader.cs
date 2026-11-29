using Microsoft.EntityFrameworkCore;
using Romd.Application.Common.Artwork;
using Romd.Domain.Catalog;
using Romd.Persistence.Artwork;

namespace Romd.Persistence.Repositories;

public sealed class ArtworkReader(RomdDbContext context) : IArtworkReader
{
    internal async Task<IReadOnlyDictionary<int, string?>> ResolvePosterUrlsAsync(
        IReadOnlyCollection<int> titleIds, CancellationToken ct)
    {
        var artwork = await ResolveAsync(titleIds, [ArtworkRole.Poster], ct);
        return artwork.ToDictionary(entry => entry.Key,
            entry => entry.Value.FirstOrDefault(item => item.Role == ArtworkRole.Poster)?.ToContract().Url);
    }

    public Task<IReadOnlyDictionary<int, IReadOnlyList<ArtworkResolution>>> ResolveAsync(
        IReadOnlyCollection<int> titleIds, CancellationToken ct = default) =>
        ResolveAsync(titleIds, Enum.GetValues<ArtworkRole>(), ct);

    private async Task<IReadOnlyDictionary<int, IReadOnlyList<ArtworkResolution>>> ResolveAsync(
        IReadOnlyCollection<int> titleIds, ArtworkRole[] roles, CancellationToken ct)
    {
        var result = new Dictionary<int, IReadOnlyList<ArtworkResolution>>();
        if (titleIds.Count == 0)
            return result;
        // Preferences are a global source ranking that references no title rows, so they
        // are read once per call. Each bounded batch then reads one row per title and role
        // with that role's selection, assets, variants and cover in one SQL statement, so
        // READ COMMITTED callers cannot combine a newer pin with an older asset list,
        // sibling collections never multiply, and ambient transactions remain owned by the
        // calling use case.
        var preferences = (await context.ArtworkPreferences.AsNoTracking().Where(p => roles.Contains(p.Role))
                .OrderBy(p => p.Priority).Select(p => new { p.Role, p.SourceId }).ToListAsync(ct))
            .ToLookup(p => p.Role, p => p.SourceId);
        var visibleAssets = context.ArtworkAssets.AvailableForPresentation();
        var roleNames = roles.Select(role => role.ToString()).ToArray();
        foreach (var ids in titleIds.Distinct().Chunk(100))
        {
            var snapshots = await (
                from t in context.Titles.AsNoTracking().Where(t => ids.Contains(t.Id))
                // EF translates a parameter collection as a FROM item only through a join.
                join role in roleNames on true equals true
                select new
                {
                    TitleId = t.Id,
                    Role = role,
                    Assets = visibleAssets.Where(a => a.TitleId == t.Id && a.Role.ToString() == role && !a.IsRejected)
                        .Select(a => new { Asset = a, Variants = a.Variants.ToList() }).ToList(),
                    Selection = context.ArtworkSelections.FirstOrDefault(s => s.TitleId == t.Id && s.Role.ToString() == role),
                    Cover = context.TitleMedia
                        .Where(m => role == nameof(ArtworkRole.Poster) && m.TitleId == t.Id && m.Type == "Cover")
                        .OrderByDescending(m => m.IsPrimary).ThenBy(m => m.Id).FirstOrDefault()
                }).AsSingleQuery().ToListAsync(ct);
            foreach (var title in snapshots.GroupBy(snapshot => snapshot.TitleId))
                result[title.Key] = title.Select(snapshot =>
                {
                    var role = Enum.Parse<ArtworkRole>(snapshot.Role);
                    var assets = snapshot.Assets.Select(a => (a.Asset.IsProvisional, Asset: new ArtworkAsset(a.Asset.Id,
                        a.Asset.TitleId, a.Asset.Role, a.Asset.SourceId, a.Asset.ProviderGameId,
                        a.Asset.ProviderAssetId,
                        new ArtworkVariant(a.Asset.OriginalFileId, a.Asset.ContentVersion,
                            a.Asset.ContentType, a.Asset.Width, a.Asset.Height, "original"),
                        a.Variants.Select(v => v.ToDomain()), true, a.Asset.CreatedAt,
                        a.Asset.Attribution, a.Asset.SourcePageUrl))).ToArray();
                    var selection = snapshot.Selection?.ToDomain() ?? ArtworkSelection.CreateAutomatic(title.Key, role);
                    var rolePreferences = preferences[role].ToArray();
                    var resolved = ArtworkResolver.Resolve(selection, assets.Where(a => !a.IsProvisional).Select(a => a.Asset),
                        rolePreferences, snapshot.Cover?.ToDomain());
                    return selection is { Mode: ArtworkSelectionMode.Automatic, PendingRequestId: null } &&
                        resolved.Asset is null && resolved.LegacyCover is null
                        ? ArtworkResolver.Resolve(selection, assets.Where(a => a.IsProvisional).Select(a => a.Asset), rolePreferences)
                        : resolved;
                }).OrderBy(resolution => resolution.Role).ToArray();
        }
        return result;
    }

    public Task<ArtworkFileReference?> FindVariantAsync(int assetId, string name, string contentVersion,
        CancellationToken ct = default)
    {
        var visibleAssets = context.ArtworkAssets.AvailableForPresentation();
        return (from variant in context.ArtworkVariants.AsNoTracking()
                join asset in visibleAssets on variant.AssetId equals asset.Id
                join file in context.Files on variant.FileId equals file.Id
                where variant.AssetId == assetId && variant.Name == name && variant.ContentVersion == contentVersion
                select new ArtworkFileReference(file.Sha256, variant.ContentType, asset.IsProvisional,
                    asset.ProviderGameId != null || asset.ProviderAssetId != null))
            .SingleOrDefaultAsync(ct);
    }
}
