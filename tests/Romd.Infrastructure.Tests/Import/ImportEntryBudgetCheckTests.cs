using System.Diagnostics;
using System.IO.Abstractions;
using System.IO.Compression;
using System.Runtime.CompilerServices;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Extraction;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Storage;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Import;

public sealed class ImportEntryBudgetCheckTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("romd-entry-budget-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    internal static void WriteZip(string path, int entryCount)
    {
        using var zip = ZipFile.Open(path, ZipArchiveMode.Create);
        for (int index = 0; index < entryCount; index++)
        {
            using var entry = zip.CreateEntry($"game-{index}.rom").Open();
            entry.WriteByte((byte)index);
        }
    }

    [Fact]
    public async Task ValidateAsync_LowerBoundOverBudget_RejectsWithoutOpeningAnyArchive()
    {
        // Two staged archives and their extraction folders need four entries before any declared entry.
        var resolver = Substitute.For<IArchiveExtractorResolver>();
        resolver.IsArchive(Arg.Any<string>()).Returns(true);
        var check = new ImportEntryBudgetCheck(resolver, new ArchiveExtractionLimits { MaxTotalEntries = 3 }, new FileSystem());

        var result = await check.ValidateAsync([Selected("a.zip"), Selected("b.zip")], default);

        result.FirstError.Code.ShouldBe("Import.ExtractionBudgetInsufficient");
        result.FirstError.Description.ShouldContain("needs at least 4 workspace entries");
        resolver.DidNotReceiveWithAnyArgs().GetExtractor(default!);
    }

    [Theory]
    [InlineData(4, true)]
    [InlineData(5, false)]
    public async Task ValidateAsync_StagedFolders_CountTowardTheLowerBound(int maxTotalEntries, bool rejected)
    {
        // set/, set/sub/, set/a.rom, set/sub/b.rom and c.rom are five staged entries.
        var check = Check(maxTotalEntries);

        var result = await check.ValidateAsync(
            [Selected(Path.Combine("set", "a.rom")), Selected(Path.Combine("set", "sub", "b.rom")), Selected("c.rom")], default);

        result.IsError.ShouldBe(rejected);
        if (rejected)
            result.FirstError.Description.ShouldContain("needs at least 5 workspace entries");
    }

    [Theory]
    [InlineData(9, true)]
    [InlineData(10, false)]
    public async Task ValidateAsync_DeclaredEntriesOverBudget_RejectsAfterScanning(int maxTotalEntries, bool rejected)
    {
        // The lower bound is four entries; three declared entries per archive raise it to ten.
        WriteZip(Path.Combine(_root, "a.zip"), 3);
        WriteZip(Path.Combine(_root, "b.zip"), 3);

        var result = await Check(maxTotalEntries).ValidateAsync([Selected("a.zip"), Selected("b.zip")], default);

        result.IsError.ShouldBe(rejected);
        if (rejected)
        {
            result.FirstError.Code.ShouldBe("Import.ExtractionBudgetInsufficient");
            result.FirstError.Description.ShouldContain("needs at least 10 workspace entries");
        }
    }

    [Theory]
    [InlineData(6, true)]
    [InlineData(7, false)]
    public async Task ValidateAsync_UnreadableArchive_KeepsOnlyItsLowerBoundEntry(int maxTotalEntries, bool rejected)
    {
        // The damaged zip is left for the worker to report; it still costs its staged file and folder.
        await File.WriteAllBytesAsync(Path.Combine(_root, "damaged.zip"), [0x50, 0x4B, 0x03, 0x04, 0x01, 0x02]);
        WriteZip(Path.Combine(_root, "good.zip"), 3);

        var result = await Check(maxTotalEntries).ValidateAsync([Selected("damaged.zip"), Selected("good.zip")], default);

        result.IsError.ShouldBe(rejected);
    }

    [Fact]
    public async Task ValidateAsync_DeadlineBeforeScan_AcceptsWithoutOpeningAnyArchive()
    {
        var resolver = Substitute.For<IArchiveExtractorResolver>();
        resolver.IsArchive(Arg.Any<string>()).Returns(true);
        var check = new ImportEntryBudgetCheck(
            resolver, new ArchiveExtractionLimits { MaxTotalEntries = 4 }, new FileSystem(), TimeSpan.Zero);

        var result = await check.ValidateAsync([Selected("a.zip"), Selected("b.zip")], default);

        result.IsError.ShouldBeFalse();
        resolver.DidNotReceiveWithAnyArgs().GetExtractor(default!);
    }

    [Fact]
    public async Task ValidateAsync_ArchiveReadOutlastsDeadline_AcceptsAtTheDeadline()
    {
        await File.WriteAllBytesAsync(Path.Combine(_root, "stalled.zip"), [0]);
        var stalled = new StalledExtractor();
        var check = new ImportEntryBudgetCheck(new ArchiveExtractorResolver([stalled]),
            new ArchiveExtractionLimits { MaxTotalEntries = 2 }, new FileSystem(), TimeSpan.FromMilliseconds(100));
        var elapsed = Stopwatch.StartNew();

        var result = await check.ValidateAsync([Selected("stalled.zip")], default);

        result.IsError.ShouldBeFalse();
        stalled.Started.ShouldBeTrue();
        elapsed.Elapsed.ShouldBeLessThan(TimeSpan.FromSeconds(5));
    }

    [Fact]
    public async Task ValidateAsync_CallerCancelled_PropagatesCancellation()
    {
        WriteZip(Path.Combine(_root, "a.zip"), 1);
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        await Should.ThrowAsync<OperationCanceledException>(() => Check(10).ValidateAsync([Selected("a.zip")], cancelled.Token));
    }

    private ImportEntryBudgetCheck Check(int maxTotalEntries) => new(
        new ArchiveExtractorResolver([new ZipArchiveExtractor()]),
        new ArchiveExtractionLimits { MaxTotalEntries = maxTotalEntries }, new FileSystem());

    private ImportFile Selected(string relativePath) => new(Path.Combine(_root, relativePath), relativePath, 1);

    private sealed class StalledExtractor : IArchiveExtractor
    {
        public bool Started { get; private set; }
        public IReadOnlyList<string> SupportedExtensions => [".zip"];
        public bool CanHandle(string filename) => filename.EndsWith(".zip", StringComparison.OrdinalIgnoreCase);

        public async IAsyncEnumerable<ArchiveEntry> EnumerateAsync(
            Stream archiveStream, [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            Started = true;
            await Task.Delay(Timeout.Infinite, cancellationToken);
            yield break;
        }

        public Task<Stream> ExtractAsync(Stream archiveStream, string entryPath, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<IReadOnlyList<ExtractedEntry>> ExtractAllAsync(
            Stream archiveStream, string targetDirectory, IExtractionQuota quota, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }
}
