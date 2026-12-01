using System.IO.Abstractions;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Application.Common.Configuration;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Tests.Helpers;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed class ExportArtifactCleanupJobTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 4, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task ExecuteAsync_ExpiredArtifact_DeletesBeforeTransactionAndCommitsWithCapturedCutoff()
    {
        using var directory = new TemporaryDirectory();
        string path = await directory.CreateArtifactAsync();
        var artifact = new ExpiredExportArtifact(Guid.NewGuid(), path);
        var store = Substitute.For<IExportArtifactCleanupStore>();
        var unitOfWork = Substitute.For<IUnitOfWork>();
        var transaction = Substitute.For<ITransaction>();
        var clock = new ManualTimeProvider(Now);
        var cutoff = Now.AddHours(-24);
        var clearedAt = Now.AddMinutes(5);
        bool transactionOpened = false;
        bool pointerStaged = false;
        store.GetExpiredArtifactsAsync(cutoff, CancellationToken.None).Returns(new[] { artifact });
        unitOfWork.BeginTransactionAsync(CancellationToken.None).Returns(_ =>
        {
            File.Exists(path).ShouldBeFalse();
            transactionOpened = true;
            clock.SetUtcNow(clearedAt);
            return Task.FromResult(transaction);
        });
        store.ClearExpiredArtifactStagedAsync(artifact.JobId, path, cutoff, clearedAt, CancellationToken.None)
            .Returns(_ =>
            {
                transactionOpened.ShouldBeTrue();
                File.Exists(path).ShouldBeFalse();
                pointerStaged = true;
                return Task.FromResult(true);
            });
        transaction.CommitAsync(CancellationToken.None).Returns(_ =>
        {
            pointerStaged.ShouldBeTrue();
            return Task.CompletedTask;
        });
        var job = NewJob(store, unitOfWork, clock);

        await job.ExecuteAsync(CancellationToken.None);

        File.Exists(path).ShouldBeFalse();
        await store.Received(1).ClearExpiredArtifactStagedAsync(
            artifact.JobId, path, cutoff, clearedAt, CancellationToken.None);
        await transaction.Received(1).CommitAsync(CancellationToken.None);
        await transaction.Received(1).DisposeAsync();
    }

    [Fact]
    public async Task ExecuteAsync_MissingArtifactAndChangedPointer_CompletesConditionalCleanupWithoutError()
    {
        using var directory = new TemporaryDirectory();
        string path = Path.Combine(directory.DirectoryPath, "missing.zip");
        var artifact = new ExpiredExportArtifact(Guid.NewGuid(), path);
        var store = Substitute.For<IExportArtifactCleanupStore>();
        var unitOfWork = Substitute.For<IUnitOfWork>();
        var transaction = Substitute.For<ITransaction>();
        var cutoff = Now.AddHours(-24);
        store.GetExpiredArtifactsAsync(cutoff, CancellationToken.None).Returns(new[] { artifact });
        unitOfWork.BeginTransactionAsync(CancellationToken.None).Returns(transaction);
        store.ClearExpiredArtifactStagedAsync(artifact.JobId, path, cutoff, Now, CancellationToken.None)
            .Returns(false);
        var job = NewJob(store, unitOfWork, new ManualTimeProvider(Now));

        await Should.NotThrowAsync(() => job.ExecuteAsync(CancellationToken.None));

        await store.Received(1).ClearExpiredArtifactStagedAsync(
            artifact.JobId, path, cutoff, Now, CancellationToken.None);
        await transaction.Received(1).CommitAsync(CancellationToken.None);
        File.Exists(path).ShouldBeFalse();
    }

    [Fact]
    public async Task ExecuteAsync_CancelledAfterDiscovery_PreservesFileWithoutOpeningTransaction()
    {
        using var directory = new TemporaryDirectory();
        string path = await directory.CreateArtifactAsync();
        var artifact = new ExpiredExportArtifact(Guid.NewGuid(), path);
        var store = Substitute.For<IExportArtifactCleanupStore>();
        var unitOfWork = Substitute.For<IUnitOfWork>();
        using var cancellation = new CancellationTokenSource();
        store.GetExpiredArtifactsAsync(Now.AddHours(-24), cancellation.Token).Returns(_ =>
        {
            cancellation.Cancel();
            return Task.FromResult<IReadOnlyList<ExpiredExportArtifact>>([artifact]);
        });
        var job = NewJob(store, unitOfWork, new ManualTimeProvider(Now));

        var error = await Should.ThrowAsync<OperationCanceledException>(() => job.ExecuteAsync(cancellation.Token));

        error.CancellationToken.ShouldBe(cancellation.Token);
        (await File.ReadAllTextAsync(path)).ShouldBe("export");
        await unitOfWork.DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
        await store.DidNotReceiveWithAnyArgs().ClearExpiredArtifactStagedAsync(default, default!, default, default, default);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExecuteAsync_DatabaseBoundaryFailsAfterDeletion_RetryWithMissingFileCommits(bool failCommit)
    {
        using var directory = new TemporaryDirectory();
        string path = await directory.CreateArtifactAsync();
        var artifact = new ExpiredExportArtifact(Guid.NewGuid(), path);
        var store = Substitute.For<IExportArtifactCleanupStore>();
        var unitOfWork = Substitute.For<IUnitOfWork>();
        var firstTransaction = Substitute.For<ITransaction>();
        var retryTransaction = Substitute.For<ITransaction>();
        var failure = new IOException("Export cleanup persistence unavailable.");
        var cutoff = Now.AddHours(-24);
        int transactions = 0;
        int pointerAttempts = 0;
        store.GetExpiredArtifactsAsync(cutoff, CancellationToken.None).Returns(new[] { artifact });
        unitOfWork.BeginTransactionAsync(CancellationToken.None).Returns(_ =>
        {
            File.Exists(path).ShouldBeFalse();
            return Task.FromResult(++transactions == 1 ? firstTransaction : retryTransaction);
        });
        store.ClearExpiredArtifactStagedAsync(artifact.JobId, path, cutoff, Now, CancellationToken.None)
            .Returns(_ => ++pointerAttempts == 1 && !failCommit
                ? Task.FromException<bool>(failure)
                : Task.FromResult(true));
        if (failCommit)
            firstTransaction.CommitAsync(CancellationToken.None).Returns(Task.FromException(failure));
        var job = NewJob(store, unitOfWork, new ManualTimeProvider(Now));

        (await Should.ThrowAsync<IOException>(() => job.ExecuteAsync(CancellationToken.None)))
            .ShouldBeSameAs(failure);

        File.Exists(path).ShouldBeFalse();
        await firstTransaction.Received(1).DisposeAsync();
        await firstTransaction.Received(failCommit ? 1 : 0).CommitAsync(CancellationToken.None);

        await job.ExecuteAsync(CancellationToken.None);

        await store.Received(2).ClearExpiredArtifactStagedAsync(
            artifact.JobId, path, cutoff, Now, CancellationToken.None);
        await retryTransaction.Received(1).CommitAsync(CancellationToken.None);
        await retryTransaction.Received(1).DisposeAsync();
        transactions.ShouldBe(2);
        File.Exists(path).ShouldBeFalse();
    }

    public enum OwningJob
    {
        Running,
        FinishedWithAnotherArtifact,
        FinishedWithoutArtifact,
        FinishedWithThisArtifact,
        Purged
    }

    [Theory]
    [InlineData(OwningJob.Running, false)]
    [InlineData(OwningJob.FinishedWithAnotherArtifact, true)]
    [InlineData(OwningJob.FinishedWithoutArtifact, true)]
    [InlineData(OwningJob.FinishedWithThisArtifact, false)]
    [InlineData(OwningJob.Purged, true)]
    public async Task ExecuteAsync_AttemptFileFarOlderThanCutoff_DeletedOnlyWhenUnreferencedAndItsJobIsOver(
        OwningJob owner, bool deleted)
    {
        using var directory = new TemporaryDirectory();
        var jobId = Guid.NewGuid();
        string path = await directory.CreateAttemptAsync(jobId, lastWrite: Now.AddDays(-30));
        var store = Substitute.For<IExportArtifactCleanupStore>();
        store.GetArtifactStatesAsync(
                Arg.Is<IReadOnlyCollection<Guid>>(ids => ids.SequenceEqual(new[] { jobId })), CancellationToken.None)
            .Returns(owner switch
            {
                OwningJob.Running => [new ExportJobArtifactState(jobId, IsTerminal: false, ExportPath: null)],
                OwningJob.FinishedWithAnotherArtifact =>
                    [new(jobId, IsTerminal: true, Path.Combine(directory.ExportsPath, $"{jobId:N}-{Guid.NewGuid():N}.zip"))],
                OwningJob.FinishedWithoutArtifact => [new(jobId, IsTerminal: true, ExportPath: null)],
                OwningJob.FinishedWithThisArtifact => [new(jobId, IsTerminal: true, path)],
                _ => Array.Empty<ExportJobArtifactState>()
            });
        var job = NewJob(store, Substitute.For<IUnitOfWork>(), new ManualTimeProvider(Now), directory.DirectoryPath);

        await job.ExecuteAsync(CancellationToken.None);

        File.Exists(path).ShouldBe(!deleted);
    }

    [Fact]
    public async Task ExecuteAsync_AttemptFileWrittenAtTheCutoff_LeftAloneWithoutAskingAboutItsJob()
    {
        using var directory = new TemporaryDirectory();
        string path = await directory.CreateAttemptAsync(Guid.NewGuid(), lastWrite: Now.AddHours(-24));
        var store = Substitute.For<IExportArtifactCleanupStore>();
        var job = NewJob(store, Substitute.For<IUnitOfWork>(), new ManualTimeProvider(Now), directory.DirectoryPath);

        await job.ExecuteAsync(CancellationToken.None);

        File.Exists(path).ShouldBeTrue();
        await store.DidNotReceiveWithAnyArgs().GetArtifactStatesAsync(default!, default);
    }

    [Theory]
    [InlineData("notes.zip")]
    [InlineData("0123456789abcdef0123456789abcdef-notes.zip")]
    [InlineData("0123456789abcdef0123456789abcdef-0123456789abcdef0123456789abcdef.zip.part")]
    public async Task ExecuteAsync_OldFileNotNamedLikeAnAttempt_LeftAlone(string name)
    {
        using var directory = new TemporaryDirectory();
        string path = await directory.CreateExportsFileAsync(name, lastWrite: Now.AddDays(-30));
        var store = Substitute.For<IExportArtifactCleanupStore>();
        var job = NewJob(store, Substitute.For<IUnitOfWork>(), new ManualTimeProvider(Now), directory.DirectoryPath);

        await job.ExecuteAsync(CancellationToken.None);

        File.Exists(path).ShouldBeTrue();
        await store.DidNotReceiveWithAnyArgs().GetArtifactStatesAsync(default!, default);
    }

    [Fact]
    public async Task ExecuteAsync_OrphanCannotBeDeleted_StillDeletesTheOtherOrphan()
    {
        using var directory = new TemporaryDirectory();
        string held = await directory.CreateAttemptAsync(Guid.NewGuid(), lastWrite: Now.AddDays(-2));
        string free = await directory.CreateAttemptAsync(Guid.NewGuid(), lastWrite: Now.AddDays(-2));
        var real = new FileSystem();
        var files = Substitute.For<IFile>();
        files.GetLastWriteTimeUtc(Arg.Any<string>()).Returns(call => real.File.GetLastWriteTimeUtc(call.Arg<string>()));
        files.When(file => file.Delete(Arg.Any<string>())).Do(call =>
        {
            if (call.Arg<string>() == held)
                throw new IOException("The file is in use.");
            real.File.Delete(call.Arg<string>());
        });
        var fileSystem = Substitute.For<IFileSystem>();
        fileSystem.Directory.Returns(real.Directory);
        fileSystem.File.Returns(files);
        var store = Substitute.For<IExportArtifactCleanupStore>();
        store.GetArtifactStatesAsync(Arg.Any<IReadOnlyCollection<Guid>>(), CancellationToken.None)
            .Returns(Array.Empty<ExportJobArtifactState>());
        var job = NewJob(store, Substitute.For<IUnitOfWork>(), new ManualTimeProvider(Now), directory.DirectoryPath, fileSystem);

        await Should.NotThrowAsync(() => job.ExecuteAsync(CancellationToken.None));

        files.Received(1).Delete(held);
        File.Exists(held).ShouldBeTrue();
        File.Exists(free).ShouldBeFalse();
    }

    private static ExportArtifactCleanupJob NewJob(
        IExportArtifactCleanupStore store,
        IUnitOfWork unitOfWork,
        TimeProvider clock,
        string? dataDirectory = null,
        IFileSystem? fileSystem = null)
    {
        var options = Substitute.For<IRomdOptions>();
        options.DataDirectory.Returns(dataDirectory
            ?? Path.Combine(Path.GetTempPath(), $"romd-export-cleanup-absent-{Guid.NewGuid():N}"));
        return new(store, unitOfWork, clock, options, fileSystem ?? new FileSystem(),
            NullLogger<ExportArtifactCleanupJob>.Instance);
    }

    private sealed class TemporaryDirectory : IDisposable
    {
        public string DirectoryPath { get; } = Path.Combine(Path.GetTempPath(), $"romd-export-cleanup-{Guid.NewGuid():N}");

        public TemporaryDirectory() => Directory.CreateDirectory(DirectoryPath);

        public async Task<string> CreateArtifactAsync()
        {
            string path = Path.Combine(DirectoryPath, "export.zip");
            await File.WriteAllTextAsync(path, "export");
            return path;
        }

        public string ExportsPath => Path.Combine(DirectoryPath, "exports");

        public Task<string> CreateAttemptAsync(Guid jobId, DateTimeOffset lastWrite) =>
            CreateExportsFileAsync($"{jobId:N}-{Guid.NewGuid():N}.zip", lastWrite);

        public async Task<string> CreateExportsFileAsync(string name, DateTimeOffset lastWrite)
        {
            string path = Path.Combine(Directory.CreateDirectory(ExportsPath).FullName, name);
            await File.WriteAllTextAsync(path, "attempt");
            File.SetLastWriteTimeUtc(path, lastWrite.UtcDateTime);
            return path;
        }

        public void Dispose() => Directory.Delete(DirectoryPath, recursive: true);
    }
}
