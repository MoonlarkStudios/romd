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
            new("originals/game.zip", "game.zip", 10, Stamp)
            {
                ArchiveRoot = "game", ArchiveMembers = ["game/a.rom"], StableSourceIdentity = true,
                Identity = new(10, Stamp, 7, 9, 11)
            },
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
        read.Entries[0].ArchiveRoot.ShouldBe("game");
        read.Entries[0].StableSourceIdentity.ShouldBeTrue();
        read.Entries[0].Identity.ShouldBe(new SourceFileIdentity(10, Stamp, 7, 9, 11));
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

    [Fact]
    public async Task StagedRoot_RoundTripsThroughTheFlatVersion3Fields()
    {
        // The exact shape version 3 wrote for a source folder measured at staging.
        await File.WriteAllTextAsync(ManifestPath, """
            {"Version":3,"AllowedRoot":"/allowed","SourceRoot":"originals","Move":false,"Entries":[],
             "ServerFolder":false,"SourceRootDevice":7,"SourceRootInode":42}
            """);

        var read = (await ImportManifest.ReadAsync(ManifestPath, default)).ShouldNotBeNull();
        read.StagedRoot.ShouldBe(new SourceRootIdentity(7, 42));

        await ImportManifest.WriteAsync(ManifestPath, read with { StagedRoot = new(7, null) }, default);
        string written = await File.ReadAllTextAsync(ManifestPath);
        written.ShouldContain("\"SourceRootDevice\":7");
        written.ShouldContain("\"SourceRootInode\":null");
        (await ImportManifest.ReadAsync(ManifestPath, default)).ShouldNotBeNull().StagedRoot.ShouldBe(new SourceRootIdentity(7, null));

        await ImportManifest.WriteAsync(ManifestPath, read with { StagedRoot = null }, default);
        (await ImportManifest.ReadAsync(ManifestPath, default)).ShouldNotBeNull().StagedRoot.ShouldBeNull();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(4)]
    public void IsSupportedVersion_UnknownVersion_IsRejected(int version) =>
        new ImportManifest(version, "/allowed", ".", true, []).IsSupportedVersion.ShouldBeFalse();
}
