using Romd.Media.TestSupport;

namespace Romd.Hosting.IntegrationTests.Infrastructure;

internal static class NativeHostTestBuilds
{
    // Libchdr stays resident and refuses a second path. In-process hosts must use this one copy.
    private static readonly Lazy<string> ResidentLibchdr = new(() =>
    {
        string directory = Path.Combine(AppContext.BaseDirectory, "chd-resident-libchdr");
        if (Directory.Exists(directory))
            Directory.Delete(directory, recursive: true);
        return NativeTestBuilds.CopyBuild(NativeTestBuilds.LibchdrDirectory, directory);
    });

    internal static string LibchdrDirectory => ResidentLibchdr.Value;
}
