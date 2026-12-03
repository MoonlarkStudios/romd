using System.IO.Abstractions;
using System.IO.Compression;
using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Extraction;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Tests.Storage;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed class ArchiveExtractionStepTests : IDisposable
{
    private readonly IDriveInfo _driveInfo = Substitute.For<IDriveInfo>();
    private readonly IFileSystem _fileSystem = Substitute.For<IFileSystem>();
    private readonly string _workspace;

    public ArchiveExtractionStepTests()
    {
        _workspace = Directory.CreateTempSubdirectory("romd-extraction-").FullName;
        _driveInfo.AvailableFreeSpace.Returns(long.MaxValue);
        _fileSystem.DriveInfo.New(Arg.Any<string>()).Returns(_driveInfo);
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(_workspace, true);
            File.Delete(_workspace + ".extraction.json");
            File.Delete(_workspace + ".extraction.json.pending");
        }
        catch
        {
            // Best-effort cleanup.
        }
    }

    private readonly ArchiveExtractionLimits _defaultLimits = new();

    [Fact]
    public async Task Restart_PartialOutputIsDiscarded_SourceAndChosenPathSurvive()
    {
        byte[] payload = IncompressibleBytes(8192);
        string source = Path.Combine(_workspace, "game.zip");
        WriteZip(source, ("game.rom", payload));
        Directory.CreateDirectory(Path.Combine(_workspace, "game"));
        await File.WriteAllTextAsync(Path.Combine(_workspace, "game", "staged.rom"), "original");
        var interrupted = new ArchiveExtractionStep(new ArchiveExtractorResolver([new InterruptingZipExtractor()]),
            _fileSystem, _defaultLimits, NullLogger<ArchiveExtractionStep>.Instance);

        await Should.ThrowAsync<IOException>(() => interrupted.ExtractRecursivelyAsync(_workspace, default, recordArchiveRoots: true));
        File.Exists(source).ShouldBeTrue();
        File.Exists(Path.Combine(_workspace, "game.extracted", "partial.rom")).ShouldBeTrue();
        var published = await CreateStep().ExtractRecursivelyAsync(_workspace, default, recordArchiveRoots: true);
        published.ShouldHaveSingleItem().ShouldBe(new KeyValuePair<string, string>("game.zip", "game.extracted"));

        File.ReadAllBytes(Path.Combine(_workspace, "game.extracted", "game.rom")).ShouldBe(payload);
        File.Exists(Path.Combine(_workspace, "game.extracted", "partial.rom")).ShouldBeFalse();
        Directory.Exists(Path.Combine(_workspace, "game.extracted-2")).ShouldBeFalse();
        File.ReadAllText(Path.Combine(_workspace, "game", "staged.rom")).ShouldBe("original");
        File.Exists(source).ShouldBeFalse();
        // Re-entry after extraction completion and before the DB phase save is idempotent.
        var replay = await CreateStep().ExtractRecursivelyAsync(_workspace, default, recordArchiveRoots: true);
        replay.ShouldHaveSingleItem().ShouldBe(published.ShouldHaveSingleItem());
        Directory.EnumerateFiles(_workspace, "game.rom", SearchOption.AllDirectories).Count().ShouldBe(1);
    }

    [Fact]
    public async Task Extract_ServerMoveArchiveWithSkippedEntry_CannotAuthorizeSourceCleanup()
    {
        string source = Path.Combine(_workspace, "game.zip");
        WriteZip(source, ("game.rom", IncompressibleBytes(128)), ("../escape.rom", IncompressibleBytes(128)));

        var error = await Should.ThrowAsync<InvalidDataException>(
            () => CreateStep().ExtractRecursivelyAsync(_workspace, default, recordArchiveRoots: true));

        error.Message.ShouldContain("could not be safely extracted");
        File.Exists(source).ShouldBeTrue();
        using var journal = await OpenJournalAsync();
        journal.ShouldNotBeNull().PublishedRoots.ShouldNotBeNull().ShouldBeEmpty();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Extract_CopyArchivesWithOneIncompleteSource_ReportsOnlyFreshCompleteRoots(bool nested)
    {
        byte[] content = IncompressibleBytes(128);
        WriteZip(Path.Combine(_workspace, "good.zip"), ("good.rom", content));
        string partial = Path.Combine(_workspace, "partial.zip");
        if (nested)
            WriteZip(partial, ("inner.zip", ZipBytes(("safe.rom", content), ("../escape.rom", content))));
        else
            WriteZip(partial, ("safe.rom", content), ("../escape.rom", content));

        var copies = CopiedIdentities("good.zip", "partial.zip");
        var roots = await CreateStep().ExtractRecursivelyAsync(_workspace, default, copyArchiveIdentities: copies);

        roots.ShouldHaveSingleItem().ShouldBe(new KeyValuePair<string, string>("good.zip", "good"));
        Directory.EnumerateFiles(_workspace, "safe.rom", SearchOption.AllDirectories).ShouldHaveSingleItem();
        (await CreateStep().ExtractRecursivelyAsync(_workspace, default, copyArchiveIdentities: copies))
            .ShouldBeEmpty();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Restart_CopyArchiveLeafMissingOrReplacedBeforeManifest_OmitsCacheProof(bool replaced)
    {
        string source = Path.Combine(_workspace, "game.zip");
        byte[] original = [1, 2, 3];
        WriteZip(source, ("unchanged.rom", original), ("interrupted.rom", original));

        var copies = CopiedIdentities("game.zip");
        (await CreateStep().ExtractRecursivelyAsync(_workspace, default, copyArchiveIdentities: copies))
            .ShouldHaveSingleItem();
        string leaf = Path.Combine(_workspace, "game", "interrupted.rom");
        File.Exists(source).ShouldBeFalse();
        // The worker stopped after the archive checkpoint, before publishing a manifest proof.
        File.Delete(leaf);
        if (replaced)
            await File.WriteAllBytesAsync(leaf, [4, 5, 6]);

        var roots = await CreateStep().ExtractRecursivelyAsync(_workspace, default, copyArchiveIdentities: copies);

        roots.ShouldBeEmpty();
        (await File.ReadAllBytesAsync(Path.Combine(_workspace, "game", "unchanged.rom"))).ShouldBe(original);
        File.Exists(leaf).ShouldBe(replaced);
        if (replaced)
            (await File.ReadAllBytesAsync(leaf)).ShouldBe(new byte[] { 4, 5, 6 });
    }

    [Fact]
    public async Task Extract_StagedArchiveCopyChangesBeforeOpening_ExtractsWithoutIndexProof()
    {
        string source = Path.Combine(_workspace, "game.zip");
        WriteZip(source, ("game.rom", [1, 2, 3]));
        File.SetLastWriteTimeUtc(source, DateTime.UnixEpoch.AddYears(50));
        var copies = CopiedIdentities("game.zip");
        if (copies["game.zip"].Inode is null)
            return;
        string replacement = Path.Combine(_workspace, "replacement.pending");
        WriteZip(replacement, ("game.rom", [4, 5, 6]));
        new FileInfo(replacement).Length.ShouldBe(copies["game.zip"].SizeBytes);
        File.SetLastWriteTimeUtc(replacement, copies["game.zip"].LastWriteTimeUtc);
        // Replace after the journal is opened, so the check must fence the extractor's handle.
        var roots = await CreateStep().ExtractRecursivelyAsync(_workspace, default, (_, _) =>
        {
            File.Move(replacement, source, overwrite: true);
            return Task.CompletedTask;
        }, copyArchiveIdentities: copies);

        roots.ShouldBeEmpty();
        (await File.ReadAllBytesAsync(Path.Combine(_workspace, "game", "game.rom"))).ShouldBe(new byte[] { 4, 5, 6 });
    }

    private IReadOnlyDictionary<string, SourceFileIdentity> CopiedIdentities(params string[] files) => files.ToDictionary(
        file => file, file => SourceFileIdentity.OfRegularFile(Path.Combine(_workspace, file)), StringComparer.Ordinal);

    [Fact]
    public async Task CreateCheckpoint_OptionalCopyProofWouldExceedTheCap_KeepsTheRequiredJournal()
    {
        string source = Path.Combine(_workspace, "game.zip");
        WriteZip(source, ("game.rom", IncompressibleBytes(128)));
        var limits = _defaultLimits;
        var budget = new ExtractionBudget(limits, long.MaxValue, stagedEntryCount: 1);
        using (await ArchiveExtractionJournal.CreateAsync(_workspace, limits, budget, [source], false,
                   ArchiveExtractionJournal.DefaultMaxBytes, default))
        {
        }
        long requiredLength = new FileInfo(JournalPath).Length;

        using var checkpoint = await ArchiveExtractionJournal.CreateAsync(_workspace, limits, budget, [source],
            recordArchiveRoots: false, requiredLength * 2, default, recordCopyArchiveRoots: true);

        checkpoint.RecordsCopyArchiveRoots.ShouldBeFalse();
        checkpoint.PublishedRoots.ShouldBeNull();
        checkpoint.Next.ShouldNotBeNull().Source.ShouldBe("game.zip");
        new FileInfo(JournalPath).Length.ShouldBe(requiredLength);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Restart_PublicationCheckpointFinishesSourceCleanup(bool sourceAlreadyDeleted)
    {
        string source = Path.Combine(_workspace, "game.zip");
        byte[] payload = IncompressibleBytes(512);
        WriteZip(source, ("game.rom", payload));
        Directory.CreateDirectory(Path.Combine(_workspace, "game"));
        await File.WriteAllBytesAsync(Path.Combine(_workspace, "game", "game.rom"), payload);
        await JournalCompletionAsync(source, "game");
        if (sourceAlreadyDeleted)
            File.Delete(source);

        await CreateStep().ExtractRecursivelyAsync(_workspace, default);

        File.Exists(source).ShouldBeFalse();
        File.ReadAllBytes(Path.Combine(_workspace, "game", "game.rom")).ShouldBe(payload);
        Directory.GetDirectories(_workspace).Length.ShouldBe(1);
    }

    [Fact]
    public async Task Restart_MissingPublishedOutputRetainsSourceAndFailsClosed()
    {
        string source = Path.Combine(_workspace, "game.zip");
        WriteZip(source, ("game.rom", IncompressibleBytes(128)));
        await JournalCompletionAsync(source, "game");
        await Should.ThrowAsync<JobPermanentFailureException>(() => CreateStep().ExtractRecursivelyAsync(_workspace, default));
        File.Exists(source).ShouldBeTrue();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Restart_NestedArchiveRetainsDepthAndCumulativeEntryBudget(bool depthLimit)
    {
        string inner = Path.Combine(_workspace, "inner.zip");
        WriteZip(inner, ("game.rom", IncompressibleBytes(128)));
        byte[] bytes = File.ReadAllBytes(inner);
        File.Delete(inner);
        WriteZip(Path.Combine(_workspace, "outer.zip"), ("inner.zip", bytes));
        var limits = _defaultLimits with { MaxNestingDepth = depthLimit ? 1 : 8, MaxTotalEntries = depthLimit ? 100 : 3 };
        Task<Exception> ExtractAsync() => depthLimit
            ? ThrowsAsync<InvalidOperationException>()
            : ThrowsAsync<JobPermanentFailureException>();
        async Task<Exception> ThrowsAsync<TException>() where TException : Exception =>
            await Should.ThrowAsync<TException>(() => CreateStep(limits).ExtractRecursivelyAsync(_workspace, default));
        // First attempt commits the outer extraction, then encounters a policy limit.
        await ExtractAsync();
        File.Exists(Path.Combine(_workspace, "outer.zip")).ShouldBeFalse();
        var ex = await ExtractAsync();
        ex.Message.ShouldContain(depthLimit ? "nesting" : "extraction budget");
        File.Exists(Path.Combine(_workspace, "outer", "inner.zip")).ShouldBeTrue();
        Directory.Exists(Path.Combine(_workspace, "outer", "inner")).ShouldBeFalse();
    }

    [Fact]
    public async Task Restart_ChangedArchiveIsNotUsedToOverwritePartialOutput()
    {
        string source = Path.Combine(_workspace, "game.zip");
        WriteZip(source, ("game.rom", IncompressibleBytes(128)));
        var interrupted = new ArchiveExtractionStep(new ArchiveExtractorResolver([new InterruptingZipExtractor()]),
            _fileSystem, _defaultLimits, NullLogger<ArchiveExtractionStep>.Instance);
        await Should.ThrowAsync<IOException>(() => interrupted.ExtractRecursivelyAsync(_workspace, default));
        await File.WriteAllTextAsync(source, "replacement");
        await Should.ThrowAsync<JobPermanentFailureException>(() => CreateStep().ExtractRecursivelyAsync(_workspace, default));
        File.ReadAllText(source).ShouldBe("replacement");
        File.Exists(Path.Combine(_workspace, "game", "partial.rom")).ShouldBeTrue();
    }

    [Fact]
    public async Task Restart_CorruptJournalCannotBeReplacedByUploadedCheckpoint()
    {
        WriteZip(Path.Combine(_workspace, "game.zip"), ("game.rom", IncompressibleBytes(128)));
        await File.WriteAllTextAsync(ArchiveExtractionJournal.PathFor(_workspace), "broken");
        await File.WriteAllTextAsync(Path.Combine(_workspace, ".extraction.json"), "{}");
        await Should.ThrowAsync<JobPermanentFailureException>(() => CreateStep().ExtractRecursivelyAsync(_workspace, default));
        File.Exists(Path.Combine(_workspace, "game.zip")).ShouldBeTrue();
        Directory.Exists(Path.Combine(_workspace, "game")).ShouldBeFalse();
    }

    [Theory]
    [InlineData("zip-in-7z.7z", "outer/inner/inside.rom", "zip payload")]
    [InlineData("7z-in-zip.zip", "outer/inner/a.rom", "alpha")]
    public async Task Extract_MixedNestedArchives_UsesExistingQueue(string fixture, string output, string content)
    {
        string source = Path.Combine(_workspace, "outer" + Path.GetExtension(fixture));
        File.Copy(SevenZipArchiveExtractorTests.Fixture(fixture), source);
        await CreateStep().ExtractRecursivelyAsync(_workspace, default);
        File.Exists(source).ShouldBeFalse();
        File.ReadAllText(Path.Combine(_workspace, output)).ShouldBe(content);
        Directory.EnumerateFiles(_workspace, "*.7z", SearchOption.AllDirectories).ShouldBeEmpty();
        Directory.EnumerateFiles(_workspace, "*.zip", SearchOption.AllDirectories).ShouldBeEmpty();
    }

    [Theory]
    [InlineData("zip-in-7z.7z")]
    [InlineData("7z-in-zip.zip")]
    public async Task Extract_MixedNestedArchives_HonorsDepthOnReplay(string fixture)
    {
        string source = Path.Combine(_workspace, "outer" + Path.GetExtension(fixture));
        File.Copy(SevenZipArchiveExtractorTests.Fixture(fixture), source);
        var step = CreateStep(_defaultLimits with { MaxNestingDepth = 1 });
        for (int attempt = 0; attempt < 2; attempt++)
        {
            var error = await Should.ThrowAsync<InvalidOperationException>(() => step.ExtractRecursivelyAsync(_workspace, default));
            error.Message.ShouldContain("nesting");
        }
        File.Exists(source).ShouldBeFalse();
        Directory.Exists(Path.Combine(_workspace, "outer", "inner")).ShouldBeFalse();
    }

    [Theory]
    [InlineData("declared-size.7z", true, 100, true, "uncompressed bytes")]
    [InlineData("implicit-parents.7z", false, 3, true, "extraction budget")]
    [InlineData("case-collision.7z", false, 100, false, "normalizes to the same")]
    public async Task Extract_SevenZipPolicyFailure_RetainsSource(
        string fixture, bool declared, int maxTotalEntries, bool budgetOverrun, string message)
    {
        string source = Path.Combine(_workspace, "game.7z");
        File.Copy(SevenZipArchiveExtractorTests.Fixture(fixture), source);
        var limits = _defaultLimits with { MaxExpansionRatio = 1L << 40, MaxTotalEntries = maxTotalEntries };
        if (declared)
            _driveInfo.AvailableFreeSpace.Returns(limits.SpaceFloorBytes + 1024);
        Exception error = budgetOverrun
            ? await Should.ThrowAsync<JobPermanentFailureException>(() => CreateStep(limits).ExtractRecursivelyAsync(_workspace, default))
            : await Should.ThrowAsync<InvalidOperationException>(() => CreateStep(limits).ExtractRecursivelyAsync(_workspace, default));
        error.Message.ShouldContain(message);
        File.Exists(source).ShouldBeTrue();
        if (declared)
            Directory.Exists(Path.Combine(_workspace, "game")).ShouldBeFalse();
    }

    [Fact]
    public async Task Extract_OverflowingDeclaredTotals_RejectsBeforeCreatingOutput()
    {
        string source = Path.Combine(_workspace, "overflow.7z");
        File.Copy(SevenZipArchiveExtractorTests.Fixture("overflow-declared.7z"), source);
        await Should.ThrowAsync<InvalidDataException>(() => CreateStep().ExtractRecursivelyAsync(_workspace, default));
        File.Exists(source).ShouldBeTrue();
        Directory.Exists(Path.Combine(_workspace, "overflow")).ShouldBeFalse();
    }

    [Fact]
    public async Task Restart_SevenZipPartialOutput_ReusesJournaledTargetAndOriginalBudget()
    {
        string source = Path.Combine(_workspace, "game.7z");
        File.Copy(SevenZipArchiveExtractorTests.Fixture("solid.7z"), source);
        Directory.CreateDirectory(Path.Combine(_workspace, "game"));
        File.WriteAllText(Path.Combine(_workspace, "game", "staged.rom"), "keep");
        var interrupted = new ArchiveExtractionStep(new ArchiveExtractorResolver([new InterruptingSevenZipExtractor()]),
            _fileSystem, _defaultLimits, NullLogger<ArchiveExtractionStep>.Instance);
        await Should.ThrowAsync<IOException>(() => interrupted.ExtractRecursivelyAsync(_workspace, default));
        File.Exists(source).ShouldBeTrue();
        File.Exists(Path.Combine(_workspace, "game.extracted", "partial.rom")).ShouldBeTrue();
        await CreateStep().ExtractRecursivelyAsync(_workspace, default);
        await CreateStep().ExtractRecursivelyAsync(_workspace, default);
        File.ReadAllText(Path.Combine(_workspace, "game.extracted", "a.rom")).ShouldBe("alpha");
        File.Exists(Path.Combine(_workspace, "game.extracted", "partial.rom")).ShouldBeFalse();
        Directory.Exists(Path.Combine(_workspace, "game.extracted-2")).ShouldBeFalse();
        File.ReadAllText(Path.Combine(_workspace, "game", "staged.rom")).ShouldBe("keep");
        File.Exists(source).ShouldBeFalse();
    }

    private sealed class InterruptingSevenZipExtractor : IArchiveExtractor
    {
        private readonly SevenZipArchiveExtractor _inner = new();
        public IReadOnlyList<string> SupportedExtensions => _inner.SupportedExtensions;
        public bool CanHandle(string path) => _inner.CanHandle(path);
        public IAsyncEnumerable<ArchiveEntry> EnumerateAsync(Stream source, CancellationToken ct = default) => _inner.EnumerateAsync(source, ct);
        public Task<Stream> ExtractAsync(Stream source, string path, CancellationToken ct = default) => _inner.ExtractAsync(source, path, ct);
        public async Task<IReadOnlyList<ExtractedEntry>> ExtractAllAsync(Stream source, string target, IExtractionQuota quota, CancellationToken ct = default)
        {
            quota.TryChargeEntry().ShouldBeTrue();
            quota.TryChargeBytes(1).ShouldBeTrue();
            await File.WriteAllBytesAsync(Path.Combine(target, "partial.rom"), [1], ct);
            throw new IOException("Interrupted output write.");
        }
    }

    private sealed class InterruptingZipExtractor : IArchiveExtractor
    {
        private readonly ZipArchiveExtractor _zip = new();
        public IReadOnlyList<string> SupportedExtensions => _zip.SupportedExtensions;
        public bool CanHandle(string filename) => _zip.CanHandle(filename);
        public IAsyncEnumerable<ArchiveEntry> EnumerateAsync(Stream stream, CancellationToken ct = default) => _zip.EnumerateAsync(stream, ct);
        public Task<Stream> ExtractAsync(Stream stream, string entry, CancellationToken ct = default) => _zip.ExtractAsync(stream, entry, ct);
        public async Task<IReadOnlyList<ExtractedEntry>> ExtractAllAsync(Stream stream, string target, IExtractionQuota quota, CancellationToken ct = default)
        {
            quota.TryChargeEntry().ShouldBeTrue();
            quota.TryChargeBytes(1).ShouldBeTrue();
            await File.WriteAllBytesAsync(Path.Combine(target, "partial.rom"), [1], ct);
            throw new IOException("Interrupted output write.");
        }
    }

    [Fact]
    public async Task Restart_ByteBudgetDoesNotResetWhenVolumeSpaceIncreases()
    {
        WriteZip(Path.Combine(_workspace, "a.zip"), ("a.rom", IncompressibleBytes(4096)));
        WriteZip(Path.Combine(_workspace, "b.zip"), ("b.rom", IncompressibleBytes(4096)));
        var limits = _defaultLimits with { SpaceFloorBytes = 1000 };
        _driveInfo.AvailableFreeSpace.Returns(1000 + 6144);
        await Should.ThrowAsync<IOException>(() => CreateStep(limits).ExtractRecursivelyAsync(_workspace, default,
            (path, _) => path == "b.zip" ? throw new IOException("interrupted between archives") : Task.CompletedTask));
        _driveInfo.AvailableFreeSpace.Returns(long.MaxValue);
        var ex = await Should.ThrowAsync<JobPermanentFailureException>(() => CreateStep(limits).ExtractRecursivelyAsync(_workspace, default));
        ex.Message.ShouldContain("extraction space budget");
        File.Exists(Path.Combine(_workspace, "b.zip")).ShouldBeTrue();
        Directory.Exists(Path.Combine(_workspace, "b")).ShouldBeFalse();
    }

    [Theory]
    [InlineData("""{"Kind":"Target","Target":"../outside"}""")]
    [InlineData("""{"Kind":"Target","Target":"nested/game"}""")]
    [InlineData("""{"Kind":"Completed","RemainingEntries":1,"RemainingBytes":1,"Nested":[]}""")]
    [InlineData("""{"Kind":"Unknown"}""")]
    [InlineData("not json")]
    public async Task Restart_InvalidJournalRecordIsRejectedBeforeCleanup(string record)
    {
        string source = Path.Combine(_workspace, "game.zip");
        WriteZip(source, ("game.rom", IncompressibleBytes(128)));
        (await ArchiveExtractionJournal.CreateAsync(_workspace, _defaultLimits,
            new ExtractionBudget(_defaultLimits, long.MaxValue, 1), [source], recordArchiveRoots: false,
            ArchiveExtractionJournal.DefaultMaxBytes, default)).Dispose();
        await File.AppendAllTextAsync(ArchiveExtractionJournal.PathFor(_workspace), record + "\n");
        await Should.ThrowAsync<JobPermanentFailureException>(() => CreateStep().ExtractRecursivelyAsync(_workspace, default));
        File.Exists(source).ShouldBeTrue();
        Directory.GetDirectories(_workspace).ShouldBeEmpty();
    }

    [Fact]
    public async Task Extract_ManyArchives_AppendsToJournalWithoutRewritingRecordedTransitions()
    {
        for (int index = 0; index < 5; index++)
            WriteZip(Path.Combine(_workspace, $"game{index}.zip"), ($"game{index}.rom", IncompressibleBytes(64, index)));
        var snapshots = new List<byte[]>();

        await CreateStep().ExtractRecursivelyAsync(_workspace, default,
            async (_, token) => snapshots.Add(await File.ReadAllBytesAsync(ArchiveExtractionJournal.PathFor(_workspace), token)));
        snapshots.Add(await File.ReadAllBytesAsync(ArchiveExtractionJournal.PathFor(_workspace)));

        snapshots.Count.ShouldBe(6);
        for (int index = 1; index < snapshots.Count; index++)
        {
            snapshots[index].Length.ShouldBeGreaterThan(snapshots[index - 1].Length);
            snapshots[index].AsSpan(0, snapshots[index - 1].Length).SequenceEqual(snapshots[index - 1]).ShouldBeTrue();
        }
        // One header plus a chosen-target and a completion record per archive.
        snapshots[^1].Count(value => value == (byte)'\n').ShouldBe(1 + 2 * 5);
        Directory.EnumerateFiles(_workspace, "*.zip").ShouldBeEmpty();
    }

    [Fact]
    public async Task Restart_TornFinalRecordIsDiscardedAndExtractionResumesInJournaledTarget()
    {
        byte[] payload = IncompressibleBytes(512);
        string source = Path.Combine(_workspace, "game.zip");
        WriteZip(source, ("game.rom", payload));
        var interrupted = new ArchiveExtractionStep(new ArchiveExtractorResolver([new InterruptingZipExtractor()]),
            _fileSystem, _defaultLimits, NullLogger<ArchiveExtractionStep>.Instance);
        await Should.ThrowAsync<IOException>(() => interrupted.ExtractRecursivelyAsync(_workspace, default));
        string journalPath = ArchiveExtractionJournal.PathFor(_workspace);
        await File.AppendAllTextAsync(journalPath, """{"Kind":"Completed","RemainingEnt""");

        await CreateStep().ExtractRecursivelyAsync(_workspace, default);

        File.ReadAllBytes(Path.Combine(_workspace, "game", "game.rom")).ShouldBe(payload);
        File.Exists(Path.Combine(_workspace, "game", "partial.rom")).ShouldBeFalse();
        Directory.GetDirectories(_workspace).ShouldHaveSingleItem();
        File.Exists(source).ShouldBeFalse();
        // The torn bytes were truncated, so the completion is its own line and replays cleanly.
        File.ReadAllLines(journalPath).Length.ShouldBe(3);
        await CreateStep().ExtractRecursivelyAsync(_workspace, default);
    }

    [Fact]
    public async Task Restart_VersionOneCheckpointWithPartialTargetResumesAfterConversion()
    {
        byte[] gamePayload = IncompressibleBytes(512, seed: 1);
        byte[] otherPayload = IncompressibleBytes(256, seed: 2);
        byte[] nestedPayload = IncompressibleBytes(128, seed: 3);
        // done.zip was published and unlinked; its nested archive is queued at depth 2.
        Directory.CreateDirectory(Path.Combine(_workspace, "done"));
        await File.WriteAllTextAsync(Path.Combine(_workspace, "done", "done.rom"), "done");
        string nested = Path.Combine(_workspace, "done", "nested.zip");
        WriteZip(nested, ("nested.rom", nestedPayload));
        string game = Path.Combine(_workspace, "game.zip");
        WriteZip(game, ("game.rom", gamePayload));
        string other = Path.Combine(_workspace, "other.zip");
        WriteZip(other, ("other.rom", otherPayload));
        // The old worker chose game.zip's output and died mid-extraction.
        Directory.CreateDirectory(Path.Combine(_workspace, "game"));
        await File.WriteAllTextAsync(Path.Combine(_workspace, "game", "partial.rom"), "partial");
        const long remainingEntries = 1000;
        const long remainingBytes = 1_000_000;
        await WriteVersionOneCheckpointAsync(new VersionOneCheckpoint(1, _workspace, _defaultLimits,
            remainingEntries, remainingBytes,
            [
                ArchiveExtractionWork.Create(_workspace, game, 1) with { Target = "game" },
                ArchiveExtractionWork.Create(_workspace, other, 1),
                ArchiveExtractionWork.Create(_workspace, nested, 2)
            ], null)
        { PublishedRoots = new() { ["done.zip"] = "done" } });

        var published = await CreateStep().ExtractRecursivelyAsync(_workspace, default);

        published.ShouldBe(new Dictionary<string, string>
        {
            ["done.zip"] = "done",
            ["game.zip"] = "game",
            ["other.zip"] = "other"
        }, ignoreOrder: true);
        File.ReadAllBytes(Path.Combine(_workspace, "game", "game.rom")).ShouldBe(gamePayload);
        File.Exists(Path.Combine(_workspace, "game", "partial.rom")).ShouldBeFalse();
        Directory.Exists(Path.Combine(_workspace, "game.extracted")).ShouldBeFalse();
        File.ReadAllBytes(Path.Combine(_workspace, "other", "other.rom")).ShouldBe(otherPayload);
        File.ReadAllBytes(Path.Combine(_workspace, "done", "nested", "nested.rom")).ShouldBe(nestedPayload);
        Directory.EnumerateFiles(_workspace, "*.zip", SearchOption.AllDirectories).ShouldBeEmpty();
        File.Exists(ArchiveExtractionJournal.PathFor(_workspace) + ".pending").ShouldBeFalse();
        // The converted journal kept the old worker's quota rather than rescanning the workspace:
        // each archive charged its output directory and one file.
        using (var journal = await OpenJournalAsync())
        {
            journal.ShouldNotBeNull().Next.ShouldBeNull();
            journal.RemainingEntries.ShouldBe(remainingEntries - 2 * 3);
            journal.RemainingBytes.ShouldBe(remainingBytes - gamePayload.Length - otherPayload.Length - nestedPayload.Length);
        }
        (await CreateStep().ExtractRecursivelyAsync(_workspace, default)).ShouldBe(published, ignoreOrder: true);
    }

    [Fact]
    public async Task Restart_VersionOneCleanupCheckpointFinishesSourceCleanupAfterConversion()
    {
        string source = Path.Combine(_workspace, "game.zip");
        byte[] payload = IncompressibleBytes(512);
        WriteZip(source, ("game.rom", payload));
        Directory.CreateDirectory(Path.Combine(_workspace, "game"));
        await File.WriteAllBytesAsync(Path.Combine(_workspace, "game", "game.rom"), payload);
        await WriteVersionOneCheckpointAsync(new VersionOneCheckpoint(1, _workspace, _defaultLimits, 1000, 1_000_000,
            [], ArchiveExtractionWork.Create(_workspace, source, 1) with { Target = "game" }));

        (await CreateStep().ExtractRecursivelyAsync(_workspace, default)).ShouldBeEmpty();

        File.Exists(source).ShouldBeFalse();
        File.ReadAllBytes(Path.Combine(_workspace, "game", "game.rom")).ShouldBe(payload);
        Directory.GetDirectories(_workspace).ShouldHaveSingleItem();
    }

    [Fact]
    public async Task Restart_InvalidVersionOneCheckpointIsRejectedBeforeConversionOrCleanup()
    {
        string source = Path.Combine(_workspace, "game.zip");
        WriteZip(source, ("game.rom", IncompressibleBytes(128)));
        await WriteVersionOneCheckpointAsync(new VersionOneCheckpoint(1, _workspace, _defaultLimits, 1000, 1_000_000,
            [ArchiveExtractionWork.Create(_workspace, source, 1) with { Target = "../outside" }], null));
        byte[] checkpoint = await File.ReadAllBytesAsync(ArchiveExtractionJournal.PathFor(_workspace));

        await Should.ThrowAsync<JobPermanentFailureException>(() => CreateStep().ExtractRecursivelyAsync(_workspace, default));

        File.Exists(source).ShouldBeTrue();
        (await File.ReadAllBytesAsync(ArchiveExtractionJournal.PathFor(_workspace))).ShouldBe(checkpoint);
        File.Exists(ArchiveExtractionJournal.PathFor(_workspace) + ".pending").ShouldBeFalse();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Restart_ExistingCheckpointResumesWithoutRerunningWorkspaceEntryPreflight(bool versionOne)
    {
        // The previous attempt's output (a directory and three files) is staged content now:
        // rescanning would need 5 staged + game.zip's directory and file = 7 of 6 entries. The
        // checkpoint's own quota of 3 entries still fits game.zip, so resume must trust it.
        var limits = _defaultLimits with { MaxTotalEntries = 6 };
        Directory.CreateDirectory(Path.Combine(_workspace, "done"));
        for (int i = 0; i < 3; i++)
            await File.WriteAllTextAsync(Path.Combine(_workspace, "done", $"{i}.rom"), "done");
        string game = Path.Combine(_workspace, "game.zip");
        byte[] payload = IncompressibleBytes(128);
        WriteZip(game, ("game.rom", payload));
        if (versionOne)
        {
            await WriteVersionOneCheckpointAsync(new VersionOneCheckpoint(1, _workspace, limits, 3, 1_000_000,
                [ArchiveExtractionWork.Create(_workspace, game, 1)], null));
        }
        else
        {
            using var created = await ArchiveExtractionJournal.CreateAsync(_workspace, limits,
                new ExtractionBudget(limits, long.MaxValue, stagedEntryCount: 3), [game], recordArchiveRoots: false,
                ArchiveExtractionJournal.DefaultMaxBytes, default);
        }

        await CreateStep(limits).ExtractRecursivelyAsync(_workspace, default);

        File.ReadAllBytes(Path.Combine(_workspace, "game", "game.rom")).ShouldBe(payload);
        File.Exists(game).ShouldBeFalse();
    }

    [Fact]
    public async Task Extract_JournalReachingItsCap_CompactsAndCompletesWithPublishedRootsAndQuota()
    {
        var archives = WriteNestedArchives();
        var lengths = new List<long>();

        var published = await CreateStep(maxJournalBytes: SmallJournalBytes).ExtractRecursivelyAsync(_workspace, default,
            (_, _) =>
            {
                lengths.Add(new FileInfo(JournalPath).Length);
                return Task.CompletedTask;
            }, recordArchiveRoots: true);
        lengths.Add(new FileInfo(JournalPath).Length);

        lengths.ShouldAllBe(length => length <= SmallJournalBytes);
        lengths.Zip(lengths.Skip(1)).Count(pair => pair.Second < pair.First).ShouldBeGreaterThanOrEqualTo(2);
        ShouldHaveExtracted(archives, published);
        await ShouldHaveChargedAsync(archives);
        File.Exists(JournalPath + ".pending").ShouldBeFalse();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Restart_AfterJournalCompaction_ResumesWithPublishedRootsAndQuota(bool interruptedCompactionLeftPendingHeader)
    {
        var archives = WriteNestedArchives();
        long previousLength = 0;
        await Should.ThrowAsync<IOException>(() => CreateStep(maxJournalBytes: SmallJournalBytes).ExtractRecursivelyAsync(
            _workspace, default, (_, _) =>
            {
                long length = new FileInfo(JournalPath).Length;
                if (length < previousLength)
                    throw new IOException("Worker stopped after a compaction.");
                previousLength = length;
                return Task.CompletedTask;
            }, recordArchiveRoots: true));
        if (interruptedCompactionLeftPendingHeader)
        {
            byte[] log = await File.ReadAllBytesAsync(JournalPath);
            await File.WriteAllBytesAsync(JournalPath + ".pending", log[..(log.Length / 2)]);
        }

        var published = await CreateStep(maxJournalBytes: SmallJournalBytes)
            .ExtractRecursivelyAsync(_workspace, default, recordArchiveRoots: true);

        ShouldHaveExtracted(archives, published);
        await ShouldHaveChargedAsync(archives);
    }

    [Fact]
    public async Task Journal_CompactionPreservesQueueTargetQuotaRootsAndCleanupAcrossRestarts()
    {
        string[] sources = [.. Enumerable.Range(0, 3).Select(index =>
        {
            string path = Path.Combine(_workspace, $"g{index}.zip");
            File.WriteAllBytes(path, [(byte)index]);
            return path;
        })];
        var nestedWriteTime = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        int targetCompactions = 0;
        int completionCompactions = 0;
        // Several caps move the compaction points across both record kinds.
        for (long maxBytes = 2304; maxBytes <= 3328; maxBytes += 128)
        {
            File.Delete(JournalPath);
            var journal = await ArchiveExtractionJournal.CreateAsync(_workspace, _defaultLimits,
                new ExtractionBudget(_defaultLimits, long.MaxValue, sources.Length), sources, recordArchiveRoots: true,
                maxBytes, default);
            long previousLength = new FileInfo(JournalPath).Length;
            try
            {
                while (journal.Next is { } head)
                {
                    string target = Path.ChangeExtension(head.Source, null);
                    await journal.RecordTargetAsync(target, default);
                    targetCompactions += await RestartAsync() ? 1 : 0;
                    List<ArchiveExtractionWork> nested = head.Depth < NestingDepth
                        ? [new(Path.Combine(target, "n.zip"), head.Depth + 1, 10, nestedWriteTime)]
                        : [];
                    await journal.RecordCompletionAsync(journal.RemainingEntries - 2, journal.RemainingBytes - 10, nested, default);
                    completionCompactions += await RestartAsync() ? 1 : 0;
                }
                journal.PublishedRoots.ShouldNotBeNull().Count.ShouldBe(sources.Length);
                journal.RemainingEntries.ShouldBe(
                    _defaultLimits.MaxTotalEntries - sources.Length - 2L * NestingDepth * sources.Length);
            }
            finally
            {
                journal.Dispose();
            }

            // Reopens the journal as a restarted worker would and reports whether the last record compacted it.
            async Task<bool> RestartAsync()
            {
                var expected = (journal.Next, journal.Cleanup, journal.RemainingEntries, journal.RemainingBytes,
                    Roots: journal.PublishedRoots!.ToDictionary());
                journal.Dispose();
                journal = (await OpenJournalAsync(maxBytes)).ShouldNotBeNull();
                journal.Next.ShouldBe(expected.Next);
                journal.Cleanup.ShouldBe(expected.Cleanup);
                journal.RemainingEntries.ShouldBe(expected.RemainingEntries);
                journal.RemainingBytes.ShouldBe(expected.RemainingBytes);
                journal.PublishedRoots.ShouldNotBeNull().ShouldBe(expected.Roots, ignoreOrder: true);
                long length = new FileInfo(JournalPath).Length;
                length.ShouldBeLessThanOrEqualTo(maxBytes);
                bool compacted = length < previousLength;
                previousLength = length;
                return compacted;
            }
        }

        targetCompactions.ShouldBeGreaterThan(0);
        completionCompactions.ShouldBeGreaterThan(0);
    }

    [Fact]
    public async Task Journal_CompactionDropsOptionalRootsAndRetainsDeferredArchive()
    {
        const long maxBytes = 2304;
        string prefix = new('p', 100);
        var time = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        (ArchiveExtractionJournal.DeferredArchivePath Archive, long Entries, long Bytes) expected;
        using (var journal = await ArchiveExtractionJournal.CreateAsync(_workspace, _defaultLimits,
                   new ExtractionBudget(_defaultLimits, long.MaxValue, 0), [], recordArchiveRoots: false,
                   maxBytes, default, recordCopyArchiveRoots: true))
        {
            for (int index = 0; index < 12 && journal.RecordsCopyArchiveRoots; index++)
            {
                string target = $"{prefix}{index}";
                Directory.CreateDirectory(Path.Combine(_workspace, target));
                await journal.EnqueueDeferredAsync(new(target + ".zip", 1, 100, time), target, 1, default);
                await journal.RecordCompletionAsync(journal.RemainingEntries - 1, journal.RemainingBytes - 10, [], default);
                journal.FinishSourceCleanup();
            }

            journal.RecordsCopyArchiveRoots.ShouldBeFalse();
            journal.PublishedRoots.ShouldBeNull();
            expected = (journal.DeferredArchive.ShouldNotBeNull(), journal.RemainingEntries, journal.RemainingBytes);
        }
        File.ReadLines(JournalPath).First().ShouldContain("DeferredArchive");
        using var reopened = (await OpenJournalAsync(maxBytes)).ShouldNotBeNull();
        reopened.DeferredArchive.ShouldBe(expected.Archive);
        reopened.Next.ShouldBeNull();
        reopened.RemainingEntries.ShouldBe(expected.Entries);
        reopened.RemainingBytes.ShouldBe(expected.Bytes);
    }

    [Fact]
    public async Task Extract_StateLargerThanHalfTheJournalCap_FailsClosedBeforeExtraction()
    {
        var archives = WriteNestedArchives();

        var error = await Should.ThrowAsync<JobPermanentFailureException>(
            () => CreateStep(maxJournalBytes: 1024).ExtractRecursivelyAsync(_workspace, default));

        error.Message.ShouldContain("size limit");
        File.Exists(JournalPath).ShouldBeFalse();
        Directory.GetDirectories(_workspace).ShouldBeEmpty();
        Directory.EnumerateFiles(_workspace, "*.zip").Count().ShouldBe(archives.Count);
    }

    private const long SmallJournalBytes = 2560;
    private const int NestingDepth = 7;

    private string JournalPath => ArchiveExtractionJournal.PathFor(_workspace);

    private sealed record NestedArchive(string Name, string RomPath, byte[] Rom, long ExtractedBytes);

    /// <summary>
    /// Top-level archives that each nest a chain of single archives down to one ROM, so the journal
    /// grows with every level while its queue stays as wide as the top level.
    /// </summary>
    private List<NestedArchive> WriteNestedArchives(int count = 4) =>
        [.. Enumerable.Range(0, count).Select(index =>
        {
            byte[] rom = IncompressibleBytes(64, index);
            (string Name, byte[] Content) entry = ("rom.rom", rom);
            long extractedBytes = rom.Length;
            for (int level = 1; level < NestingDepth; level++)
            {
                entry = ("n.zip", ZipBytes(entry));
                extractedBytes += entry.Content.Length;
            }
            WriteZip(Path.Combine(_workspace, $"g{index}.zip"), entry);
            string romPath = Path.Combine([$"g{index}", .. Enumerable.Repeat("n", NestingDepth - 1), "rom.rom"]);
            return new NestedArchive($"g{index}", romPath, rom, extractedBytes);
        })];

    private void ShouldHaveExtracted(List<NestedArchive> archives, IReadOnlyDictionary<string, string> published)
    {
        published.ShouldBe(archives.ToDictionary(archive => archive.Name + ".zip", archive => archive.Name), ignoreOrder: true);
        foreach (var archive in archives)
            File.ReadAllBytes(Path.Combine(_workspace, archive.RomPath)).ShouldBe(archive.Rom);
        Directory.EnumerateFiles(_workspace, "*.zip", SearchOption.AllDirectories).ShouldBeEmpty();
    }

    /// <summary>Each archive charged its output directory and one file against the opening quota.</summary>
    private async Task ShouldHaveChargedAsync(List<NestedArchive> archives)
    {
        using var journal = (await OpenJournalAsync(SmallJournalBytes)).ShouldNotBeNull();
        journal.Next.ShouldBeNull();
        journal.RemainingEntries.ShouldBe(_defaultLimits.MaxTotalEntries - archives.Count - 2L * NestingDepth * archives.Count);
        journal.RemainingBytes.ShouldBe(
            long.MaxValue - _defaultLimits.SpaceFloorBytes - archives.Sum(archive => archive.ExtractedBytes));
    }

    private Task<ArchiveExtractionJournal?> OpenJournalAsync(long maxBytes = ArchiveExtractionJournal.DefaultMaxBytes) =>
        ArchiveExtractionJournal.OpenAsync(_workspace, _defaultLimits, maxBytes, default);

    /// <summary>The version 1 checkpoint shape, serialized as the previous worker wrote it.</summary>
    private sealed record VersionOneCheckpoint(
        int Version,
        string Workspace,
        ArchiveExtractionLimits Limits,
        long RemainingEntries,
        long RemainingBytes,
        List<ArchiveExtractionWork> Pending,
        ArchiveExtractionWork? Cleanup)
    {
        public Dictionary<string, string>? PublishedRoots { get; init; }
    }

    private Task WriteVersionOneCheckpointAsync(VersionOneCheckpoint checkpoint) =>
        File.WriteAllBytesAsync(ArchiveExtractionJournal.PathFor(_workspace), JsonSerializer.SerializeToUtf8Bytes(checkpoint));

    private async Task JournalCompletionAsync(string source, string target)
    {
        using var journal = await ArchiveExtractionJournal.CreateAsync(_workspace, _defaultLimits,
            new ExtractionBudget(_defaultLimits, long.MaxValue, 3), [source], recordArchiveRoots: false,
            ArchiveExtractionJournal.DefaultMaxBytes, default);
        await journal.RecordTargetAsync(target, default);
        await journal.RecordCompletionAsync(journal.RemainingEntries, journal.RemainingBytes, [], default);
    }

    [Fact]
    public async Task Extract_SymbolicLinkCannotBringExternalContentIntoWorkspace()
    {
        if (OperatingSystem.IsWindows())
            return; // Symlink creation needs host-specific privileges.
        string outside = Directory.CreateTempSubdirectory("romd-outside-").FullName;
        try
        {
            await File.WriteAllTextAsync(Path.Combine(outside, "keep.rom"), "external");
            Directory.CreateSymbolicLink(Path.Combine(_workspace, "link"), outside);
            await Should.ThrowAsync<JobPermanentFailureException>(() => CreateStep().ExtractRecursivelyAsync(_workspace, default));
            File.ReadAllText(Path.Combine(outside, "keep.rom")).ShouldBe("external");
        }
        finally { Directory.Delete(outside, true); }
    }

    private ArchiveExtractionStep CreateStep(
        ArchiveExtractionLimits? limits = null,
        IArchiveExtractor? additionalExtractor = null,
        long maxJournalBytes = ArchiveExtractionJournal.DefaultMaxBytes)
    {
        IArchiveExtractor[] extractors = additionalExtractor is null
            ? [new ZipArchiveExtractor(), new SevenZipArchiveExtractor()]
            : [new ZipArchiveExtractor(), new SevenZipArchiveExtractor(), additionalExtractor];
        return new ArchiveExtractionStep(
            new ArchiveExtractorResolver(extractors),
            _fileSystem,
            limits ?? _defaultLimits,
            NullLogger<ArchiveExtractionStep>.Instance,
            maxJournalBytes);
    }

    private static void WriteZip(string path, params (string Name, byte[] Content)[] entries) =>
        File.WriteAllBytes(path, ZipBytes(entries));

    private static byte[] ZipBytes(params (string Name, byte[] Content)[] entries)
    {
        using var stream = new MemoryStream();
        using (var archive = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
        {
            foreach (var (name, content) in entries)
            {
                var entry = archive.CreateEntry(name, CompressionLevel.Optimal);
                using var entryStream = entry.Open();
                entryStream.Write(content);
            }
        }
        return stream.ToArray();
    }

    private static byte[] IncompressibleBytes(int count, int seed = 42)
    {
        var bytes = new byte[count];
        new Random(seed).NextBytes(bytes);
        return bytes;
    }

    [Fact]
    public async Task Extract_DeclaredUncompressedExceedsAvailableSpace_FailsWithNamedError()
    {
        var content = IncompressibleBytes(4096);
        WriteZip(Path.Combine(_workspace, "game.zip"), ("game.rom", content));
        // Above the extraction floor (so the outer guard passes) but too small for the archive's
        // declared uncompressed bytes once the floor is reserved.
        _driveInfo.AvailableFreeSpace.Returns(
            _defaultLimits.SpaceFloorBytes + content.Length - 1);

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => CreateStep().ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("game.zip");
        ex.Message.ShouldContain("uncompressed bytes");
        File.Exists(Path.Combine(_workspace, "game.zip")).ShouldBeTrue();
        File.Exists(Path.Combine(_workspace, "game", "game.rom")).ShouldBeFalse();
    }

    [Fact]
    public async Task Extract_ExpansionRatioBomb_FailsWithNamedError()
    {
        // 1MB of zeros compresses far past the 200:1 cap.
        WriteZip(Path.Combine(_workspace, "bomb.zip"), ("zeros.rom", new byte[1 << 20]));

        var ex = await Should.ThrowAsync<InvalidOperationException>(
            () => CreateStep().ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("bomb.zip");
        ex.Message.ShouldContain("expansion limit");
    }

    [Fact]
    public async Task Extract_NestedArchive_IsRecheckedOnItsOwnRound()
    {
        // The outer archive is innocuous (its declared payload is just the inner zip), but the
        // inner archive violates the ratio cap: the per-round re-check must catch it after the
        // first extraction round unpacks it.
        string innerPath = Path.Combine(_workspace, "inner.zip");
        WriteZip(innerPath, ("zeros.rom", new byte[1 << 20]));
        byte[] innerBytes = File.ReadAllBytes(innerPath);
        File.Delete(innerPath);
        WriteZip(Path.Combine(_workspace, "outer.zip"), ("inner.zip", innerBytes));

        var ex = await Should.ThrowAsync<InvalidOperationException>(
            () => CreateStep().ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("inner.zip");
        ex.Message.ShouldContain("expansion limit");
        // The outer round did run: outer.zip was extracted and removed before the inner failure.
        File.Exists(Path.Combine(_workspace, "outer.zip")).ShouldBeFalse();
    }

    [Fact]
    public async Task Extract_NestingLimit_StopsBeforeOpeningNestedArchive()
    {
        string innerPath = Path.Combine(_workspace, "inner.zip");
        WriteZip(innerPath, ("game.rom", IncompressibleBytes(128)));
        byte[] inner = await File.ReadAllBytesAsync(innerPath);
        File.Delete(innerPath);
        WriteZip(Path.Combine(_workspace, "outer.zip"), ("inner.zip", inner));
        var reported = new List<string>();
        var exception = await Should.ThrowAsync<InvalidOperationException>(() =>
            CreateStep(_defaultLimits with { MaxNestingDepth = 1 }).ExtractRecursivelyAsync(
                _workspace, CancellationToken.None, (path, _) => { reported.Add(path); return Task.CompletedTask; }));
        exception.Message.ShouldContain("nesting");
        reported.ShouldBe(["outer.zip"]);
        File.Exists(Path.Combine(_workspace, "outer", "inner.zip")).ShouldBeTrue();
    }

    [Fact]
    public async Task Extract_ArchiveNameCollidesWithStagedDirectory_PreservesStagedBytes()
    {
        // Reviewer's F1 reproduction: game.zip contains foo.rom (bytes A) and the workspace also
        // staged game/foo.rom (bytes B). Extraction must never write into the staged directory —
        // otherwise the JobItem recorded at game/foo.rom describes bytes A while move-mode cleanup
        // deletes the original whose bytes B never reached storage.
        var archiveBytes = IncompressibleBytes(2048, seed: 1);
        var stagedBytes = IncompressibleBytes(4096, seed: 2);
        WriteZip(Path.Combine(_workspace, "game.zip"), ("foo.rom", archiveBytes));
        Directory.CreateDirectory(Path.Combine(_workspace, "game"));
        File.WriteAllBytes(Path.Combine(_workspace, "game", "foo.rom"), stagedBytes);

        await CreateStep().ExtractRecursivelyAsync(_workspace, CancellationToken.None);

        // The staged file is untouched: the JobItem at game/foo.rom binds to exactly bytes B.
        File.ReadAllBytes(Path.Combine(_workspace, "game", "foo.rom")).ShouldBe(stagedBytes);
        // The archive's copy is processed from a fresh, collision-free directory.
        File.ReadAllBytes(Path.Combine(_workspace, "game.extracted", "foo.rom")).ShouldBe(archiveBytes);
        File.Exists(Path.Combine(_workspace, "game.zip")).ShouldBeFalse();
    }

    [Fact]
    public async Task Extract_CollisionSuffixAlsoTaken_ProbesUntilUnusedDirectory()
    {
        // Both the archive's base name (a staged extensionless FILE here) and the first suffix
        // candidate are taken: extraction probes to game.extracted-2 and touches neither.
        var archiveBytes = IncompressibleBytes(2048, seed: 1);
        var stagedFileBytes = IncompressibleBytes(1024, seed: 2);
        var stagedDirBytes = IncompressibleBytes(1024, seed: 3);
        WriteZip(Path.Combine(_workspace, "game.zip"), ("foo.rom", archiveBytes));
        File.WriteAllBytes(Path.Combine(_workspace, "game"), stagedFileBytes);
        Directory.CreateDirectory(Path.Combine(_workspace, "game.extracted"));
        File.WriteAllBytes(Path.Combine(_workspace, "game.extracted", "keep.rom"), stagedDirBytes);

        await CreateStep().ExtractRecursivelyAsync(_workspace, CancellationToken.None);

        File.ReadAllBytes(Path.Combine(_workspace, "game")).ShouldBe(stagedFileBytes);
        Directory.EnumerateFiles(Path.Combine(_workspace, "game.extracted"))
            .Select(Path.GetFileName).ShouldBe(["keep.rom"]);
        File.ReadAllBytes(Path.Combine(_workspace, "game.extracted-2", "foo.rom")).ShouldBe(archiveBytes);
    }

    [Theory]
    [InlineData("game/foo.rom", "game.extracted")]
    [InlineData("game/deep/foo.rom", "game.extracted")]
    [InlineData("game", "game.extracted")]
    [InlineData("game.extracted/keep.rom", "game")]
    [InlineData("other/foo.rom", "game")]
    public async Task Extract_ArchiveNamedLikeASourceReadInPlace_ExtractsBesideIt(string sourcePath, string expected)
    {
        // Copy mode reads non-archives from the source, so game/foo.rom is a journal key with no
        // workspace file. Extracting game.zip into game/ would give two inputs the same key.
        var archiveBytes = IncompressibleBytes(2048, seed: 1);
        WriteZip(Path.Combine(_workspace, "game.zip"), ("foo.rom", archiveBytes));

        var published = await CreateStep().ExtractRecursivelyAsync(_workspace, CancellationToken.None,
            recordArchiveRoots: true, sourcePaths: [sourcePath]);

        published.ShouldHaveSingleItem().Value.ShouldBe(expected);
        File.ReadAllBytes(Path.Combine(_workspace, expected, "foo.rom")).ShouldBe(archiveBytes);
        Directory.EnumerateFileSystemEntries(_workspace).Select(Path.GetFileName).ShouldBe([expected]);
    }

    [Fact]
    public async Task Extract_ArchiveWithinLimits_ExtractsAndRemovesArchive()
    {
        var content = IncompressibleBytes(4096);
        WriteZip(Path.Combine(_workspace, "game.zip"), ("game.rom", content));

        await CreateStep().ExtractRecursivelyAsync(_workspace, CancellationToken.None);

        File.Exists(Path.Combine(_workspace, "game.zip")).ShouldBeFalse();
        File.ReadAllBytes(Path.Combine(_workspace, "game", "game.rom")).ShouldBe(content);
    }

    [Fact]
    public async Task Extract_FreeSpaceBelowFloor_FailsBeforeExtracting()
    {
        WriteZip(Path.Combine(_workspace, "game.zip"), ("game.rom", IncompressibleBytes(64, seed: 7)));
        _driveInfo.AvailableFreeSpace.Returns(_defaultLimits.SpaceFloorBytes - 1);

        var ex = await Should.ThrowAsync<InvalidOperationException>(
            () => CreateStep().ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("Insufficient disk space");
        File.Exists(Path.Combine(_workspace, "game.zip")).ShouldBeTrue();
    }

    [Fact]
    public async Task Extract_JobWideEntryBudget_FailsWhenArchiveDeclaresMoreThanRemaining()
    {
        // Reviewer's F5 reproduction: per-archive limits alone let N archives multiply the import
        // ceiling. With a job-wide budget of 10 entries, three 6-entry archives must be refused
        // before extraction instead of extracting 18 files.
        foreach (string name in new[] { "a.zip", "b.zip", "c.zip" })
        {
            WriteZip(
                Path.Combine(_workspace, name),
                Enumerable.Range(0, 6).Select(i => ($"{i}.rom", IncompressibleBytes(64, seed: i))).ToArray());
        }
        var step = CreateStep(new ArchiveExtractionLimits { MaxTotalEntries = 10 });

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => step.ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("extraction budget");
        Directory.EnumerateDirectories(_workspace).ShouldBeEmpty();
        Directory.EnumerateFiles(_workspace, "*.zip").Count().ShouldBe(3);
    }

    [Fact]
    public async Task Extract_WorkspaceCannotFitEntryBudget_FailsPermanentlyBeforeExtractingAnyArchive()
    {
        // Each one-game zip costs three workspace entries: the staged archive, its extraction
        // directory and its file. Three of them need 9 entries, so a budget of 8 must reject the
        // workspace up front instead of extracting two archives and failing on the third.
        foreach (string name in new[] { "a.zip", "b.zip", "c.zip" })
            WriteZip(Path.Combine(_workspace, name), ("game.rom", IncompressibleBytes(64, seed: name[0])));
        var step = CreateStep(new ArchiveExtractionLimits { MaxTotalEntries = 8 });

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => step.ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("needs at least 9 workspace entries");
        ex.Message.ShouldContain("extraction budget of 8 entries");
        Directory.EnumerateFiles(_workspace, "*.zip").Count().ShouldBe(3);
        Directory.EnumerateDirectories(_workspace).ShouldBeEmpty();
        File.Exists(_workspace + ".extraction.json").ShouldBeFalse();
    }

    [Fact]
    public async Task Extract_NestedArchive_InheritsShrunkJobWideBudget()
    {
        // The budget must carry across extraction rounds: the staged outer archive, its extraction
        // directory and its 6 entries (5 roms + inner.zip) consume all 8, so the nested archive's
        // declared 5 entries must be refused on its own round, permanently.
        string innerPath = Path.Combine(_workspace, "inner.zip");
        WriteZip(
            innerPath,
            Enumerable.Range(0, 5).Select(i => ($"n{i}.rom", IncompressibleBytes(64, seed: 10 + i))).ToArray());
        byte[] innerBytes = File.ReadAllBytes(innerPath);
        File.Delete(innerPath);
        WriteZip(
            Path.Combine(_workspace, "outer.zip"),
            Enumerable.Range(0, 5)
                .Select(i => ($"o{i}.rom", IncompressibleBytes(64, seed: 20 + i)))
                .Append(("inner.zip", innerBytes))
                .ToArray());
        var step = CreateStep(new ArchiveExtractionLimits { MaxTotalEntries = 8 });

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => step.ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("inner.zip");
        ex.Message.ShouldContain("extraction budget");
        // The outer round ran within budget; the nested archive was refused before extraction.
        File.Exists(Path.Combine(_workspace, "outer.zip")).ShouldBeFalse();
        File.Exists(Path.Combine(_workspace, "outer", "inner.zip")).ShouldBeTrue();
    }

    [Fact]
    public async Task Extract_StagedFilesReduceEntryBudget_FailsWhenArchiveDeclaresMoreThanRemainder()
    {
        // Reviewer's F1''' reproduction: MaxTotalEntries is a WORKSPACE ceiling, so content
        // already staged must charge it up front. Eight staged files plus the archive itself
        // leave 1 of 10 entries — an archive declaring 5 must be refused instead of nearly
        // doubling the workspace entry count past the ceiling (8 + 1 + 1 + 5 = 15 entries).
        for (int i = 0; i < 8; i++)
        {
            File.WriteAllBytes(Path.Combine(_workspace, $"staged{i}.rom"), IncompressibleBytes(64, seed: 30 + i));
        }
        WriteZip(
            Path.Combine(_workspace, "game.zip"),
            Enumerable.Range(0, 5).Select(i => ($"{i}.rom", IncompressibleBytes(64, seed: 40 + i))).ToArray());
        var step = CreateStep(new ArchiveExtractionLimits { MaxTotalEntries = 10 });

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => step.ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("needs at least 15 workspace entries");
        // Refused by the workspace preflight: the archive is intact and nothing was extracted.
        File.Exists(Path.Combine(_workspace, "game.zip")).ShouldBeTrue();
        Directory.Exists(Path.Combine(_workspace, "game")).ShouldBeFalse();
    }

    [Fact]
    public async Task Extract_StagedContentAtCeiling_FailsOnFirstArchive()
    {
        // Staged content alone meets the ceiling (2 files + the archive = MaxTotalEntries), so
        // the workspace must be refused before the first archive is extracted.
        File.WriteAllBytes(Path.Combine(_workspace, "staged0.rom"), IncompressibleBytes(64, seed: 50));
        File.WriteAllBytes(Path.Combine(_workspace, "staged1.rom"), IncompressibleBytes(64, seed: 51));
        WriteZip(Path.Combine(_workspace, "game.zip"), ("game.rom", IncompressibleBytes(64, seed: 52)));
        var step = CreateStep(new ArchiveExtractionLimits { MaxTotalEntries = 3 });

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => step.ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("extraction budget of 3 entries");
        File.Exists(Path.Combine(_workspace, "game.zip")).ShouldBeTrue();
    }

    [Fact]
    public async Task Extract_StagedDirectoriesChargeEntryCeiling()
    {
        // Directories are staged inodes too: an empty staged directory, the archive, its
        // extraction directory and 5 declared entries need 8 of 7 entries, so the workspace is
        // refused. If only files counted, the 7 entries would fit and extraction would succeed.
        Directory.CreateDirectory(Path.Combine(_workspace, "staged-dir"));
        WriteZip(
            Path.Combine(_workspace, "game.zip"),
            Enumerable.Range(0, 5).Select(i => ($"{i}.rom", IncompressibleBytes(64, seed: 60 + i))).ToArray());
        var step = CreateStep(new ArchiveExtractionLimits { MaxTotalEntries = 7 });

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => step.ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("needs at least 8 workspace entries");
        Directory.Exists(Path.Combine(_workspace, "game")).ShouldBeFalse();
    }

    [Fact]
    public async Task Extract_StagedContentPlusExtractionExactlyAtCeiling_Succeeds()
    {
        // The reduced budget is exact, not padded: 3 staged files + the archive leave 6 of 10
        // entries and the archive consumes exactly 6 (extraction directory + 5 files).
        for (int i = 0; i < 3; i++)
        {
            File.WriteAllBytes(Path.Combine(_workspace, $"staged{i}.rom"), IncompressibleBytes(64, seed: 70 + i));
        }
        WriteZip(
            Path.Combine(_workspace, "game.zip"),
            Enumerable.Range(0, 5).Select(i => ($"{i}.rom", IncompressibleBytes(64, seed: 80 + i))).ToArray());
        var step = CreateStep(new ArchiveExtractionLimits { MaxTotalEntries = 10 });

        await step.ExtractRecursivelyAsync(_workspace, CancellationToken.None);

        File.Exists(Path.Combine(_workspace, "game.zip")).ShouldBeFalse();
        Directory.EnumerateFiles(Path.Combine(_workspace, "game")).Count().ShouldBe(5);
    }

    [Fact]
    public async Task Extract_ArchiveWithCollidingEntryPaths_FailsWithNamedCollisionError()
    {
        // Reviewer's F2''' reproduction: duplicate entry names normalize to one extracted path;
        // the archive must be rejected with the named collision error instead of the second
        // entry silently overwriting the first's bytes.
        WriteZip(
            Path.Combine(_workspace, "game.zip"),
            ("payload.rom", IncompressibleBytes(64, seed: 90)),
            ("payload.rom", IncompressibleBytes(64, seed: 91)));

        var ex = await Should.ThrowAsync<InvalidOperationException>(
            () => CreateStep().ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("game.zip");
        ex.Message.ShouldContain("payload.rom");
        ex.Message.ShouldContain("same extracted path");
    }

    [Fact]
    public async Task Extract_ParentComponentCollision_ReportsLogicalEntryWithoutWorkspacePath()
    {
        WriteZip(
            Path.Combine(_workspace, "game.zip"),
            ("a", IncompressibleBytes(64, seed: 92)),
            ("a/b.rom", IncompressibleBytes(64, seed: 93)));

        var ex = await Should.ThrowAsync<InvalidOperationException>(
            () => CreateStep().ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("a/b.rom");
        ex.Message.ShouldNotContain(_workspace);
    }

    [Fact]
    public async Task Extract_LyingExtractorOverdrawsEntryBudget_StopsAtBudgetBoundary()
    {
        // Declared totals are advisory; the budget must be charged by actual output as it is
        // created. Lying enumeration is not constructible with real zips, so a stub extractor
        // declares 1 entry but tries to write 3 files against the 2 entries remaining after the
        // staged archive charged the ceiling — extraction must stop at the boundary (one file:
        // the extraction directory consumed the other entry) instead of landing all 3 files and
        // detecting the overdraw afterwards.
        File.WriteAllBytes(Path.Combine(_workspace, "liar.lie"), IncompressibleBytes(128, seed: 5));
        var step = CreateStep(
            new ArchiveExtractionLimits { MaxTotalEntries = 3 },
            additionalExtractor: new LyingArchiveExtractor());

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => step.ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("liar.lie");
        ex.Message.ShouldContain("extraction budget");
        Directory.EnumerateFiles(Path.Combine(_workspace, "liar")).Count().ShouldBe(1);
    }

    [Fact]
    public async Task Extract_LyingExtractorOverdrawsByteBudget_StopsWritingAtBudgetBoundary()
    {
        // The byte budget must be enforced AS bytes are written, not after extraction completes:
        // an extractor declaring 64 bytes but writing 3 x 256 in 32-byte chunks against a
        // 100-byte budget must halt at the boundary instead of filling the volume first.
        const long byteBudget = 100;
        const int chunkBytes = 32;
        var limits = new ArchiveExtractionLimits { SpaceFloorBytes = 1_024 };
        _driveInfo.AvailableFreeSpace.Returns(limits.SpaceFloorBytes + byteBudget);
        File.WriteAllBytes(Path.Combine(_workspace, "liar.lie"), IncompressibleBytes(128, seed: 5));
        var step = CreateStep(
            limits,
            additionalExtractor: new LyingArchiveExtractor(
                declaredUncompressedBytes: 64,
                actualFileCount: 3,
                actualFileBytes: 256,
                writeChunkBytes: chunkBytes));

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => step.ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("liar.lie");
        ex.Message.ShouldContain("extraction budget");
        long bytesOnDisk = Directory
            .EnumerateFiles(Path.Combine(_workspace, "liar"), "*", SearchOption.AllDirectories)
            .Sum(path => new FileInfo(path).Length);
        bytesOnDisk.ShouldBeLessThanOrEqualTo(byteBudget + chunkBytes);
    }

    [Fact]
    public async Task Extract_DirectoryEntriesChargeEntryBudgetAcrossArchives_FailsWithNamedError()
    {
        // Directory entries consume inodes and must count against the job-wide entry budget just
        // like files. With a budget of 10, two 6-directory archives (16 entries with the staged
        // archives and their extraction directories) must be refused instead of creating 12.
        (string, byte[])[] directoryEntries = Enumerable.Range(0, 6)
            .Select(i => ($"d{i}/", Array.Empty<byte>()))
            .ToArray();
        WriteZip(Path.Combine(_workspace, "a.zip"), directoryEntries);
        WriteZip(Path.Combine(_workspace, "b.zip"), directoryEntries);
        var step = CreateStep(new ArchiveExtractionLimits { MaxTotalEntries = 10 });

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => step.ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("needs at least 16 workspace entries");
        Directory.EnumerateDirectories(_workspace).ShouldBeEmpty();
    }

    [Fact]
    public async Task Extract_ImplicitParentDirectories_ChargeEntryBudget()
    {
        // A file entry at a/b/c/file.rom creates three implicit parent directories plus the
        // extraction root — inodes that must charge the budget alongside the file, so a 3-entry
        // budget is exceeded before the file is written.
        WriteZip(Path.Combine(_workspace, "game.zip"), ("a/b/c/file.rom", IncompressibleBytes(64, seed: 8)));
        var step = CreateStep(new ArchiveExtractionLimits { MaxTotalEntries = 3 });

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => step.ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("game.zip");
        ex.Message.ShouldContain("extraction budget");
    }

    [Fact]
    public async Task Extract_FreeSpaceShrinksBetweenArchives_ReclampsByteBudgetToCurrentSpace()
    {
        // The byte budget captured at job start must not survive another job consuming the
        // volume: free space shrinks between archive 1 and archive 2 (still above the floor), so
        // archive 2's effective budget must clamp to current free space minus the floor and
        // refuse a formerly-affordable archive.
        var limits = new ArchiveExtractionLimits { SpaceFloorBytes = 1_000 };
        var contentA = IncompressibleBytes(4096, seed: 11);
        var contentB = IncompressibleBytes(4096, seed: 12);
        WriteZip(Path.Combine(_workspace, "a.zip"), ("a.rom", contentA));
        WriteZip(Path.Combine(_workspace, "b.zip"), ("b.rom", contentB));
        _driveInfo.AvailableFreeSpace.Returns(
            1_000_000, 1_000_000, limits.SpaceFloorBytes + contentB.Length - 1);

        var ex = await Should.ThrowAsync<JobPermanentFailureException>(
            () => CreateStep(limits).ExtractRecursivelyAsync(_workspace, CancellationToken.None));

        ex.Message.ShouldContain("b.zip");
        ex.Message.ShouldContain("extraction space budget");
        // Archive 1 extracted normally against the un-shrunk budget.
        File.ReadAllBytes(Path.Combine(_workspace, "a", "a.rom")).ShouldBe(contentA);
        File.Exists(Path.Combine(_workspace, "b.zip")).ShouldBeTrue();
    }

    [Fact]
    public async Task Extract_ArchiveAppearingAtRootMidRun_IsNotRescannedOrExtracted()
    {
        // The workspace root is scanned exactly once; each later round scans only the extraction
        // directories created by the previous round. An archive that appears at the root mid-run
        // is therefore never picked up — proving the whole-workspace rescans are gone.
        File.WriteAllBytes(Path.Combine(_workspace, "seed.plant"), IncompressibleBytes(64, seed: 6));
        var step = CreateStep(additionalExtractor: new RootPlantingArchiveExtractor(_workspace));

        await step.ExtractRecursivelyAsync(_workspace, CancellationToken.None);

        File.Exists(Path.Combine(_workspace, "planted.zip")).ShouldBeTrue();
        Directory.Exists(Path.Combine(_workspace, "planted")).ShouldBeFalse();
    }

    /// <summary>Extractor whose enumeration under-reports the output it actually writes.</summary>
    private sealed class LyingArchiveExtractor(
        long declaredUncompressedBytes = 1,
        int actualFileCount = 3,
        int actualFileBytes = 64,
        int writeChunkBytes = 64) : IArchiveExtractor
    {
        public IReadOnlyList<string> SupportedExtensions => [".lie"];

        public bool CanHandle(string filename) =>
            filename.EndsWith(".lie", StringComparison.OrdinalIgnoreCase);

        public async IAsyncEnumerable<ArchiveEntry> EnumerateAsync(
            Stream archiveStream,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            yield return new ArchiveEntry(
                "declared.rom",
                CompressedSize: 1,
                UncompressedSize: declaredUncompressedBytes,
                IsDirectory: false);
            await Task.CompletedTask;
        }

        public Task<Stream> ExtractAsync(
            Stream archiveStream, string entryPath, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public async Task<IReadOnlyList<ExtractedEntry>> ExtractAllAsync(
            Stream archiveStream,
            string targetDirectory,
            IExtractionQuota quota,
            CancellationToken cancellationToken = default)
        {
            var chunk = new byte[writeChunkBytes];
            var entries = new List<ExtractedEntry>();
            for (int i = 0; i < actualFileCount; i++)
            {
                if (!quota.TryChargeEntry())
                {
                    throw new ExtractionQuotaExceededException("Entry budget exhausted.");
                }

                string path = Path.Combine(targetDirectory, $"actual{i}.rom");
                await using var output = new QuotaEnforcingStream(File.Create(path), quota);
                for (int written = 0; written < actualFileBytes; written += writeChunkBytes)
                {
                    int count = Math.Min(writeChunkBytes, actualFileBytes - written);
                    await output.WriteAsync(chunk.AsMemory(0, count), cancellationToken);
                }

                entries.Add(new ExtractedEntry($"actual{i}.rom", path, Size: actualFileBytes, IsDirectory: false));
            }

            return entries;
        }
    }

    /// <summary>Extractor that plants a new zip at the workspace root while extracting.</summary>
    private sealed class RootPlantingArchiveExtractor(string workspaceRoot) : IArchiveExtractor
    {
        public IReadOnlyList<string> SupportedExtensions => [".plant"];

        public bool CanHandle(string filename) =>
            filename.EndsWith(".plant", StringComparison.OrdinalIgnoreCase);

        public async IAsyncEnumerable<ArchiveEntry> EnumerateAsync(
            Stream archiveStream,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            yield return new ArchiveEntry("payload.rom", CompressedSize: 8, UncompressedSize: 8, IsDirectory: false);
            await Task.CompletedTask;
        }

        public Task<Stream> ExtractAsync(
            Stream archiveStream, string entryPath, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public async Task<IReadOnlyList<ExtractedEntry>> ExtractAllAsync(
            Stream archiveStream,
            string targetDirectory,
            IExtractionQuota quota,
            CancellationToken cancellationToken = default)
        {
            quota.TryChargeEntry().ShouldBeTrue();
            string payloadPath = Path.Combine(targetDirectory, "payload.rom");
            await using (var output = new QuotaEnforcingStream(File.Create(payloadPath), quota))
            {
                await output.WriteAsync(new byte[8], cancellationToken);
            }

            WriteZip(Path.Combine(workspaceRoot, "planted.zip"), ("p.rom", new byte[8]));
            return [new ExtractedEntry("payload.rom", payloadPath, Size: 8, IsDirectory: false)];
        }
    }
}
