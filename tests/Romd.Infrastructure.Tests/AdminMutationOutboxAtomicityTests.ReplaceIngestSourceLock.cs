using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Catalog.Commands.SetSourceStatus;
using Romd.Admin.Application.Source.Dat;
using Romd.Admin.Application.Source.Dat.Commands.ApplyDatSourceLifecycle;
using Romd.Admin.Application.Source.Dat.Commands.IngestDat;
using Romd.Admin.Application.Titles;
using Romd.Domain.Catalog;
using Romd.Domain.Source.Dat;
using Romd.Infrastructure.Catalog;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
using Romd.Persistence.Catalog;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests;

/// <summary>
///     Real-PostgreSQL proofs that a pending replacement ingest holds the DAT source lock and leaves the catalog
///     topology fence to consumers, merges and rebuilds.
/// </summary>
public sealed partial class AdminMutationOutboxAtomicityTests
{
    [Fact]
    public async Task ReplaceIngest_PausedInItsGameStream_LeavesTheTopologyFenceToConsumersAndMerges()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true, secondSourceEntry: true);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var ingestContext = database.CreateReadContext();
        var ingest = await StartReplaceIngestPausedInItsGameStreamAsync(ingestContext, release.Task, limit.Token);
        try
        {
            await using (var consumer = database.CreateReadContext())
            await using (await consumer.Database.BeginTransactionAsync(limit.Token))
            {
                await CatalogTopologyFence.AcquireSharedAsync(
                    consumer, CatalogTopologyFence.RequestWaitLimit, limit.Token);
            }

            var merge = await NewMergeHandler(database, database.UnitOfWork)
                .HandleAsync(await MergeCommandAsync(database.Context, 101, 202), limit.Token);

            merge.IsError.ShouldBeFalse();
        }
        finally
        {
            release.TrySetResult();
            await Task.WhenAny(ingest);
        }

        var result = await ingest;
        result.IsError.ShouldBeFalse();
        result.Value.DatFile.Lifecycle.ShouldBe(DatFileLifecycle.PendingActivation);
        await using var read = database.CreateReadContext();
        (await read.Titles.AnyAsync(title => title.Id == 101)).ShouldBeFalse();
        (await read.DatFiles.CountAsync(dat => dat.DatSourceId == 21)).ShouldBe(2);
    }

    [Fact]
    public async Task ReplaceIngest_PausedInItsGameStream_SourceStatusAndLifecycleApplyReturnBusyAtOnce()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var ingestContext = database.CreateReadContext();
        var ingest = await StartReplaceIngestPausedInItsGameStreamAsync(ingestContext, release.Task, limit.Token);
        try
        {
            var dats = new DatRepository(database.Context, TimeProvider.System);
            var sourceLifecycle = new SourceLifecycleStore(database.Context);
            var projection = CatalogProjectionTestFactory.Create(database.Context);
            var libraries = new LibraryRepository(database.Context);
            // A handler that queues on the fence instead waits for the paused ingest until this limit cancels it.
            using var atOnce = CancellationTokenSource.CreateLinkedTokenSource(limit.Token);
            atOnce.CancelAfter(TimeSpan.FromSeconds(10));

            var status = await new SetSourceStatusCommandHandler(dats, sourceLifecycle, SourceLocks(database),
                    projection, libraries, database.Outbox, database.UnitOfWork,
                    NullLogger<SetSourceStatusCommandHandler>.Instance)
                .HandleAsync(SetSourceStatusCommand.Create(7, nameof(CatalogSourceStatus.Disabled)).Value,
                    atOnce.Token);
            var apply = await new ApplyDatSourceLifecycleCommandHandler(dats, SourceLocks(database),
                    sourceLifecycle, Substitute.For<ITitleOrphanCleanup>(), projection, libraries, database.Outbox,
                    database.UnitOfWork, NullLogger<ApplyDatSourceLifecycleCommandHandler>.Instance)
                .HandleAsync(new ApplyDatSourceLifecycleCommand(7, "Delete", "unreviewed"), atOnce.Token);

            status.FirstError.Code.ShouldBe("SourceLifecycle.Busy");
            status.FirstError.Description.ShouldEndWith("then try again.");
            apply.FirstError.Code.ShouldBe("SourceLifecycle.Busy");
        }
        finally
        {
            release.TrySetResult();
            await Task.WhenAny(ingest);
        }

        (await ingest).IsError.ShouldBeFalse();
        await using var read = database.CreateReadContext();
        (await read.CatalogSources.SingleAsync(source => source.Id == 20)).Status
            .ShouldBe(nameof(CatalogSourceStatus.Active));
        (await read.DatFiles.CountAsync(dat => dat.DatSourceId == 21)).ShouldBe(2);
    }

    [Fact]
    public async Task ReplaceIngest_SourceLockHeldElsewhere_ReturnsBusyAndCreatesNoPendingVersion()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        await using var holder = database.CreateReadContext();
        await using var held = await holder.Database.BeginTransactionAsync();
        (await DatSourceLock.TryAcquireAsync(holder, 21, CancellationToken.None)).ShouldBeTrue();

        var result = await NewReplaceIngestHandler(database, database.UnitOfWork, storedFileId: 51)
            .HandleAsync(ReplaceMutationDatCommand());

        result.FirstError.Code.ShouldBe("SourceLifecycle.Busy");
        result.FirstError.Type.ShouldBe(ErrorType.Conflict);
        await using var read = database.CreateReadContext();
        (await read.DatFiles.SingleAsync()).Lifecycle.ShouldBe(nameof(DatFileLifecycle.Active));
        (await GetEventTypesAsync(read)).ShouldBeEmpty();
    }

    [Fact]
    public async Task ReplaceIngest_TopologyFenceHeldElsewhere_CommitsThePendingVersionWithoutWaiting()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        await using var holder = database.CreateReadContext();
        await using var held = await holder.Database.BeginTransactionAsync();
        await CatalogTopologyFence.AcquireAsync(holder, CancellationToken.None);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(10));

        var result = await NewReplaceIngestHandler(database, database.UnitOfWork, storedFileId: 51)
            .HandleAsync(ReplaceMutationDatCommand(), limit.Token);

        result.IsError.ShouldBeFalse();
        await using var read = database.CreateReadContext();
        (await read.DatFiles.SingleAsync(dat => dat.Id == result.Value.DatFile.Id)).Lifecycle
            .ShouldBe(nameof(DatFileLifecycle.PendingActivation));
        (await read.Platforms.SingleAsync(platform => platform.Id == 10)).CatalogRebuildState
            .ShouldBe(CatalogRebuildState.Dirty);
    }

    /// <summary>Replaces the mutation graph's source 21, reviewed against its active DAT 7.</summary>
    private static IngestDatCommand ReplaceMutationDatCommand() => IngestDatCommand.Create(
        new MemoryStream([1]), "replacement.dat", platformId: 10, replacesDatSourceId: 21, expectedActiveDatId: 7).Value;

    /// <summary>
    ///     Starts a replacement ingest on its own connection and returns once it reads its game stream: the pending
    ///     version is flushed and the transaction stays open until <paramref name="release" /> completes.
    /// </summary>
    private static async Task<Task<ErrorOr<DatIngestResult>>> StartReplaceIngestPausedInItsGameStreamAsync(
        RomdDbContext context, Task release, CancellationToken limit)
    {
        var streaming = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var handler = NewReplaceIngestHandler(context, new EfUnitOfWork(context), storedFileId: 51,
            games: () => PausedDatGameStream(streaming, release.WaitAsync(limit)));
        var ingest = handler.HandleAsync(ReplaceMutationDatCommand(), limit);
        await Task.WhenAny(streaming.Task, ingest);
        streaming.Task.IsCompleted.ShouldBeTrue("the ingest ended before it read its game stream");
        return ingest;
    }

    private static async IAsyncEnumerable<ErrorOr<DatGame>> PausedDatGameStream(
        TaskCompletionSource streaming, Task release)
    {
        streaming.SetResult();
        await release;
        yield break;
    }
}
