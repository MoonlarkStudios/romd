using NSubstitute;
using Romd.Admin.Application.Export;
using Romd.Admin.Application.Storage.Files;
using Romd.Application.Common.Content;
using Romd.Infrastructure.Export;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Export;

public sealed class ExportArchiveSizeTests
{
    private const long FiveGibibytes = 5L << 30;

    [Theory]
    [InlineData("a.bin", 0, 59)]
    [InlineData("a.bin", 1, 60)]
    [InlineData("Platform/Title/game.iso", 100, 177)]
    [InlineData("ゲーム.iso", 100, 167)]
    [InlineData("big.iso", FiveGibibytes, FiveGibibytes + 61)]
    public void BodyBytes_StoredEntry_AddsLocalHeaderNameAndDescriptorToItsBytes(string path, long sizeBytes, long expected) =>
        ExportArchiveSize.BodyBytes(path, sizeBytes).ShouldBe(expected);

    [Theory]
    [InlineData("a.bin", 79)]
    [InlineData("Platform/Title/game.iso", 97)]
    [InlineData("ゲーム.iso", 87)]
    public void DirectoryBytes_StoredEntry_AddsCentralRecordAndName(string path, long expected) =>
        ExportArchiveSize.DirectoryBytes(path).ShouldBe(expected);

    [Fact]
    public void TotalBytes_NoEntries_IsTheEndRecords() =>
        ExportArchiveSize.TotalBytes([]).ShouldBe(98);

    [Fact]
    public void TotalBytes_Entries_SumsBodiesDirectoryRecordsAndEndRecords() =>
        ExportArchiveSize.TotalBytes([("a.bin", 1), ("Platform/Title/game.iso", 100), ("big.iso", FiveGibibytes)])
            .ShouldBe(60 + 79 + 177 + 97 + FiveGibibytes + 61 + 81 + 98);

    [Theory]
    [InlineData(100, 1100, 1000)]
    [InlineData(100, long.MaxValue, 1000)]
    [InlineData(0, 1000, 1000)]
    [InlineData(100, 100, 0)]
    public void RequireFree_ArchiveFitsAboveFloor_Succeeds(long archiveBytes, long availableBytes, long minimumFreeBytes) =>
        ExportArchiveSize.RequireFree(archiveBytes, availableBytes, minimumFreeBytes).IsError.ShouldBeFalse();

    [Theory]
    [InlineData(100, 1099, 1000)]
    [InlineData(100, 0, 1000)]
    [InlineData(0, 999, 1000)]
    [InlineData(FiveGibibytes, FiveGibibytes, 1)]
    public void RequireFree_ArchiveWouldBreachFloor_ReportsRequiredAndAvailableBytes(long archiveBytes, long availableBytes,
        long minimumFreeBytes)
    {
        var result = ExportArchiveSize.RequireFree(archiveBytes, availableBytes, minimumFreeBytes);

        result.IsError.ShouldBeTrue();
        result.FirstError.Code.ShouldBe("Export.InsufficientSpace");
        result.FirstError.Description.ShouldContain($"{archiveBytes + minimumFreeBytes:N0} bytes required");
        result.FirstError.Description.ShouldContain($"{availableBytes:N0} bytes available");
    }

    [Theory]
    [InlineData(new[] { "a.bin" }, new[] { 1 })]
    [InlineData(new[] { "empty.bin" }, new[] { 0 })]
    [InlineData(new[] { "Platform/Title/game.iso", "Platform/Title/ゲーム.iso", "Other/Title/manual.bin" }, new[] { 4096, 70_000, 0 })]
    public async Task TotalBytes_WrittenArchive_IsNeverSmallerAndOnlyTheUnwrittenFieldsLarger(string[] paths, int[] sizes)
    {
        var storage = Substitute.For<IFileStorageService>();
        storage.RetrieveByIdAsync(Arg.Any<int>(), Arg.Any<CancellationToken>())
            .Returns(call => new MemoryStream(new byte[sizes[call.ArgAt<int>(0) - 1]]));
        var entries = paths.Select((path, index) => new ExportArchiveEntry(index + 1, path)).ToArray();
        using var archive = new MemoryStream();

        await new ExportArchiveWriter(storage, Substitute.For<IRomContentReader>()).WriteAsync(archive, entries);

        long bound = ExportArchiveSize.TotalBytes(paths.Zip(sizes, (path, size) => (path, (long)size)));
        bound.ShouldBeGreaterThanOrEqualTo(archive.Length);
        // The archive needs no ZIP64 field at these sizes, and an empty member writes no data descriptor.
        (bound - archive.Length).ShouldBeLessThanOrEqualTo(36 * paths.Length + 16 * sizes.Count(size => size == 0) + 76);
    }
}
