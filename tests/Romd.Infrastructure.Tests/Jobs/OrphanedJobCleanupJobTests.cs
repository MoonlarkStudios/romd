using System.Collections.Concurrent;
using Hangfire;
using Hangfire.Server;
using Hangfire.Storage;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Application.Common.Configuration;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs;
using Shouldly;
using Xunit;
using HangfireJob = Hangfire.Common.Job;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed class OrphanedJobCleanupJobTests : IDisposable
{
    private readonly string _allowedRoot;
    private readonly string _dataDirectory;
    private readonly IJobItemRepository _jobItems = Substitute.For<IJobItemRepository>();
    private readonly IUploadJobRepository _jobRepo = Substitute.For<IUploadJobRepository>();
    private readonly IJobRepository _allJobs = Substitute.For<IJobRepository>();
    private readonly IRomdOptions _options = Substitute.For<IRomdOptions>();
    private readonly string _sourceRoot;
    private readonly string _tempRoot;
    private readonly MutableTimeProvider _timeProvider = new();
    private readonly RecordingLogger _sweepLogger = new();

    public OrphanedJobCleanupJobTests()
    {
        _tempRoot = Directory.CreateTempSubdirectory("romd-orphancleanup-").FullName;
        _dataDirectory = Path.Combine(_tempRoot, "data");
        _allowedRoot = Path.Combine(_tempRoot, "allowed");
        _sourceRoot = Path.Combine(_allowedRoot, "source");
        Directory.CreateDirectory(Path.Combine(_dataDirectory, "temp", "jobs"));
        Directory.CreateDirectory(_sourceRoot);
        _options.DataDirectory.Returns(_dataDirectory);
        _options.AllowedImportPaths.Returns([_allowedRoot]);
        _jobRepo.FailStaleJobsAsync(Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>()).Returns(0);
        _jobItems.GetAllByJobAsync(Arg.Any<Guid>(), Arg.Any<CancellationToken>())
            .Returns<IReadOnlyList<JobItemView>>([]);
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(_tempRoot, true);
        }
        catch
        {
            // Best-effort cleanup.
        }
    }

    private OrphanedJobCleanupJob CreateSweep()
    {
        var services = new ServiceCollection();
        services.AddSingleton(_jobRepo);
        services.AddSingleton(_allJobs);
        services.AddScoped(_ => new ImportSourceCleanup(
            _options, new PathValidator(_options), _jobItems, NullLogger<ImportSourceCleanup>.Instance));
        var provider = services.BuildServiceProvider();

        return new OrphanedJobCleanupJob(
            _options, provider, _timeProvider, _sweepLogger);
    }

    private static PerformContext CreatePerformContext()
    {
        var cancellationToken = Substitute.For<IJobCancellationToken>();
        cancellationToken.ShutdownToken.Returns(CancellationToken.None);
        return new PerformContext(
            Substitute.For<JobStorage>(),
            Substitute.For<IStorageConnection>(),
            new BackgroundJob(
                "1",
                HangfireJob.FromExpression<OrphanedJobCleanupJob>(job => job.ExecuteAsync(null!)),
                DateTime.UtcNow),
            cancellationToken);
    }

    private UploadJob StubJob(Guid jobId, UploadPhase phase, bool move = true, DateTimeOffset? completedAt = null)
    {
        var job = UploadJob.Rehydrate(
            jobId, Guid.NewGuid(), "source/", null, phase, null,
            datsDiscovered: 0, romsDiscovered: 0, datsProcessed: 0, datsSucceeded: 0,
            romsProcessed: 0, romsIngested: 0, romsDeduplicated: 0, romsRejected: 0,
            maxParallelRoms: 4, allowUnidentified: false, archiveOnly: false,
            importSourcePath: _sourceRoot, importMove: move, currentItem: null, errors: [],
            createdAt: DateTimeOffset.UtcNow, startedAt: DateTimeOffset.UtcNow,
            completedAt: completedAt ?? DateTimeOffset.UtcNow, isArchived: false, archivedAt: null,
            createdByUserId: null);
        _jobRepo.GetByIdAsync(jobId, Arg.Any<CancellationToken>()).Returns(job);
        _allJobs.GetByIdAsync(jobId, Arg.Any<CancellationToken>()).Returns(job);
        return job;
    }

    private async Task<(string SourceFile, string ManifestPath)> StageManifestAsync(
        Guid jobId, int version = ImportManifest.CurrentVersion, bool move = true)
    {
        string sourceFile = Path.Combine(_sourceRoot, "game.rom");
        await File.WriteAllTextAsync(sourceFile, "content");
        var info = new FileInfo(sourceFile);
        string manifestPath = ImportManifest.PathFor(_dataDirectory, jobId);
        await ImportManifest.WriteAsync(
            manifestPath,
            new ImportManifest(
                version, _allowedRoot, "source", move,
                [new ImportManifestEntry("source/game.rom", "game.rom", info.Length, info.LastWriteTimeUtc)]),
            CancellationToken.None);
        return (sourceFile, manifestPath);
    }

    private void SetIngestedJobItem(Guid jobId)
    {
        _jobItems.GetAllByJobAsync(jobId, Arg.Any<CancellationToken>())
            .Returns<IReadOnlyList<JobItemView>>([
                new JobItemView
                {
                    Id = Guid.NewGuid(),
                    JobId = jobId,
                    Kind = JobItemKind.Rom,
                    FileName = "game.rom",
                    SizeBytes = 1,
                    Outcome = JobItemOutcome.Ingested,
                    MatchedTitles = [],
                    CreatedAt = DateTimeOffset.UtcNow
                }
            ]);
    }

    [Theory]
    [InlineData(2)]
    [InlineData(3)]
    public async Task Execute_ManifestForPersistedCompletedJob_RunsCleanupOnSweep(int version)
    {
        // Durable backstop: a crash after the Completed save but before cleanup leaves the
        // manifest behind; the sweep must finish the job's move by re-reading persisted state,
        // including a version 2 manifest written before the upgrade.
        Guid jobId = Guid.NewGuid();
        var (sourceFile, manifestPath) = await StageManifestAsync(jobId, version);
        StubJob(jobId, UploadPhase.Completed);
        SetIngestedJobItem(jobId);

        await CreateSweep().ExecuteAsync(CreatePerformContext());

        File.Exists(sourceFile).ShouldBeFalse();
        File.Exists(manifestPath).ShouldBeFalse();
    }

    [Theory]
    [InlineData(UploadPhase.CompletedWithErrors)]
    [InlineData(UploadPhase.Failed)]
    [InlineData(UploadPhase.Cancelled)]
    public async Task Execute_ManifestForOtherTerminalJob_DeletesManifestAndRetainsSources(UploadPhase phase)
    {
        Guid jobId = Guid.NewGuid();
        var (sourceFile, manifestPath) = await StageManifestAsync(jobId);
        StubJob(jobId, phase);
        SetIngestedJobItem(jobId);

        await CreateSweep().ExecuteAsync(CreatePerformContext());

        File.Exists(sourceFile).ShouldBeTrue();
        File.Exists(manifestPath).ShouldBeFalse();
    }

    [Fact]
    public async Task Execute_ManifestForNonTerminalJob_IsRetained()
    {
        Guid jobId = Guid.NewGuid();
        var (sourceFile, manifestPath) = await StageManifestAsync(jobId);
        StubJob(jobId, UploadPhase.IngestingRoms);
        SetIngestedJobItem(jobId);

        await CreateSweep().ExecuteAsync(CreatePerformContext());

        File.Exists(sourceFile).ShouldBeTrue();
        File.Exists(manifestPath).ShouldBeTrue();
    }

    [Fact]
    public async Task Execute_OldActiveManifest_StillEnablesSafeMoveAfterCompletion()
    {
        Guid jobId = Guid.NewGuid();
        var (sourceFile, manifestPath) = await StageManifestAsync(jobId);
        StubJob(jobId, UploadPhase.IngestingRoms);
        _timeProvider.UtcNow = DateTimeOffset.UtcNow.AddHours(5);
        var sweep = CreateSweep();

        await sweep.ExecuteAsync(CreatePerformContext());

        File.Exists(sourceFile).ShouldBeTrue();
        File.Exists(manifestPath).ShouldBeTrue();

        // The source mount disappeared during the long run. Completion still gets
        // a cleanup retry window, then the unchanged original can be safely removed.
        string offlineSource = sourceFile + ".offline";
        File.Move(sourceFile, offlineSource);
        StubJob(jobId, UploadPhase.Completed, completedAt: _timeProvider.UtcNow);
        SetIngestedJobItem(jobId);
        await sweep.ExecuteAsync(CreatePerformContext());
        File.Exists(manifestPath).ShouldBeTrue();

        File.Move(offlineSource, sourceFile);
        await sweep.ExecuteAsync(CreatePerformContext());

        File.Exists(sourceFile).ShouldBeFalse();
        File.Exists(manifestPath).ShouldBeFalse();
    }

    [Fact]
    public async Task Execute_CompletedJobWithSourceNotVisible_KeepsManifestThenAgesOut()
    {
        // Split-host semantics: sources invisible from this host are retried per sweep and the
        // manifest is only discarded by the bounded age-out.
        Guid jobId = Guid.NewGuid();
        var (sourceFile, manifestPath) = await StageManifestAsync(jobId);
        File.Delete(sourceFile);
        StubJob(jobId, UploadPhase.Completed);
        SetIngestedJobItem(jobId);
        var sweep = CreateSweep();

        await sweep.ExecuteAsync(CreatePerformContext());
        File.Exists(manifestPath).ShouldBeTrue();

        _timeProvider.UtcNow = DateTimeOffset.UtcNow.AddHours(5);
        await sweep.ExecuteAsync(CreatePerformContext());
        File.Exists(manifestPath).ShouldBeFalse();
    }

    [Theory]
    [InlineData(true, "must be removed manually")]
    [InlineData(false, "copy imports leave source files in place")]
    public async Task Execute_AgedOutManifestWithoutJob_WarnsForItsImportMode(bool move, string expected)
    {
        // A manifest whose job row is gone ages out; only a move import leaves originals to remove.
        Guid jobId = Guid.NewGuid();
        var (sourceFile, manifestPath) = await StageManifestAsync(jobId, move: move);
        _timeProvider.UtcNow = DateTimeOffset.UtcNow.AddHours(5);

        await CreateSweep().ExecuteAsync(CreatePerformContext());

        File.Exists(manifestPath).ShouldBeFalse();
        File.Exists(sourceFile).ShouldBeTrue();
        string warning = _sweepLogger.Entries.Where(entry => entry.Contains("Aging out")).ShouldHaveSingleItem();
        warning.ShouldContain(expected);
        warning.Contains("must be removed manually").ShouldBe(move);
    }

    [Theory]
    [InlineData(UploadPhase.Extracting)]
    [InlineData(UploadPhase.IngestingRoms)]
    [InlineData(UploadPhase.Pending)]
    [InlineData(UploadPhase.Completed)]
    public async Task Execute_OldWorkspace_RequiresTerminalJobAndNoExecutionOwner(UploadPhase phase)
    {
        var jobId = Guid.NewGuid();
        StubJob(jobId, phase, move: false);
        string workspace = Path.Combine(_dataDirectory, "temp", "jobs", jobId.ToString("N"));
        Directory.CreateDirectory(workspace);
        await File.WriteAllTextAsync(Path.Combine(workspace, "source.zip"), "retained");
        await File.WriteAllTextAsync(workspace + ".extraction.json", "checkpoint");
        await File.WriteAllTextAsync(workspace + ".copies.json", "copy journal");
        Directory.CreateDirectory(workspace + ".partials");
        await File.WriteAllTextAsync(Path.Combine(workspace + ".partials", "copy"), "partial copy");
        _timeProvider.UtcNow = DateTimeOffset.UtcNow.AddHours(5);
        var sweep = CreateSweep();
        await using (var executionLock = await JobWorkspace.AcquireExecutionLockAsync(_dataDirectory, jobId, default))
        {
            await sweep.ExecuteAsync(CreatePerformContext());
            Directory.Exists(workspace).ShouldBeTrue();
            File.Exists(workspace + ".extraction.json").ShouldBeTrue();
            Directory.Exists(workspace + ".partials").ShouldBeTrue();
        }
        await sweep.ExecuteAsync(CreatePerformContext());
        Directory.Exists(workspace).ShouldBe(phase != UploadPhase.Completed);
        File.Exists(workspace + ".extraction.json").ShouldBe(phase != UploadPhase.Completed);
        File.Exists(workspace + ".copies.json").ShouldBe(phase != UploadPhase.Completed);
        Directory.Exists(workspace + ".partials").ShouldBe(phase != UploadPhase.Completed);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Execute_PartialCopiesWithoutWorkspace_RetainsActiveAndCleansTerminal(bool terminal)
    {
        var id = Guid.NewGuid();
        StubJob(id, terminal ? UploadPhase.Completed : UploadPhase.Copying, move: true);
        string partials = Path.Combine(_dataDirectory, "temp", "jobs", id.ToString("N") + ".partials");
        Directory.CreateDirectory(partials);
        await File.WriteAllTextAsync(Path.Combine(partials, "copy"), "partial copy");
        await CreateSweep().ExecuteAsync(CreatePerformContext());
        Directory.Exists(partials).ShouldBe(!terminal);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Execute_JournalWithoutWorkspace_RetainsActiveAndCleansTerminal(bool terminal)
    {
        var id = Guid.NewGuid();
        StubJob(id, terminal ? UploadPhase.Completed : UploadPhase.Extracting, move: false);
        string workspace = Path.Combine(_dataDirectory, "temp", "jobs", id.ToString("N"));
        await File.WriteAllTextAsync(workspace + ".extraction.json", "checkpoint");
        await File.WriteAllTextAsync(workspace + ".extraction.json.pending", "partial checkpoint");
        await File.WriteAllTextAsync(workspace + ".copies.json", "copy journal");
        await File.WriteAllTextAsync(workspace + ".copies.json.pending", "partial copy journal");
        await CreateSweep().ExecuteAsync(CreatePerformContext());
        File.Exists(workspace + ".extraction.json").ShouldBe(!terminal);
        File.Exists(workspace + ".extraction.json.pending").ShouldBe(!terminal);
        File.Exists(workspace + ".copies.json").ShouldBe(!terminal);
        File.Exists(workspace + ".copies.json.pending").ShouldBe(!terminal);
    }

    private sealed class MutableTimeProvider : TimeProvider
    {
        public DateTimeOffset UtcNow { get; set; } = DateTimeOffset.UtcNow;

        public override DateTimeOffset GetUtcNow() => UtcNow;
    }

    private sealed class RecordingLogger : ILogger<OrphanedJobCleanupJob>
    {
        private readonly ConcurrentQueue<string> _entries = new();

        public IReadOnlyCollection<string> Entries => _entries.ToArray();

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter) => _entries.Enqueue(formatter(state, exception));
    }
}
