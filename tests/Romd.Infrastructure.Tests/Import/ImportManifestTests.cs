using Romd.Admin.Application.Ingestion.Classification;
using Romd.Infrastructure.Import;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Import;

public sealed class ImportManifestTests : IDisposable
{
    private static readonly DateTime Stamp = new(2026, 11, 5, 12, 0, 0, DateTimeKind.Utc);
    private readonly string _root = Directory.CreateTempSubdirectory("romd-import-manifest-").FullName;

    private string ManifestPath => Path.Combine(_root, "job.import.json");

    public void Dispose() => Directory.Delete(_root, recursive: true);

    [Fact]
    public async Task WriteAsync_CurrentVersion_RoundTripsEntryKindsArchiveMembersAndServerFolder()
    {
        var written = new ImportManifest(ImportManifest.CurrentVersion, "/allowed", "originals", false,
        [
            new("originals/game.zip", "game.zip", 10, Stamp) { ArchiveMembers = ["game/a.rom"] },
            new("originals/b.rom", "b.rom", 4, Stamp) { Kind = ImportManifestEntryKind.Source, Classification = FileType.Dat }
        ])
        { ServerFolder = true };

        await ImportManifest.WriteAsync(ManifestPath, written, default);
        var read = (await ImportManifest.ReadAsync(ManifestPath, default)).ShouldNotBeNull();

        read.Version.ShouldBe(3);
        read.IsSupportedVersion.ShouldBeTrue();
        (read.AllowedRoot, read.SourceRoot, read.Move, read.ServerFolder).ShouldBe(("/allowed", "originals", false, true));
        read.Entries.Select(entry => entry.Kind).ShouldBe([ImportManifestEntryKind.Workspace, ImportManifestEntryKind.Source]);
        read.Entries[0].ArchiveMembers.ShouldBe(["game/a.rom"]);
        read.Entries[1].ShouldBe(written.Entries[1]);
        (await File.ReadAllTextAsync(ManifestPath)).ShouldContain("\"Kind\":\"Source\"");
        (await File.ReadAllTextAsync(ManifestPath)).ShouldContain("\"Classification\":\"Dat\"");
    }

    [Fact]
    public async Task ReadAsync_InFlightVersion2Manifest_IsSupportedWithEveryEntryAWorkspaceCopy()
    {
        // The exact shape version 2 wrote before entry kinds existed.
        await File.WriteAllTextAsync(ManifestPath, """
            {"Version":2,"AllowedRoot":"/allowed","SourceRoot":"originals","Move":true,
             "Entries":[{"SourceRelativePath":"originals/a.rom","WorkspaceRelativePath":"a.rom","SizeBytes":4,
             "LastWriteTimeUtc":"2026-11-05T12:00:00Z","ArchiveMembers":null}],"ServerFolder":true}
            """);

        var read = (await ImportManifest.ReadAsync(ManifestPath, default)).ShouldNotBeNull();

        read.IsSupportedVersion.ShouldBeTrue();
        read.ServerFolder.ShouldBeTrue();
        var entry = read.Entries.ShouldHaveSingleItem();
        entry.Kind.ShouldBe(ImportManifestEntryKind.Workspace);
        entry.ShouldBe(new ImportManifestEntry("originals/a.rom", "a.rom", 4, Stamp));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(4)]
    public void IsSupportedVersion_UnknownVersion_IsRejected(int version) =>
        new ImportManifest(version, "/allowed", ".", true, []).IsSupportedVersion.ShouldBeFalse();
}
