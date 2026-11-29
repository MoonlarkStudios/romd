using ErrorOr;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Import.Commands.StartServerImport;
using Romd.Admin.Application.Ingestion.Preparation;
using Romd.Application.Common.Configuration;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.Ingestion;

public sealed class StartServerImportCommandTests
{
    private const string Directory = "/srv/drop";
    private static readonly ServerImportFile[] Files = [new("a.zip", 1, DateTime.UnixEpoch)];
    private static readonly Error OverBudget = Error.Validation("Import.ExtractionBudgetInsufficient", "Over the entry budget.");

    private readonly IServerImportOptions _options = Substitute.For<IServerImportOptions>();
    private readonly IServerImportSource _source = Substitute.For<IServerImportSource>();
    private readonly IServerImportStore _store = Substitute.For<IServerImportStore>();
    private readonly IUnitOfWork _work = Substitute.For<IUnitOfWork>();
    private readonly ServerImportEntryCounts _entryCounts = new(new Dictionary<ServerImportFile, int> { [Files[0]] = 3 });

    public StartServerImportCommandTests()
    {
        _options.ServerImportDirectory.Returns(Directory);
        _work.BeginTransactionAsync(Arg.Any<CancellationToken>()).Returns(Substitute.For<ITransaction>());
        _source.ReadEntryCountsAsync(Directory, Arg.Any<IReadOnlyList<ServerImportFile>>(), Arg.Any<CancellationToken>())
            .Returns(_entryCounts);
        _source.ValidateCapacity(Directory, Arg.Any<IReadOnlyList<ServerImportFile>>(), _entryCounts).Returns(OverBudget);
    }

    [Fact]
    public async Task Handle_FolderCheck_ReadsArchiveEntriesBeforeTakingTheAcceptanceLock()
    {
        _source.Scan(Directory, Arg.Any<DateTimeOffset>(), Arg.Any<CancellationToken>()).Returns(new ServerImportScan(Files, 0, null));
        _store.FindUnsubmittedFilesAsync(Directory, Files, Arg.Any<CancellationToken>()).Returns(Files);

        var result = await Handler().HandleAsync(new(ActorId: null));

        result.Value.Status.Activity!.Outcome.ShouldBe(ServerImportCheck.Failed);
        result.Value.Status.Activity.Message.ShouldBe(OverBudget.Description);
        Received.InOrder(() =>
        {
            _source.ReadEntryCountsAsync(Directory, Files, Arg.Any<CancellationToken>());
            _store.AcquireAcceptanceLockAsync(Arg.Any<CancellationToken>());
            _source.ValidateCapacity(Directory, Files, _entryCounts);
        });
    }

    [Fact]
    public async Task Handle_Retry_ReadsArchiveEntriesOfTheSavedSelectionBeforeTakingTheAcceptanceLock()
    {
        var retryJobId = Guid.NewGuid();
        _store.ReadRetryBatchAsync(Directory, retryJobId, Arg.Any<CancellationToken>())
            .Returns(new ServerImportRetryBatch(Guid.NewGuid(), new ServerImportSelection(Files)));
        _source.ObserveRetry(Directory, Arg.Any<ServerImportSelection>(), Arg.Any<DateTimeOffset>(), Arg.Any<CancellationToken>())
            .Returns(ErrorOrFactory.From<IReadOnlyList<ServerImportRetryFile>>(
                [new ServerImportRetryFile("a.zip", ServerImportRetryFileState.Ready, Files[0])]));
        var review = await Planner().ReviewAsync(Directory, retryJobId, latest: null, default);

        var result = await Handler().HandleAsync(new(ActorId: null, retryJobId, review.Value.Review.Revision));

        result.FirstError.ShouldBe(OverBudget);
        Received.InOrder(() =>
        {
            _source.ReadEntryCountsAsync(Directory, Files, Arg.Any<CancellationToken>());
            _store.AcquireAcceptanceLockAsync(Arg.Any<CancellationToken>());
            _source.ValidateCapacity(Directory, Arg.Is<IReadOnlyList<ServerImportFile>>(files => files.SequenceEqual(Files)),
                _entryCounts);
        });
    }

    private ServerImportRetryPlanner Planner() => new(_store, _source, TimeProvider.System);

    private StartServerImportCommandHandler Handler() => new(
        _options, _source, _store, _work, Substitute.For<IJobWorkspaceExclusion>(), Substitute.For<IPathImportPreparation>(),
        Substitute.For<IUploadJobAcceptance>(), Planner(), TimeProvider.System, NullLogger<StartServerImportCommandHandler>.Instance);
}
