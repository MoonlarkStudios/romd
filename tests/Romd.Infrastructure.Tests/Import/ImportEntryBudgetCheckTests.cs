using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO.Abstractions;
using System.IO.Compression;
using System.Runtime.CompilerServices;
using ErrorOr;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Extraction;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Storage;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Import;

public sealed class ImportEntryBudgetCheckTests : IDisposable
{
    internal static readonly TimeSpan BlockedScanDeadline = TimeSpan.FromMilliseconds(200);
    internal static readonly TimeSpan DeadlineSlack = TimeSpan.FromSeconds(2);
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
        var check = new ImportEntryBudgetCheck(resolver, new ArchiveExtractionLimits { MaxTotalEntries = 3 }, new FileSystem(), new ImportEntryScanGate(),
            TimeProvider.System, NullLogger<ImportEntryBudgetCheck>.Instance);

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
    public async Task ValidateAsync_SourceOpenBlocksWithoutCancellation_AcceptsAtTheDeadline()
    {
        WriteZip(Path.Combine(_root, "blocked.zip"), 3);
        using var blocked = new BlockedOpen();
        var logger = new RecordingLogger();
        var check = new ImportEntryBudgetCheck(new ArchiveExtractorResolver([new ZipArchiveExtractor()]),
            new ArchiveExtractionLimits { MaxTotalEntries = 2 }, blocked.FileSystem, BlockedScanDeadline, logger);

        var result = await WithinDeadlineAsync(() => check.ValidateAsync([Selected("blocked.zip")], default));

        result.IsError.ShouldBeFalse();
        blocked.Calls.ShouldBe(1);
        logger.Entries.ShouldContain(entry => entry.Level == LogLevel.Warning
            && entry.Message.StartsWith($"Stopped waiting for entry counts of 1 archives after {BlockedScanDeadline}"));

        // The abandoned scan reports its end once its read returns.
        blocked.Release();
        (await logger.WaitForAsync(entry => entry.Level == LogLevel.Information
            && entry.Message.StartsWith("An abandoned scan of 1 archives finished"))).ShouldBeTrue();
    }

    [Fact]
    public async Task ValidateAsync_AbandonedScanFails_LogsTheFailure()
    {
        WriteZip(Path.Combine(_root, "blocked.zip"), 3);
        using var failing = new BlockedMetadataExtractor(new InvalidOperationException("extractor failed"));
        var logger = new RecordingLogger();
        var check = new ImportEntryBudgetCheck(new ArchiveExtractorResolver([failing]),
            new ArchiveExtractionLimits { MaxTotalEntries = 2 }, new FileSystem(), BlockedScanDeadline, logger);
        (await WithinDeadlineAsync(() => check.ValidateAsync([Selected("blocked.zip")], default))).IsError.ShouldBeFalse();

        failing.Release();

        (await logger.WaitForAsync(entry => entry.Level == LogLevel.Warning
            && entry.Message.StartsWith("An abandoned scan of 1 archives failed")
            && entry.Exception?.InnerException is InvalidOperationException)).ShouldBeTrue();
    }

    [Fact]
    public async Task ValidateAsync_MetadataReadBlocksWithoutCancellation_AcceptsAtTheDeadline()
    {
        WriteZip(Path.Combine(_root, "blocked.zip"), 3);
        using var blocked = new BlockedMetadataExtractor();
        var check = new ImportEntryBudgetCheck(new ArchiveExtractorResolver([blocked]),
            new ArchiveExtractionLimits { MaxTotalEntries = 2 }, new FileSystem(), BlockedScanDeadline);

        var result = await WithinDeadlineAsync(() => check.ValidateAsync([Selected("blocked.zip")], default));

        result.IsError.ShouldBeFalse();
        blocked.Calls.ShouldBe(1);
    }

    [Fact]
    public async Task ValidateAsync_WhileAnotherScanIsBlocked_SkipsTheScanAndKeepsTheLowerBound()
    {
        WriteZip(Path.Combine(_root, "blocked.zip"), 3);
        WriteZip(Path.Combine(_root, "other.zip"), 3);
        using var blocked = new BlockedOpen();
        var logger = new RecordingLogger();
        var check = new ImportEntryBudgetCheck(new ArchiveExtractorResolver([new ZipArchiveExtractor()]),
            new ArchiveExtractionLimits { MaxTotalEntries = 2 }, blocked.FileSystem, BlockedScanDeadline, logger);
        (await WithinDeadlineAsync(() => check.ValidateAsync([Selected("blocked.zip")], default))).IsError.ShouldBeFalse();

        // The first scan is still blocked: a second request reads no archive and is left to the worker.
        var skipped = await WithinDeadlineAsync(() => check.ValidateAsync([Selected("other.zip")], default));
        // Two archives and their extraction folders already need four entries against a budget of two.
        var overLowerBound = await WithinDeadlineAsync(
            () => check.ValidateAsync([Selected("blocked.zip"), Selected("other.zip")], default));

        skipped.IsError.ShouldBeFalse();
        overLowerBound.FirstError.Code.ShouldBe("Import.ExtractionBudgetInsufficient");
        overLowerBound.FirstError.Description.ShouldContain("needs at least 4 workspace entries");
        blocked.Calls.ShouldBe(1);
        logger.Entries.ShouldContain(entry => entry.Level == LogLevel.Debug
            && entry.Message.StartsWith("Skipped reading entry counts of 1 archives because another archive scan has run for"));
    }

    [Fact]
    public async Task ValidateAsync_ScanHeldPastTheWarningThreshold_WarnsThatItMayBeBlocked()
    {
        WriteZip(Path.Combine(_root, "blocked.zip"), 3);
        WriteZip(Path.Combine(_root, "other.zip"), 3);
        using var blocked = new BlockedOpen();
        var logger = new RecordingLogger();
        var clock = new ManualClock();
        var check = new ImportEntryBudgetCheck(new ArchiveExtractorResolver([new ZipArchiveExtractor()]),
            new ArchiveExtractionLimits { MaxTotalEntries = 2 }, blocked.FileSystem, BlockedScanDeadline, logger, clock);
        (await WithinDeadlineAsync(() => check.ValidateAsync([Selected("blocked.zip")], default))).IsError.ShouldBeFalse();

        clock.Advance(ImportEntryBudgetCheck.StuckScanWarningAfter);
        var skipped = await WithinDeadlineAsync(() => check.ValidateAsync([Selected("other.zip")], default));

        skipped.IsError.ShouldBeFalse();
        logger.Entries.ShouldContain(entry => entry.Level == LogLevel.Warning
            && entry.Message.StartsWith(
                $"Skipped reading entry counts of 1 archives because an earlier archive scan has not returned after {ImportEntryBudgetCheck.StuckScanWarningAfter}"));
    }

    [Fact]
    public async Task ValidateAsync_AfterTheBlockedScanIsReleased_ScansAgain()
    {
        WriteZip(Path.Combine(_root, "blocked.zip"), 3);
        using var blocked = new BlockedOpen();
        var check = new ImportEntryBudgetCheck(new ArchiveExtractorResolver([new ZipArchiveExtractor()]),
            new ArchiveExtractionLimits { MaxTotalEntries = 2 }, blocked.FileSystem, BlockedScanDeadline);
        (await WithinDeadlineAsync(() => check.ValidateAsync([Selected("blocked.zip")], default))).IsError.ShouldBeFalse();

        blocked.Release();
        // The released scan still reads its archive before it frees the scan for the next request.
        var elapsed = Stopwatch.StartNew();
        ErrorOr<Success> rescanned;
        do
            rescanned = await check.ValidateAsync([Selected("blocked.zip")], default);
        while (!rescanned.IsError && elapsed.Elapsed < TimeSpan.FromSeconds(10));

        rescanned.FirstError.Code.ShouldBe("Import.ExtractionBudgetInsufficient");
        rescanned.FirstError.Description.ShouldContain("needs at least 5 workspace entries");
        blocked.Calls.ShouldBeGreaterThanOrEqualTo(2);
    }

    [Fact]
    public async Task ValidateAsync_CallerCancelled_PropagatesCancellation()
    {
        WriteZip(Path.Combine(_root, "a.zip"), 1);
        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();

        await Should.ThrowAsync<OperationCanceledException>(() => Check(10).ValidateAsync([Selected("a.zip")], cancelled.Token));
    }

    /// <summary>
    ///     Fails the test, rather than hanging it, when acceptance waits on a blocked archive read
    ///     past the scan deadline plus scheduling slack.
    /// </summary>
    private static async Task<ErrorOr<Success>> WithinDeadlineAsync(Func<Task<ErrorOr<Success>>> validate)
    {
        var elapsed = Stopwatch.StartNew();
        var result = await Task.Run(validate).WaitAsync(BlockedScanDeadline + DeadlineSlack);
        elapsed.Elapsed.ShouldBeLessThan(BlockedScanDeadline + DeadlineSlack);
        return result;
    }

    private ImportEntryBudgetCheck Check(int maxTotalEntries) => new(
        new ArchiveExtractorResolver([new ZipArchiveExtractor()]),
        new ArchiveExtractionLimits { MaxTotalEntries = maxTotalEntries }, new FileSystem(), new ImportEntryScanGate(),
            TimeProvider.System, NullLogger<ImportEntryBudgetCheck>.Instance);

    private ImportFile Selected(string relativePath) => new(Path.Combine(_root, relativePath), relativePath, 1);

    /// <summary>
    ///     A synchronous call that blocks until released and cannot observe cancellation, like a
    ///     stalled network-mount read. Disposing it releases any blocked thread.
    /// </summary>
    internal class BlockingCall : IDisposable
    {
        private readonly object _sync = new();
        private bool _released;
        private int _calls;

        public int Calls => Volatile.Read(ref _calls);

        public void Release()
        {
            lock (_sync)
            {
                _released = true;
                Monitor.PulseAll(_sync);
            }
        }

        public void Dispose() => Release();

        protected void Block()
        {
            Interlocked.Increment(ref _calls);
            lock (_sync)
            {
                while (!_released)
                    Monitor.Wait(_sync);
            }
        }
    }

    internal sealed class BlockedOpen : BlockingCall
    {
        public BlockedOpen()
        {
            FileSystem = Substitute.For<IFileSystem>();
            FileSystem.File.Open(Arg.Any<string>(), Arg.Any<FileMode>(), Arg.Any<FileAccess>(), Arg.Any<FileShare>())
                .Returns(call =>
                {
                    Block();
                    return new FileSystem().File.OpenRead(call.ArgAt<string>(0));
                });
        }

        public IFileSystem FileSystem { get; }
    }

    /// <summary>
    ///     Blocks its metadata read until released, then throws <paramref name="failure" /> if one is given.
    /// </summary>
    private sealed class BlockedMetadataExtractor(Exception? failure = null) : BlockingCall, IArchiveExtractor
    {
        public IReadOnlyList<string> SupportedExtensions => [".zip"];
        public bool CanHandle(string filename) => filename.EndsWith(".zip", StringComparison.OrdinalIgnoreCase);

        public async IAsyncEnumerable<ArchiveEntry> EnumerateAsync(
            Stream archiveStream, [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            Block();
            if (failure is not null)
                throw failure;
            await Task.CompletedTask;
            yield break;
        }

        public Task<Stream> ExtractAsync(Stream archiveStream, string entryPath, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<IReadOnlyList<ExtractedEntry>> ExtractAllAsync(
            Stream archiveStream, string targetDirectory, IExtractionQuota quota, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private sealed record LogEntry(LogLevel Level, string Message, Exception? Exception);

    /// <summary>
    ///     Records entries from the request and from abandoned scans on their own threads.
    /// </summary>
    private sealed class RecordingLogger : ILogger<ImportEntryBudgetCheck>
    {
        private readonly ConcurrentQueue<LogEntry> _entries = new();

        public IReadOnlyCollection<LogEntry> Entries => _entries.ToArray();

        public async Task<bool> WaitForAsync(Func<LogEntry, bool> match)
        {
            var elapsed = Stopwatch.StartNew();
            while (!_entries.Any(match) && elapsed.Elapsed < TimeSpan.FromSeconds(10))
                await Task.Delay(20);
            return _entries.Any(match);
        }

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter) =>
            _entries.Enqueue(new LogEntry(logLevel, formatter(state, exception), exception));
    }

    /// <summary>
    ///     A clock the test advances by hand; timers still run on real time.
    /// </summary>
    private sealed class ManualClock : TimeProvider
    {
        private long _ticks;

        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override long GetTimestamp() => Interlocked.Read(ref _ticks);
        public void Advance(TimeSpan by) => Interlocked.Add(ref _ticks, by.Ticks);
    }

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
