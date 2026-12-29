using ErrorOr;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Libraries.Queries.GetLibraryExperience;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.Libraries;

public sealed class LibraryExperienceQueryTests
{
    private readonly ILibraryDraftEvaluator evaluator = Substitute.For<ILibraryDraftEvaluator>();
    private readonly ILibraryRepository libraries = Substitute.For<ILibraryRepository>();
    private readonly IReadSnapshotTransactionFactory snapshots = Substitute.For<IReadSnapshotTransactionFactory>();
    private readonly IReadSnapshotTransaction snapshot = Substitute.For<IReadSnapshotTransaction>();

    public LibraryExperienceQueryTests() => snapshots.BeginAsync(Arg.Any<CancellationToken>()).Returns(snapshot);

    [Fact]
    public async Task Preview_NeverPublishedLibrary_DefaultsToEmptyLivePage()
    {
        var live = new Page<LibraryPreviewTitle> { Items = [], HasNextPage = false };
        evaluator.GetPreviewPageAsync(new(7, null, View: LibraryPreviewView.Live), Arg.Any<CancellationToken>()).Returns(live);

        var result = await PreviewHandler().HandleAsync(new(7, null));

        result.IsError.ShouldBeFalse();
        result.Value.ShouldBeSameAs(live);
    }

    [Fact]
    public async Task Preview_DraftContinuation_ReadsObservedPageInOneSnapshot()
    {
        using var cancellation = new CancellationTokenSource();
        var ct = cancellation.Token;
        var query = new GetLibraryPreviewQuery(7, 9, "opaque", 23, LibraryPreviewView.HiddenOnShelf, "observation", "Mario", "Untracked");
        var page = new Page<LibraryPreviewTitle> { Items = [], HasNextPage = false };
        evaluator.GetPreviewPageAsync(query, ct).Returns(page);

        var result = await PreviewHandler().HandleAsync(query, ct);

        result.Value.ShouldBeSameAs(page);
        Received.InOrder(() =>
        {
            _ = snapshots.BeginAsync(ct);
            _ = evaluator.GetPreviewPageAsync(query, ct);
            _ = snapshot.CompleteAsync(ct);
            _ = snapshot.DisposeAsync();
        });
    }

    [Fact]
    public async Task Preview_UnknownLibrary_ReturnsNotFound()
    {
        evaluator.GetPreviewPageAsync(new(7, null), Arg.Any<CancellationToken>())
            .Returns(Task.FromResult<ErrorOr<Page<LibraryPreviewTitle>>>(LibraryErrors.NotFound()));

        var result = await PreviewHandler().HandleAsync(new(7, null));

        result.FirstError.Code.ShouldBe("Libraries.NotFound");
    }

    [Fact]
    public async Task PreviewStats_Draft_ClaimsBeforeOpeningSnapshotAndPreservesEvaluationConflict()
    {
        using var cancellation = new CancellationTokenSource();
        var ct = cancellation.Token;
        var revision = Guid.NewGuid();
        var query = new GetLibraryPreviewStatsQuery(7, LibraryPreviewStatsView.Draft);
        libraries.ClaimMaterializationRevisionAsync(7, ct).Returns(Task.FromResult<ErrorOr<Guid>>(revision));
        evaluator.GetPreviewStatsAsync(query, revision, ct)
            .Returns(Task.FromResult<ErrorOr<LibraryPreviewStats>>(LibraryErrors.MaterializationInputsChanging()));

        var result = await StatsHandler().HandleAsync(new(7), ct);

        result.FirstError.Code.ShouldBe("Libraries.MaterializationInputsChanging");
        Received.InOrder(() =>
        {
            _ = libraries.ClaimMaterializationRevisionAsync(7, ct);
            _ = snapshots.BeginAsync(ct);
            _ = evaluator.GetPreviewStatsAsync(query, revision, ct);
            _ = snapshot.CompleteAsync(ct);
            _ = snapshot.DisposeAsync();
        });
    }

    [Fact]
    public async Task PreviewStats_FailedClaim_ReturnsErrorWithoutOpeningSnapshotOrEvaluating()
    {
        libraries.ClaimMaterializationRevisionAsync(7, Arg.Any<CancellationToken>())
            .Returns(Task.FromResult<ErrorOr<Guid>>(LibraryErrors.MaterializationInputsChanging()));

        var result = await StatsHandler().HandleAsync(new(7));

        result.FirstError.Code.ShouldBe("Libraries.MaterializationInputsChanging");
        await snapshots.DidNotReceiveWithAnyArgs().BeginAsync(default);
        await evaluator.DidNotReceiveWithAnyArgs().GetPreviewStatsAsync(default!, default, default);
    }

    [Fact]
    public async Task PreviewStats_Live_ReadsSnapshotWithoutClaimingDraftInputs()
    {
        var query = new GetLibraryPreviewStatsQuery(7, LibraryPreviewStatsView.Live);
        var stats = new LibraryPreviewStats("live", DateTimeOffset.UnixEpoch, null, null, null, []);
        evaluator.GetPreviewStatsAsync(query, null, Arg.Any<CancellationToken>()).Returns(stats);

        var result = await StatsHandler().HandleAsync(query);

        result.Value.ShouldBeSameAs(stats);
        await libraries.DidNotReceiveWithAnyArgs().ClaimMaterializationRevisionAsync(default, default);
        Received.InOrder(() =>
        {
            _ = snapshots.BeginAsync(Arg.Any<CancellationToken>());
            _ = evaluator.GetPreviewStatsAsync(query, null, Arg.Any<CancellationToken>());
            _ = snapshot.CompleteAsync(Arg.Any<CancellationToken>());
        });
    }

    private GetLibraryPreviewQueryHandler PreviewHandler() =>
        new(evaluator, snapshots, NullLogger<GetLibraryPreviewQueryHandler>.Instance);

    private GetLibraryPreviewStatsQueryHandler StatsHandler() =>
        new(evaluator, libraries, snapshots, NullLogger<GetLibraryPreviewStatsQueryHandler>.Instance);
}
