using System.IO.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Application.Common.Configuration;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Storage;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Import;

public sealed class ServerImportSourceTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("romd-server-import-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    [Theory]
    [InlineData(9, "Import.ExtractionBudgetInsufficient")]
    [InlineData(10, null)]
    public async Task ValidateCapacityAsync_DeclaredArchiveEntriesOverBudget_RejectsTheSelection(int maxTotalEntries, string? code)
    {
        // Two staged zips, their two extraction folders and three declared entries each need ten entries.
        string folder = Directory.CreateDirectory(Path.Combine(_root, "drop")).FullName;
        ImportEntryBudgetCheckTests.WriteZip(Path.Combine(folder, "a.zip"), 3);
        ImportEntryBudgetCheckTests.WriteZip(Path.Combine(folder, "b.zip"), 3);
        var options = Substitute.For<IRomdOptions>();
        options.DataDirectory.Returns(Directory.CreateDirectory(Path.Combine(_root, "data")).FullName);
        options.AllowedImportPaths.Returns([folder]);
        var drive = Substitute.For<IDriveInfo>();
        drive.AvailableFreeSpace.Returns(long.MaxValue);
        var files = Substitute.For<IFileSystem>();
        files.DriveInfo.New(Arg.Any<string>()).Returns(drive);
        files.File.Returns(new FileSystem().File);
        var source = new ServerImportSource(options, new PathValidator(options), files, new ImportEntryBudgetCheck(
            new ArchiveExtractorResolver([new ZipArchiveExtractor()]),
            new ArchiveExtractionLimits { MaxTotalEntries = maxTotalEntries }, files));

        var result = await source.ValidateCapacityAsync(folder,
            [new ServerImportFile("a.zip", 1, DateTime.UnixEpoch), new ServerImportFile("b.zip", 1, DateTime.UnixEpoch)], default);

        if (code is null)
        {
            result.IsError.ShouldBeFalse();
            return;
        }
        result.FirstError.Code.ShouldBe(code);
        result.FirstError.Description.ShouldContain("needs at least 10 workspace entries");
    }
}
