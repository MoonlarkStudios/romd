namespace Romd.ScaleHarness;

/// <summary>
///     Shape of the catalog-rebuild fixture: one disc platform whose every title is one release asserted by one DAT
///     game. Game ids, source entry ids and title ids are the same one-based number.
/// </summary>
public static class CatalogRebuildDataset
{
    public const int PlatformId = 1;

    /// <summary>A CUE and two BIN tracks; a release with an imported CD layout has a CUE and one BIN.</summary>
    public const int FilesPerRelease = 3;
    public const int FilesPerBoundRelease = 2;

    /// <summary>One release in a hundred, and the first ones by id, owns an imported CD layout.</summary>
    public static int BoundReleases(ScaleParameters scale) => Math.Max(1, scale.Titles / 100);

    public static long ReleaseFiles(ScaleParameters scale) =>
        (long)scale.Titles * FilesPerRelease - BoundReleases(scale) * (FilesPerRelease - FilesPerBoundRelease);

    public static string GameName(int game) => $"Disc Game {game:D6}";
    public static string CueName(int game) => $"{GameName(game)}.cue";
    public static string BinName(int game, int track) => $"{GameName(game)} (Track {track}).bin";
}
