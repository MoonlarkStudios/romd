using System.Data.Common;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Catalog.Commands.SetSourceStatus;
using Romd.Admin.Application.Catalog.Sources;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Source.Dat;
using Romd.Admin.Application.Source.Dat.Commands.ActivateDatVersion;
using Romd.Admin.Application.Source.Dat.Commands.ApplyDatSourceLifecycle;
using Romd.Admin.Application.Source.Dat.Commands.AssignPlatform;
using Romd.Admin.Application.Source.Dat.Commands.DeleteDat;
using Romd.Admin.Application.Source.Dat.Commands.IngestDat;
using Romd.Admin.Application.Titles;
using Romd.Admin.Application.Titles.Commands.MoveGame;
using Romd.Admin.Application.Titles.Matching;
using Romd.Domain.Catalog;
using Romd.Domain.Libraries;
using Romd.Domain.Source.Dat;
using Romd.Infrastructure.Catalog;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
using Romd.Persistence.Catalog;
using Romd.Persistence.Entities;
using Romd.Persistence.ReferenceData;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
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

    [Theory]
    [InlineData("delete")]
    [InlineData("assign")]
    [InlineData("move")]
    public async Task ReplaceIngest_PausedInItsGameStream_SameSourceMutationsCanRetry(string operation)
    {
        await using var database = await TestDatabase.CreateAsync();
        var context = database.Context;
        bool routed = operation != "assign";
        await SeedCatalogMutationGraphAsync(context, routed);
        await SeedFileAsync(context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var ingestContext = database.CreateReadContext();
        var ingest = await StartReplaceIngestPausedInItsGameStreamAsync(
            ingestContext, release.Task, limit.Token, ["Source Game"]);
        var dats = new DatRepository(context, TimeProvider.System);
        var projection = new RebuildSuppressingCatalogProjection(RealProjection(database));
        var libraries = new LibraryRepository(context);

        try
        {
            using var atOnce = CancellationTokenSource.CreateLinkedTokenSource(limit.Token);
            atOnce.CancelAfter(TimeSpan.FromSeconds(5));
            // Holding the topology fence independently proves that a busy source is refused
            // before attempting to take the fence, including on single-version deletion.
            await using var holder = database.CreateReadContext();
            await using var transaction = await holder.Database.BeginTransactionAsync(atOnce.Token);
            await CatalogTopologyFence.AcquireAsync(holder, atOnce.Token);

            (await MutateAsync(atOnce.Token))?.Code.ShouldBe(DatSourceLifecycleIntent.BusyCode);
            (await holder.DatFiles.SingleAsync(dat => dat.Id == 7, atOnce.Token)).PlatformId
                .ShouldBe(routed ? 10 : null);
            (await LinkedTitleIdAsync(holder, "Source Game")).ShouldBe(101);
        }
        finally
        {
            release.TrySetResult();
            await Task.WhenAny(ingest);
        }

        var pending = (await ingest).Value.DatFile;
        pending.Lifecycle.ShouldBe(DatFileLifecycle.PendingActivation);
        (await MutateAsync(limit.Token)).ShouldBeNull();
        await using var read = database.CreateReadContext();
        (await read.DatFiles.AnyAsync(dat => dat.Id == pending.Id)).ShouldBeTrue();
        (await read.DatFiles.AnyAsync(dat => dat.Id == 7)).ShouldBe(operation != "delete");
        if (operation == "assign")
            (await read.DatFiles.SingleAsync(dat => dat.Id == 7)).PlatformId.ShouldBe(10);
        if (operation == "move")
            (await LinkedTitleIdAsync(read, "Source Game")).ShouldBe(202);

        async Task<Error?> MutateAsync(CancellationToken ct)
        {
            switch (operation)
            {
                case "delete":
                    var deleted = await NewDeleteDatHandler(database, database.UnitOfWork)
                        .HandleAsync(DeleteDatCommand.Create(7).Value, ct);
                    return deleted.IsError ? deleted.FirstError : null;
                case "assign":
                    var assigned = await new AssignPlatformCommandHandler(
                            dats, new TitleDerivationService(context, new TitleMatcher(new TitleRepository(context),
                                TimeProvider.System), database.UnitOfWork), new PlatformRepository(context),
                            Substitute.For<IBiosGrouper>(), database.UnitOfWork, libraries, projection,
                            NullLogger<AssignPlatformCommandHandler>.Instance, new SourceLifecycleStore(context))
                        .HandleAsync(AssignPlatformCommand.Create(7, 10).Value, ct);
                    return assigned.IsError ? assigned.FirstError : null;
                case "move":
                    var titleRepository = new TitleRepository(context);
                    var moved = await new MoveGameCommandHandler(
                            new ReferenceCatalogService(context, TestReferenceBlobs.For(context)), titleRepository,
                            new TitleOrphanRepository(context), new TitleReadRepository(context), titleRepository, dats,
                            database.UnitOfWork, libraries, projection, NullLogger<MoveGameCommandHandler>.Instance,
                            TimeProvider.System)
                        .HandleAsync(new MoveGameCommand(101, 40, 202, null), ct);
                    return moved.IsError ? moved.FirstError : null;
                default:
                    throw new ArgumentOutOfRangeException(nameof(operation));
            }
        }
    }

    [Fact]
    public async Task MoveGame_PausedAfterAssociationRecheck_ActivationWaitsAndKeepsTheNewAssignment()
    {
        await using var database = await TestDatabase.CreateAsync();
        var activateContext = database.Context;
        await SeedCatalogMutationGraphAsync(activateContext, routed: true);
        var now = DateTimeOffset.UtcNow;
        await SeedFileAsync(activateContext, fileId: 51, createdAt: now);
        await SeedVersionAsync(activateContext, datId: 8, fileId: 51, sourceId: 21, platformId: 10,
            lifecycle: DatFileLifecycle.PendingActivation);
        activateContext.DatGames.Add(new DatGameEntity
        {
            Id = 80,
            DatFileId = 8,
            SourceEntryId = 30,
            Name = "Source Game",
            CreatedAt = now
        });
        await activateContext.SaveChangesAsync();
        activateContext.ChangeTracker.Clear();

        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = limit.Token;
        await using var moveContext = database.CreateReadContext();
        int movePid = await moveContext.OpenBackendProcessIdAsync(ct);
        int activationPid = await activateContext.OpenBackendProcessIdAsync(ct);
        var checkedAssociation = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var realReader = new TitleReadRepository(moveContext);
        var titleReader = Substitute.For<ITitleReader>();
        titleReader.GetSummaryAsync(101, ct).Returns(_ => realReader.GetSummaryAsync(101, ct));
        titleReader.GetSummaryAsync(202, ct).Returns(async _ =>
        {
            checkedAssociation.TrySetResult();
            await resume.Task.WaitAsync(ct);
            return await realReader.GetSummaryAsync(202, ct);
        });
        var titles = new TitleRepository(moveContext);
        var move = new MoveGameCommandHandler(
                new ReferenceCatalogService(moveContext, TestReferenceBlobs.For(moveContext)), titles,
                new TitleOrphanRepository(moveContext), titleReader, titles,
                new DatRepository(moveContext, TimeProvider.System), new EfUnitOfWork(moveContext),
                new LibraryRepository(moveContext),
                new RebuildSuppressingCatalogProjection(CatalogProjectionTestFactory.Create(moveContext)),
                NullLogger<MoveGameCommandHandler>.Instance, TimeProvider.System)
            .HandleAsync(new MoveGameCommand(101, 40, 202, null), ct);

        Task<ErrorOr<DatActivationResult>>? activation = null;
        try
        {
            await Task.WhenAny(checkedAssociation.Task, move).WaitAsync(ct);
            checkedAssociation.Task.IsCompletedSuccessfully.ShouldBeTrue();
            activation = NewActivateHandler(database, database.UnitOfWork)
                .HandleAsync(ActivateDatVersionCommand.Create(8, expectedActiveDatId: 7).Value, ct);
            await using var observer = database.CreateReadContext();
            bool blocked = false;
            while (!blocked && !activation.IsCompleted)
            {
                blocked = await observer.Database.SqlQuery<bool>(
                        $"SELECT {movePid} = ANY(pg_blocking_pids({activationPid})) AS \"Value\"")
                    .SingleAsync(ct);
                if (!blocked)
                    await Task.Delay(10, ct);
            }
            blocked.ShouldBeTrue("activation must wait to delete the pinned game");
        }
        finally
        {
            resume.TrySetResult();
            await Task.WhenAny(move);
            if (activation is not null)
                await Task.WhenAny(activation);
        }

        (await move).IsError.ShouldBeFalse();
        (await activation!).IsError.ShouldBeFalse();
        await using var read = database.CreateReadContext();
        (await read.DatGames.AnyAsync(game => game.Id == 40, ct)).ShouldBeFalse();
        var active = await new DatRepository(read, TimeProvider.System).GetAssignmentContextAsync(80, ct);
        active.ShouldNotBeNull().TitleId.ShouldBe(202);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task IngestDat_TitleMergedAfterNameMatch_LinksTheSurvivor(bool replacement, bool retainAbsorbed)
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true);
        var now = DateTimeOffset.UtcNow;
        await SeedFileAsync(database.Context, fileId: 51, createdAt: now);
        ITrackedTitleRepository? tracking = null;
        if (retainAbsorbed)
        {
            // Exercise the real persistence branch for an absorbed title with remaining tracking.
            // Keep that tracking row present when the merge attempts to delete the identity.
            database.Context.TrackedTitles.Add(new TrackedTitleEntity { TitleId = 101, CreatedAt = now, UpdatedAt = now });
            await database.Context.SaveChangesAsync();
            tracking = Substitute.For<ITrackedTitleRepository>();
        }

        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = limit.Token;
        await using var ingestContext = database.CreateReadContext();
        var matcher = new TitleMatcher(new TitleRepository(ingestContext), TimeProvider.System);
        var paused = Substitute.For<ITitleMatcher>();
        var matchFound = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        paused.MatchOrStageBatchAsync(10, Arg.Any<IReadOnlyList<string>>(), ct).Returns(async call =>
        {
            var matches = await matcher.MatchOrStageBatchAsync(10, call.Arg<IReadOnlyList<string>>(), ct);
            matches.ReadAfterFlush().ShouldHaveSingleItem().ShouldBe(new TitleMatch(101, false));
            matchFound.SetResult();
            await resume.Task.WaitAsync(ct);
            return matches;
        });
        var handler = NewReplaceIngestHandler(ingestContext, new EfUnitOfWork(ingestContext), storedFileId: 51,
            games: OneGame, matcher: paused);
        var command = replacement ? ReplaceMutationDatCommand() :
            IngestDatCommand.Create(new MemoryStream([1]), "fresh.dat", platformId: 10).Value;
        var ingest = handler.HandleAsync(command, ct);
        try
        {
            await Task.WhenAny(matchFound.Task, ingest).WaitAsync(ct);
            matchFound.Task.IsCompletedSuccessfully.ShouldBeTrue();
            var merge = NewMergeHandler(database, database.UnitOfWork, tracking: tracking);
            (await merge.HandleAsync(await MergeCommandAsync(database.Context, 101, 202), ct)).IsError
                .ShouldBeFalse();
        }
        finally
        {
            resume.TrySetResult();
            await Task.WhenAny(ingest);
        }

        (await ingest).IsError.ShouldBeFalse();
        await using var read = database.CreateReadContext();
        (await read.Titles.AnyAsync(title => title.Id == 101, ct)).ShouldBe(retainAbsorbed);
        (await LinkedTitleIdAsync(read, "Source Title")).ShouldBe(202);

        static async IAsyncEnumerable<ErrorOr<DatGame>> OneGame(int datFileId)
        {
            await Task.CompletedTask;
            yield return DatGame.CreateNew(datFileId, "Source Title");
        }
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

    [Fact]
    public async Task MergeTitles_SourceTitleLinkedByAPausedReplaceIngest_IsRefusedAtOnceAndTheLinkSurvives()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var ingestContext = database.CreateReadContext();
        var ingest = await StartReplaceIngestPausedInItsGameStreamAsync(
            ingestContext, release.Task, limit.Token, FullDerivationBatch("Source Title"));

        var merge = NewMergeHandler(database, database.UnitOfWork)
            .HandleAsync(await MergeCommandAsync(database.Context, 101, 202), limit.Token);
        // A merge that waits for the ingest holds the fence meanwhile, and its delete of title 101 then cascades over
        // the link the ingest committed.
        await Task.WhenAny(merge, Task.Delay(TimeSpan.FromSeconds(5), limit.Token));
        bool answeredWhileIngesting = merge.IsCompleted;
        release.TrySetResult();
        (await ingest).IsError.ShouldBeFalse();
        var refused = await merge;

        await using (var read = database.CreateReadContext())
        {
            (await LinkedTitleIdAsync(read, "Source Title")).ShouldBe(101);
        }

        refused.FirstError.Code.ShouldBe("Catalog.Busy");
        answeredWhileIngesting.ShouldBeTrue();

        var retried = await NewMergeHandler(database, database.UnitOfWork)
            .HandleAsync(await MergeCommandAsync(database.Context, 101, 202), limit.Token);

        retried.IsError.ShouldBeFalse();
        await using var merged = database.CreateReadContext();
        (await LinkedTitleIdAsync(merged, "Source Title")).ShouldBe(202);
        (await merged.Titles.AnyAsync(title => title.Id == 101)).ShouldBeFalse();
    }

    [Fact]
    public async Task MergeTitles_GameUnlinkedAsBiosByAPausedReplaceIngest_IsRefusedAndCannotRestoreTheLink()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var ingestContext = database.CreateReadContext();
        var ingest = await StartReplaceIngestPausedInItsGameStreamAsync(
            ingestContext, release.Task, limit.Token, FullDerivationBatch("Source Game"), firstGameIsBios: true);
        try
        {
            (await LinkedTitleIdAsync(ingestContext, "Source Game")).ShouldBeNull();
            using var atOnce = CancellationTokenSource.CreateLinkedTokenSource(limit.Token);
            atOnce.CancelAfter(TimeSpan.FromSeconds(5));

            var result = await NewMergeHandler(database, database.UnitOfWork)
                .HandleAsync(await MergeCommandAsync(database.Context, 101, 202), atOnce.Token);

            result.FirstError.Code.ShouldBe("Catalog.Busy");
        }
        finally
        {
            release.TrySetResult();
            await Task.WhenAny(ingest);
        }

        (await ingest).IsError.ShouldBeFalse();
        var retried = await NewMergeHandler(database, database.UnitOfWork)
            .HandleAsync(await MergeCommandAsync(database.Context, 101, 202), limit.Token);
        retried.IsError.ShouldBeFalse();
        await using var read = database.CreateReadContext();
        (await LinkedTitleIdAsync(read, "Source Game")).ShouldBeNull();
    }

    [Fact]
    public async Task ReplaceIngest_BiosOnlyUnlinkWhileLibraryHoldsSharedFence_RejectsPreparedPublication()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true, withLocalPayload: true);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        const int libraryId = 3;
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = limit.Token;
        await using var publisher = database.CreateReadContext();
        var libraries = new LibraryRepository(publisher);
        var original = (await libraries.GetByIdAsync(libraryId, ct)).ShouldNotBeNull();
        (await LinkedTitleIdAsync(publisher, "Source Game")).ShouldBe(101);
        var candidate = new MaterializedLibraryProjection(
            [new(libraryId, 101, 10, null, true, true, true, 1, 1, 1, LibraryTitleAvailability.Playable)],
            [new(libraryId, 101, null, 40, 7, 10, true, true, true, true, false, null, true, "ExposedDefault")]);

        await using var transaction = await publisher.Database.BeginTransactionAsync(ct);
        await libraries.PrepareMaterializedPublicationAsync(libraryId, candidate, ct);
        var context = database.Context;
        var ingest = await NewReplaceIngestHandler(context, database.UnitOfWork, storedFileId: 51,
                games: OneBiosGame, libraries: new LibraryRepository(context))
            .HandleAsync(ReplaceMutationDatCommand(), ct);

        ingest.IsError.ShouldBeFalse();
        ingest.Value.DatFile.Lifecycle.ShouldBe(DatFileLifecycle.PendingActivation);
        bool activated = await libraries.StagePreparedMaterializedPublicationAsync(
            libraryId, candidate, itemCount: 1, original.MaterializationRevision, ct);
        await transaction.CommitAsync(ct);

        activated.ShouldBeFalse();
        await using var read = database.CreateReadContext();
        (await LinkedTitleIdAsync(read, "Source Game")).ShouldBeNull();
        (await read.Platforms.SingleAsync(platform => platform.Id == 10, ct)).CatalogRebuildState.ShouldBe(CatalogRebuildState.Dirty);
        var current = (await new LibraryRepository(read).GetByIdAsync(libraryId, ct)).ShouldNotBeNull();
        current.MaterializationRevision.ShouldNotBe(original.MaterializationRevision);
        current.NeedsMaterialization.ShouldBeTrue();
        current.MaterializationGeneration.ShouldBe(original.MaterializationGeneration);
        (await read.MaterializedLibraryTitles.AnyAsync(ct)).ShouldBeFalse();
        (await read.MaterializedLibraryReleases.AnyAsync(ct)).ShouldBeFalse();
    }

    [Fact]
    public async Task ReplaceIngest_MergeCommitsBeforeBiosUnlink_ClearsSurvivingTitlesPayloadAtCommit()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true, withLocalPayload: true);
        await RefreshEntryAssertionsAsync(database.Context, 30);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = limit.Token;
        var streaming = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var ingestContext = database.CreateReadContext();
        var ingest = NewReplaceIngestHandler(ingestContext, new EfUnitOfWork(ingestContext), storedFileId: 51,
                games: BiosAfterMergeAsync)
            .HandleAsync(ReplaceMutationDatCommand(), ct);
        try
        {
            await Task.WhenAny(streaming.Task, ingest).WaitAsync(ct);
            streaming.Task.IsCompleted.ShouldBeTrue("the ingest snapshots linked titles before opening the game stream");

            var command = await MergeCommandAsync(database.Context, 101, 202);
            (await NewMergeHandler(database, database.UnitOfWork).HandleAsync(command, ct)).IsError.ShouldBeFalse();
            await using var merged = database.CreateReadContext();
            (await LinkedTitleIdAsync(merged, "Source Game")).ShouldBe(202);
            (await merged.Titles.SingleAsync(title => title.Id == 202, ct)).HasLocalPayload.ShouldBeTrue();
        }
        finally
        {
            resume.TrySetResult();
            await Task.WhenAny(ingest);
        }

        (await ingest).IsError.ShouldBeFalse();
        await using var committed = database.CreateReadContext();
        (await LinkedTitleIdAsync(committed, "Source Game")).ShouldBeNull();
        (await committed.Titles.SingleAsync(title => title.Id == 202, ct)).HasLocalPayload.ShouldBeFalse();

        async IAsyncEnumerable<ErrorOr<DatGame>> BiosAfterMergeAsync(int datFileId)
        {
            streaming.SetResult();
            await resume.Task.WaitAsync(ct);
            yield return DatGame.CreateNew(datFileId, "Source Game", isBios: true);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ReplaceIngest_BiosUnlinkOverlapsAnotherPayloadMutation_PreservesTheOtherSourcesPayload(bool merge)
    {
        await using var database = await TestDatabase.CreateAsync();
        var context = database.Context;
        await SeedCatalogMutationGraphAsync(context, routed: true, withLocalPayload: true);
        await SeedSecondSourceSharingTitleAsync(context);
        await AddLocalPayloadAsync(context, datGameId: 41, romFileId: 70, datRomId: 80,
            fileId: 60, Sha1Two, Md5Two, CrcTwo);
        await context.TitleSourceLinks.Where(link => link.SourceEntryId == 30 || !merge && link.SourceEntryId == 31)
            .ExecuteUpdateAsync(update => update.SetProperty(link => link.TitleId, 202));
        if (!merge)
        {
            // Keep the real status action from writing personal-state retention to the title row.
            await context.Titles.Where(title => title.Id == 202)
                .ExecuteUpdateAsync(update => update.SetProperty(title => title.RetainWithoutCatalog, true));
            await context.CatalogSources.Where(source => source.Id == 24)
                .ExecuteUpdateAsync(update => update.SetProperty(source => source.Status, nameof(CatalogSourceStatus.Disabled)));
        }
        await RefreshEntriesAssertionsAsync(context, 30, 31);
        (await context.Titles.SingleAsync(title => title.Id == 202)).HasLocalPayload.ShouldBeTrue();
        await SeedFileAsync(context, fileId: 51, createdAt: DateTimeOffset.UtcNow);

        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var ct = limit.Token;
        int mutationPid = await context.OpenBackendProcessIdAsync(ct);
        await using var ingestContext = database.CreateReadContext();
        int ingestPid = await ingestContext.OpenBackendProcessIdAsync(ct);
        var staged = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var actualProjection = RealProjection(database);
        var projection = Substitute.For<ICatalogProjectionService>();
        projection.RefreshCatalogSourcePayloadAsync(24, Arg.Any<CancellationToken>()).Returns(call =>
            actualProjection.RefreshCatalogSourcePayloadAsync(24, call.Arg<CancellationToken>()));
        projection.MarkCatalogSourceDirtyAsync(10, 24, Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var token = call.Arg<CancellationToken>();
            await actualProjection.MarkCatalogSourceDirtyAsync(10, 24, token);
            staged.SetResult();
            await resume.Task.WaitAsync(token);
        });
        projection.MarkPlatformDirtyAsync(10, Arg.Any<CancellationToken>(), Arg.Any<IReadOnlyCollection<int>>()).Returns(async call =>
        {
            // The merge has flushed the incoming link and still owns the survivor's title lock.
            var token = call.Arg<CancellationToken>();
            staged.SetResult();
            await resume.Task.WaitAsync(token);
            await actualProjection.MarkPlatformDirtyAsync(10, token, call.Arg<IReadOnlyCollection<int>>());
        });

        var mutation = MutateAsync();
        Task<ErrorOr<DatIngestResult>>? ingest = null;
        try
        {
            await Task.WhenAny(staged.Task, mutation).WaitAsync(ct);
            staged.Task.IsCompleted.ShouldBeTrue();
            ingest = NewReplaceIngestHandler(ingestContext, new EfUnitOfWork(ingestContext), storedFileId: 51,
                    games: OneBiosGame)
                .HandleAsync(ReplaceMutationDatCommand(), ct);
            await using var observer = database.CreateReadContext();
            bool blocked = false;
            while (!blocked && !ingest.IsCompleted)
            {
                blocked = await observer.Database.SqlQuery<bool>(
                        $"SELECT {mutationPid} = ANY(pg_blocking_pids({ingestPid})) AS \"Value\"")
                    .SingleAsync(ct);
                if (!blocked)
                    await Task.Delay(10, ct);
            }
            blocked.ShouldBeTrue("the replacement must overlap the other payload mutation");
        }
        finally
        {
            resume.TrySetResult();
            await Task.WhenAny(mutation);
            if (ingest is not null)
                await Task.WhenAny(ingest);
        }

        (await mutation).ShouldBeTrue();
        (await ingest.ShouldNotBeNull()).IsError.ShouldBeFalse();
        await using var read = database.CreateReadContext();
        (await LinkedTitleIdAsync(read, "Source Game")).ShouldBeNull();
        (await LinkedTitleIdAsync(read, "Other Source Game")).ShouldBe(202);
        (await read.Titles.SingleAsync(title => title.Id == 202, ct)).HasLocalPayload.ShouldBeTrue();

        async Task<bool> MutateAsync()
        {
            if (merge)
            {
                var command = await MergeCommandAsync(context, 101, 202);
                return !(await NewMergeHandler(database, database.UnitOfWork, projection).HandleAsync(command, ct)).IsError;
            }

            var status = new SetSourceStatusCommandHandler(
                new DatRepository(context, TimeProvider.System), new SourceLifecycleStore(context), SourceLocks(database),
                projection, new LibraryRepository(context), database.Outbox, database.UnitOfWork,
                NullLogger<SetSourceStatusCommandHandler>.Instance);
            return !(await status.HandleAsync(SetSourceStatusCommand.Create(9, nameof(CatalogSourceStatus.Active)).Value, ct)).IsError;
        }
    }

    [Fact]
    public async Task MergeTitles_SurvivorReceivesANewLinkFromAnOpenIngest_AllowsTheCompatibleTitleLock()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = limit.Token;
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var ingestContext = database.CreateReadContext();
        var ingest = await StartReplaceIngestPausedInItsGameStreamAsync(
            ingestContext, release.Task, ct, FullDerivationBatch("Target Title"));
        try
        {
            (await LinkedTitleIdAsync(ingestContext, "Target Title")).ShouldBe(202);
            var command = await MergeCommandAsync(database.Context, 101, 202);
            var result = await NewMergeHandler(database, database.UnitOfWork).HandleAsync(command, ct);

            result.IsError.ShouldBeFalse();
        }
        finally
        {
            release.TrySetResult();
            await Task.WhenAny(ingest);
        }

        (await ingest).IsError.ShouldBeFalse();
        await using var read = database.CreateReadContext();
        (await LinkedTitleIdAsync(read, "Source Game")).ShouldBe(202);
        (await LinkedTitleIdAsync(read, "Target Title")).ShouldBe(202);
    }

    private static async IAsyncEnumerable<ErrorOr<DatGame>> OneBiosGame(int datFileId)
    {
        await Task.CompletedTask;
        yield return DatGame.CreateNew(datFileId, "Source Game", isBios: true);
    }

    [Fact]
    public async Task MergeTitles_TargetLockIsContended_LeavesTheHigherSourceAvailableAndRefusesWithoutWaiting()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var ct = limit.Token;
        await using var move = database.CreateReadContext();
        await using var moveTransaction = await move.Database.BeginTransactionAsync(ct);
        (await new TitleRepository(move).LockAsync(101, ct)).ShouldBeTrue();
        var pause = new PauseBeforeTitleLock(101);
        await using var merge = new RomdDbContext(new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(database.ConnectionString)
            .UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking)
            .AddInterceptors(pause)
            .Options);
        await using var mergeTransaction = await merge.Database.BeginTransactionAsync(ct);
        var repository = new TitleRepository(merge);
        var target = (await repository.GetAggregateAsync(101, ct)).ShouldNotBeNull();
        var source = (await repository.GetAggregateAsync(202, ct)).ShouldNotBeNull();

        var staged = repository.TryApplyMergeStagedAsync(target, source, null, ct);
        try
        {
            await Task.WhenAny(pause.Reached.Task, staged).WaitAsync(ct);
            pause.Reached.Task.IsCompleted.ShouldBeTrue();
            // Before the merge asks PostgreSQL for the lower title, the move can still take the higher one.
            await move.Database.ExecuteSqlRawAsync(
                """SELECT 1 FROM romd."Titles" WHERE "Id" = 202 FOR NO KEY UPDATE NOWAIT""", ct);
        }
        finally
        {
            pause.Resume.TrySetResult();
            var error = await Should.ThrowAsync<Exception>(() => staged);
            PostgreSqlTransactionConflicts.Classify(error).ShouldBe(TransactionConflict.LockTimeout, error.ToString());
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ApplySourceLifecycle_AnotherSourceIsChangingItsLink_ReturnsBusyAndReleasesTheFence(bool biosUnlink)
    {
        await using var database = await TestDatabase.CreateAsync();
        var context = database.Context;
        await SeedCatalogMutationGraphAsync(context, routed: true);
        await SeedFileAsync(context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        await SeedSecondSourceSharingTitleAsync(context);
        var store = SourceLocks(database);
        var review = await store.PreviewAsync(9, "Delete", default);
        review.Value.StillCovered.ShouldBe(1);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var ingestContext = database.CreateReadContext();
        var ingest = await StartReplaceIngestPausedInItsGameStreamAsync(
            ingestContext, release.Task, limit.Token, FullDerivationBatch(biosUnlink ? "Source Game" : "Source Title"),
            firstGameIsBios: biosUnlink);
        var lifecycle = new ApplyDatSourceLifecycleCommandHandler(
            new DatRepository(context, TimeProvider.System), store, new SourceLifecycleStore(context),
            Substitute.For<ITitleOrphanCleanup>(), RealProjection(database), new LibraryRepository(context),
            database.Outbox, database.UnitOfWork, NullLogger<ApplyDatSourceLifecycleCommandHandler>.Instance);
        var command = new ApplyDatSourceLifecycleCommand(9, "Delete", review.Value.ReviewToken);
        try
        {
            using var atOnce = CancellationTokenSource.CreateLinkedTokenSource(limit.Token);
            atOnce.CancelAfter(TimeSpan.FromSeconds(5));

            var result = await lifecycle.HandleAsync(command, atOnce.Token);

            result.FirstError.Code.ShouldBe("SourceLifecycle.Busy");
            await using var consumer = database.CreateReadContext();
            await using var transaction = await consumer.Database.BeginTransactionAsync(atOnce.Token);
            await CatalogTopologyFence.AcquireSharedAsync(consumer, TimeSpan.FromSeconds(1), atOnce.Token);
            (await consumer.DatFiles.AnyAsync(dat => dat.Id == 9, atOnce.Token)).ShouldBeTrue();
        }
        finally
        {
            release.TrySetResult();
            await Task.WhenAny(ingest);
        }

        (await ingest).IsError.ShouldBeFalse();
        if (biosUnlink)
        {
            (await store.PreviewAsync(9, "Delete", limit.Token)).Value.CatalogOnlyWithoutDefinition.ShouldBe(1);
            (await lifecycle.HandleAsync(command, limit.Token)).FirstError.Code.ShouldBe("SourceLifecycle.Stale");
        }
    }

    [Fact]
    public async Task ApplySourceLifecycle_ReviewedDeleteBlocksDisabledSourceReplacementFromAddingOwnershipThroughAnExistingLink()
    {
        await using var database = await TestDatabase.CreateAsync();
        var context = database.Context;
        await SeedCatalogMutationGraphAsync(context, routed: true);
        await SeedSecondSourceSharingTitleAsync(context);
        var now = DateTimeOffset.UtcNow;
        await SeedFileAsync(context, fileId: 51, createdAt: now);
        await SeedFileAsync(context, fileId: 53, createdAt: now);
        context.StageOriginalRom(new OriginalRomFixture
        {
            Id = 54,
            FileId = 53,
            OriginalFilename = "owned.rom",
            Sha1 = Sha1One,
            Md5 = Md5One,
            Crc32 = CrcOne,
            CreatedAt = now
        });
        await context.PublishOriginalRomsAsync();
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
        await context.CatalogSources.Where(source => source.Id == 20)
            .ExecuteUpdateAsync(update => update.SetProperty(source => source.Status, nameof(CatalogSourceStatus.Disabled)));

        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var ct = limit.Token;
        var store = SourceLocks(database);
        var review = (await store.PreviewAsync(9, "Delete", ct)).Value;
        review.CatalogOnlyWithoutDefinition.ShouldBe(1);
        review.OwnedWithoutDefinition.ShouldBe(0);
        int lifecyclePid = await context.OpenBackendProcessIdAsync(ct);
        await using var ingestContext = database.CreateReadContext();
        int ingestPid = await ingestContext.OpenBackendProcessIdAsync(ct);

        var reviewed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var projection = Substitute.For<ICatalogProjectionService>();
        var persistedProjection = RealProjection(database);
        projection.RefreshCatalogSourcePayloadAsync(24, Arg.Any<CancellationToken>()).Returns(async call =>
        {
            reviewed.TrySetResult();
            await resume.Task.WaitAsync(call.Arg<CancellationToken>());
            await persistedProjection.RefreshCatalogSourcePayloadAsync(24, call.Arg<CancellationToken>());
        });
        projection.MarkPlatformDirtyAsync(10, Arg.Any<CancellationToken>(), Arg.Any<IReadOnlyCollection<int>?>()).Returns(call =>
            persistedProjection.MarkPlatformDirtyAsync(10, call.Arg<CancellationToken>(), call.Arg<IReadOnlyCollection<int>?>()));
        var lifecycle = new ApplyDatSourceLifecycleCommandHandler(
            new DatRepository(context, TimeProvider.System), store, new SourceLifecycleStore(context),
            Substitute.For<ITitleOrphanCleanup>(), projection, new LibraryRepository(context), database.Outbox,
            database.UnitOfWork, NullLogger<ApplyDatSourceLifecycleCommandHandler>.Instance);
        var removal = lifecycle.HandleAsync(new(9, "Delete", review.ReviewToken), ct);
        Task<ErrorOr<DatIngestResult>>? ingest = null;
        try
        {
            await Task.WhenAny(reviewed.Task, removal).WaitAsync(ct);
            reviewed.Task.IsCompleted.ShouldBeTrue("the source review must pass before the replacement starts");
            ingest = NewReplaceIngestHandler(ingestContext, new EfUnitOfWork(ingestContext), storedFileId: 51,
                    games: ExistingGameWithOwnedRom)
                .HandleAsync(ReplaceMutationDatCommand(), ct);
            await using var observer = database.CreateReadContext();
            string? blockedQuery = null;
            while (!ingest.IsCompleted && blockedQuery is null)
            {
                blockedQuery = await observer.Database.SqlQuery<string>($"""
                    SELECT query AS "Value" FROM pg_stat_activity
                    WHERE pid = {ingestPid} AND {lifecyclePid} = ANY(pg_blocking_pids(pid))
                    """).SingleOrDefaultAsync(ct);
                if (blockedQuery is null)
                    await Task.Delay(10, ct);
            }
            bool attached = await observer.DatRoms.AnyAsync(rom => rom.RomFileId == 54, ct);
            blockedQuery.ShouldNotBeNull($"the replacement must wait before the reviewed deletion commits (already attached: {attached})")
                .ShouldContain("LastReconcileRunId");
            attached.ShouldBeFalse();
            await AssertDatGameForeignKeyWaitsAsync(database, ct);
        }
        finally
        {
            resume.TrySetResult();
            await Task.WhenAny(removal);
            if (ingest is not null)
                await Task.WhenAny(ingest);
        }

        (await removal).IsError.ShouldBeFalse();
        (await ingest.ShouldNotBeNull()).IsError.ShouldBeFalse();
        await using var read = database.CreateReadContext();
        (await read.DatFiles.AnyAsync(dat => dat.Id == 9, ct)).ShouldBeFalse();
        (await read.DatRoms.AnyAsync(rom => rom.RomFileId == 54, ct)).ShouldBeTrue();
        (await LinkedTitleIdAsync(read, "Source Game")).ShouldBe(101);
    }

    private static async Task AssertDatGameForeignKeyWaitsAsync(TestDatabase database, CancellationToken ct)
    {
        await using var insert = database.CreateReadContext();
        await using var transaction = await insert.Database.BeginTransactionAsync(ct);
        await insert.Database.ExecuteSqlRawAsync("SET LOCAL lock_timeout = '500ms'", ct);
        insert.DatGames.Add(new DatGameEntity { Id = 76, DatFileId = 7, SourceEntryId = 30, Name = "Existing-link FK probe" });
        var error = await Should.ThrowAsync<Exception>(() => insert.SaveChangesAsync(ct));
        PostgreSqlTransactionConflicts.Classify(error).ShouldBe(TransactionConflict.LockTimeout, error.ToString());
        error.ToString().ShouldContain("SourceEntries");
    }

    private static async Task SeedSecondSourceSharingTitleAsync(RomdDbContext context)
    {
        var now = DateTimeOffset.UtcNow;
        await SeedFileAsync(context, fileId: 52, createdAt: now);
        context.CatalogSources.Add(new CatalogSourceEntity { Id = 24, Kind = "Dat", Status = "Active", CreatedAt = now });
        context.DatSources.Add(new DatSourceEntity { Id = 25, CatalogSourceId = 24, CreatedAt = now });
        await SeedVersionAsync(context, datId: 9, fileId: 52, sourceId: 25, platformId: 10, lifecycle: DatFileLifecycle.Active);
        context.SourceEntries.Add(new SourceEntryEntity
        {
            Id = 31,
            CatalogSourceId = 24,
            PlatformId = 10,
            EntryKey = "Other Source Game",
            Name = "Other Source Game",
            CreatedAt = now
        });
        context.DatGames.Add(new DatGameEntity { Id = 41, DatFileId = 9, SourceEntryId = 31, Name = "Other Source Game", CreatedAt = now });
        context.TitleSourceLinks.Add(new TitleSourceLinkEntity { SourceEntryId = 31, TitleId = 101, CreatedAt = now });
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
    }

    private static async IAsyncEnumerable<ErrorOr<DatGame>> ExistingGameWithOwnedRom(int datFileId)
    {
        await Task.CompletedTask;
        var game = DatGame.CreateNew(datFileId, "Source Game");
        game.AddRom(DatRom.CreateNew("owned.rom", 1, CrcOne, Md5One, Sha1One));
        yield return game;
    }

    private sealed class PauseBeforeTitleLock(int titleId) : DbCommandInterceptor
    {
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken ct = default)
        {
            await PauseAsync(command, ct);
            return result;
        }

        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken ct = default)
        {
            await PauseAsync(command, ct);
            return result;
        }

        private async Task PauseAsync(DbCommand command, CancellationToken ct)
        {
            if (command.CommandText.Contains("romd.\"Titles\"", StringComparison.Ordinal) &&
                (command.CommandText.Contains("FOR NO KEY UPDATE", StringComparison.Ordinal) ||
                 command.CommandText.StartsWith("UPDATE", StringComparison.Ordinal)) &&
                command.Parameters.Cast<DbParameter>().Any(parameter => parameter.Value is int id && id == titleId))
            {
                Reached.TrySetResult();
                await Resume.Task.WaitAsync(ct);
            }
        }
    }

    [Fact]
    public async Task ReplaceIngest_PausedInItsGameStream_SamePlatformRebuildCommitsAndTheIngestStillLeavesThePlatformDirty()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedCatalogMutationGraphAsync(database.Context, routed: true);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var ingestContext = database.CreateReadContext();
        var ingest = await StartReplaceIngestPausedInItsGameStreamAsync(
            ingestContext, release.Task, limit.Token, FullDerivationBatch("Source Title"));
        try
        {
            (await RealProjection(database).RebuildPlatformAsync(10, limit.Token)).ShouldBeTrue();
            await using var rebuilt = database.CreateReadContext();
            (await rebuilt.Platforms.SingleAsync(platform => platform.Id == 10)).CatalogRebuildState
                .ShouldBe(CatalogRebuildState.Clean);
        }
        finally
        {
            release.TrySetResult();
            await Task.WhenAny(ingest);
        }

        (await ingest).IsError.ShouldBeFalse();
        await using var read = database.CreateReadContext();
        (await read.Platforms.SingleAsync(platform => platform.Id == 10)).CatalogRebuildState
            .ShouldBe(CatalogRebuildState.Dirty);
    }

    [Fact]
    public async Task ReplaceIngest_RedeliveredAfterItsCommitWhileTheSourceLockIsHeld_ReturnsThePendingVersion()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedPlatformFileAndDatAsync(database.Context, datId: 7, fileId: 17, platformId: 10);
        await SeedFileAsync(database.Context, fileId: 51, createdAt: DateTimeOffset.UtcNow);
        int sourceId = (await database.Context.DatSources.AsNoTracking().SingleAsync()).Id;
        await SeedVersionAsync(
            database.Context, datId: 8, fileId: 51, sourceId, platformId: 10,
            lifecycle: DatFileLifecycle.PendingActivation);
        await using var holder = database.CreateReadContext();
        await using var held = await holder.Database.BeginTransactionAsync();
        (await DatSourceLock.TryAcquireAsync(holder, sourceId, CancellationToken.None)).ShouldBeTrue();

        var result = await NewReplaceIngestHandler(database, database.UnitOfWork, storedFileId: 51)
            .HandleAsync(IngestDatCommand.Create(new MemoryStream([1]), "redelivered.dat", platformId: 10,
                replacesDatSourceId: sourceId, expectedActiveDatId: 7).Value);

        result.IsError.ShouldBeFalse();
        result.Value.DatFile.Id.ShouldBe(8);
    }

    /// <summary>Replaces the mutation graph's source 21, reviewed against its active DAT 7.</summary>
    private static IngestDatCommand ReplaceMutationDatCommand() => IngestDatCommand.Create(
        new MemoryStream([1]), "replacement.dat", platformId: 10, replacesDatSourceId: 21, expectedActiveDatId: 7).Value;

    /// <summary>
    ///     Derivation writes entries, titles and links one full batch at a time, so a stream that pauses after these
    ///     games has them flushed in its open transaction. The first game is <paramref name="firstGame" />.
    /// </summary>
    private static IReadOnlyList<string> FullDerivationBatch(string firstGame) =>
        [firstGame, .. Enumerable.Range(1, TitleMatchingContract.MaxBatchSize - 1).Select(index => $"Paused Game {index}")];

    private static async Task<int?> LinkedTitleIdAsync(RomdDbContext read, string entryKey)
    {
        int entryId = (await read.SourceEntries.SingleAsync(entry => entry.EntryKey == entryKey)).Id;
        return (await read.TitleSourceLinks.SingleOrDefaultAsync(link => link.SourceEntryId == entryId))?.TitleId;
    }

    /// <summary>
    ///     Starts a replacement ingest on its own connection and returns once it has read
    ///     <paramref name="gameNames" /> from its game stream: the pending version is flushed and the transaction stays
    ///     open until <paramref name="release" /> completes.
    /// </summary>
    private static async Task<Task<ErrorOr<DatIngestResult>>> StartReplaceIngestPausedInItsGameStreamAsync(
        RomdDbContext context, Task release, CancellationToken limit, IReadOnlyList<string>? gameNames = null,
        bool firstGameIsBios = false)
    {
        var streaming = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var handler = NewReplaceIngestHandler(context, new EfUnitOfWork(context), storedFileId: 51,
            games: datFileId => PausedDatGameStream(streaming, release.WaitAsync(limit), datFileId, gameNames ?? [], firstGameIsBios));
        var ingest = handler.HandleAsync(ReplaceMutationDatCommand(), limit);
        await Task.WhenAny(streaming.Task, ingest);
        streaming.Task.IsCompleted.ShouldBeTrue("the ingest ended before it read its game stream");
        return ingest;
    }

    private static async IAsyncEnumerable<ErrorOr<DatGame>> PausedDatGameStream(
        TaskCompletionSource streaming, Task release, int datFileId, IReadOnlyList<string> gameNames, bool firstGameIsBios)
    {
        for (int i = 0; i < gameNames.Count; i++)
        {
            yield return DatGame.CreateNew(datFileId, gameNames[i], isBios: firstGameIsBios && i == 0);
        }

        streaming.SetResult();
        await release;
    }
}
