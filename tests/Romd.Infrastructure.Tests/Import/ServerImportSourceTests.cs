using System.IO.Abstractions;
using Microsoft.Extensions.Logging.Abstractions;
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
    private static readonly ServerImportFile[] _selection =
        [new("a.zip", 1, DateTime.UnixEpoch), new("b.zip", 1, DateTime.UnixEpoch)];

    private readonly string _root = Directory.CreateTempSubdirectory("romd-server-import-").FullName;
    private readonly string _folder;

    public ServerImportSourceTests()
    {
        // Two staged zips, their two extraction folders and three declared entries each need ten entries.
        _folder = Directory.CreateDirectory(Path.Combine(_root, "drop")).FullName;
        ImportEntryBudgetCheckTests.WriteZip(Path.Combine(_folder, "a.zip"), 3);
        ImportEntryBudgetCheckTests.WriteZip(Path.Combine(_folder, "b.zip"), 3);
    }

    public void Dispose() => Directory.Delete(_root, recursive: true);

    [Theory]
    [InlineData(9, "Import.ExtractionBudgetInsufficient")]
    [InlineData(10, null)]
    public async Task ValidateCapacity_DeclaredArchiveEntriesOverBudget_RejectsTheSelection(int maxTotalEntries, string? code)
    {
        var source = Source(maxTotalEntries);
        var entryCounts = await source.ReadEntryCountsAsync(_folder, _selection, default);

        var result = source.ValidateCapacity(_folder, _selection, entryCounts);

        if (code is null)
        {
            result.IsError.ShouldBeFalse();
            return;
        }
        result.FirstError.Code.ShouldBe(code);
        result.FirstError.Description.ShouldContain("needs at least 10 workspace entries");
    }

    [Theory]
    [InlineData(3, true)]
    [InlineData(9, false)]
    public void ValidateCapacity_WithoutReadCounts_ReadsNoArchiveAndKeepsTheLowerBound(int maxTotalEntries, bool rejected)
    {
        // Under the acceptance lock the check reads no archive, so only the four lower-bound entries count.
        var result = Source(maxTotalEntries).ValidateCapacity(_folder, _selection, ServerImportEntryCounts.None);

        result.IsError.ShouldBe(rejected);
        if (rejected)
            result.FirstError.Description.ShouldContain("needs at least 4 workspace entries");
    }

    [Fact]
    public async Task ValidateCapacity_FileChangedAfterCountsWereRead_KeepsOnlyItsLowerBound()
    {
        var source = Source(maxTotalEntries: 9);
        var entryCounts = await source.ReadEntryCountsAsync(_folder, _selection, default);
        ServerImportFile[] accepted = [_selection[0], _selection[1] with { LastWriteUtc = DateTime.UnixEpoch.AddSeconds(1) }];

        // Four lower-bound entries plus a.zip's three declared entries fit; b.zip's stale count is not reused.
        source.ValidateCapacity(_folder, accepted, entryCounts).IsError.ShouldBeFalse();
    }

    private ServerImportSource Source(int maxTotalEntries)
    {
        var options = Substitute.For<IRomdOptions>();
        options.DataDirectory.Returns(Directory.CreateDirectory(Path.Combine(_root, "data")).FullName);
        options.AllowedImportPaths.Returns([_folder]);
        var drive = Substitute.For<IDriveInfo>();
        drive.AvailableFreeSpace.Returns(long.MaxValue);
        var files = Substitute.For<IFileSystem>();
        files.DriveInfo.New(Arg.Any<string>()).Returns(drive);
        files.File.Returns(new FileSystem().File);
        return new ServerImportSource(options, new PathValidator(options), files, new ImportEntryBudgetCheck(
            new ArchiveExtractorResolver([new ZipArchiveExtractor()]),
            new ArchiveExtractionLimits { MaxTotalEntries = maxTotalEntries }, files, new ImportEntryScanGate(),
                TimeProvider.System, NullLogger<ImportEntryBudgetCheck>.Instance));
    }
}
