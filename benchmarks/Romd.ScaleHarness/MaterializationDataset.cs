using Romd.Domain.Catalog;
using Romd.Domain.Libraries;

namespace Romd.ScaleHarness;

/// <summary>Deterministic, prepared library snapshots for exercising the publication write side.</summary>
public static class MaterializationDataset
{
    public const int LibraryId = 1;
    public const int OrdinaryPlatform = 1;
    public const int DiscPlatform = 2;
    public const int DiscSource = 2;

    public static int DiscSets(ScaleParameters scale) => Math.Min(500, scale.Titles / 2);
    public static int ChurnedTitles(ScaleParameters scale) => Math.Max(1, scale.Titles / 100);

    public static LibraryConfiguration Configuration(int discSets) => LibraryConfiguration.AllOwnedTitles with
    {
        ShowMissingGames = true,
        SelectedDiscSetIds = Enumerable.Range(1, discSets).ToArray()
    };

    public static string TitleName(int titleId) => $"Publication Title {titleId:D6}";
    public static string EntryKey(int releaseId) => $"game-{releaseId}";
    public static string Fingerprint(int releaseId) => $"publication-release-{releaseId}";

    public static DiscSetDefinition DiscSet(int titleId, int titleCount) => new(TitleName(titleId), 2,
        [DiscMember(titleId, titleId, 1), DiscMember(titleCount + titleId, titleId, 2)], [], "publication-fixture-v1");

    public static MaterializedLibraryProjection Projection(ScaleParameters scale, bool churn)
    {
        int sets = DiscSets(scale);
        var titles = new MaterializedLibraryTitle[scale.Titles];
        var releases = new MaterializedLibraryRelease[scale.Titles + sets];
        for (int id = 1; id <= scale.Titles; id++)
        {
            bool disc = id <= sets;
            bool gainedPayload = churn && id > scale.Titles - ChurnedTitles(scale);
            int platformId = disc ? DiscPlatform : OrdinaryPlatform;
            int count = disc ? 2 : 1;
            titles[id - 1] = new(LibraryId, id, platformId, "Adventure", true, gainedPayload, gainedPayload,
                count, gainedPayload ? count : 0, count,
                gainedPayload ? LibraryTitleAvailability.Playable : LibraryTitleAvailability.MetadataOnly);
            releases[id - 1] = Release(id, id, platformId, gainedPayload);
            if (disc)
                releases[scale.Titles + id - 1] = Release(scale.Titles + id, id, platformId, false);
        }
        return new(titles, releases);
    }

    private static DiscSetMember DiscMember(int releaseId, int titleId, int ordinal) =>
        new(EntryKey(releaseId), TitleName(titleId), Fingerprint(releaseId), ordinal, titleId);

    private static MaterializedLibraryRelease Release(int id, int titleId, int platformId, bool owned) =>
        new(LibraryId, titleId, id, id, platformId, platformId, IsEligible: true, IsComplete: owned,
            IsOwned: owned, IsPlayable: owned, IsBlocked: false, BlockReason: null, IsExposed: true, ExposureReason: "ExposedDefault");
}
