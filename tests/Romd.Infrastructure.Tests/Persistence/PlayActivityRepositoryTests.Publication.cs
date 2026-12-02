using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Romd.Consumer.Application;
using Romd.Domain.Libraries;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class PlayActivityRepositoryTests
{
    [Fact]
    public async Task Upsert_AssignmentChangesBeforeNewGrantIsPublished_RejectsReleaseFromPreviousLibrary()
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var command = ActivityCommand();
        await using var admin = _database.CreateContext();
        await SeedGroupingCatalogAsync(admin, command.Request.StartedAt);
        var nextLibrary = LibraryEntity.FromDomain(Library.CreateNew("New assignment", new(), now: DateTimeOffset.UnixEpoch));
        admin.Libraries.Add(nextLibrary);
        await admin.SaveChangesAsync(deadline.Token);
        await admin.MaterializedLibraryReleases.Where(row => row.LibraryId == _libraryId && row.CatalogReleaseId == 201)
            .ExecuteUpdateAsync(update => update.SetProperty(row => row.IsExposed, false), deadline.Token);

        var pause = new PauseBeforeReleaseProjection();
        await using var consumer = new RomdDbContext(_database.CreateOptions(builder => builder.AddInterceptors(pause)));
        var pending = RealActivityHandler(consumer).HandleAsync(command, deadline.Token);
        Exception? primary = null;
        try
        {
            await Task.WhenAny(pause.Entered.Task, pending).WaitAsync(deadline.Token);
            pending.IsCompleted.ShouldBeFalse("The first assignment has been read and the release query is paused.");
            (await admin.Users.Where(user => user.Id == UserId)
                .ExecuteUpdateAsync(update => update.SetProperty(user => user.LibraryId, nextLibrary.Id), deadline.Token)).ShouldBe(1);

            await using var publisher = _database.CreateContext();
            await using var publication = await publisher.Database.BeginTransactionAsync(deadline.Token);
            await StagePlayLibraryPublicationAsync(publisher, _libraryId, deadline.Token);
            await publication.CommitAsync(deadline.Token);

            pause.Resume.TrySetResult();
            var result = await pending;
            result.IsError.ShouldBeTrue();
            result.FirstError.Code.ShouldBe(ConsumerErrors.TitleNotFound().Code);
            (await admin.PlaySessions.AnyAsync(deadline.Token)).ShouldBeFalse();
            (await admin.MaterializedLibraryReleases.SingleAsync(row => row.LibraryId == _libraryId && row.CatalogReleaseId == 201,
                deadline.Token)).IsExposed.ShouldBeTrue();
        }
        catch (Exception error)
        {
            primary = error;
            throw;
        }
        finally
        {
            pause.Resume.TrySetResult();
            await PostgreSqlLockQueue.CancelAndJoinAsync(deadline, primary, pending);
        }
    }

    [Fact]
    public async Task Publication_HoldsSharedFence_PlayWriteCommitsAndTitleMergeWaits()
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var command = ActivityCommand();
        await using var publisher = _database.CreateContext();
        await SeedGroupingCatalogAsync(publisher, command.Request.StartedAt);
        await using var publication = await publisher.Database.BeginTransactionAsync(deadline.Token);
        await StagePlayLibraryPublicationAsync(publisher, _libraryId, deadline.Token);

        await using var consumer = _database.CreateContext();
        var played = await RealActivityHandler(consumer).HandleAsync(command, deadline.Token);
        played.IsError.ShouldBeFalse();
        (await consumer.PlaySessions.SingleAsync(deadline.Token)).SessionId.ShouldBe(command.SessionId);

        await using var writer = _database.CreateContext();
        var (pending, waited) = await _database.StartWaitingForALockAsync(writer, async ct =>
        {
            await MergeAndPublishAsync(writer, 101, 102, ct);
            return true;
        }, deadline.Token);
        Exception? primary = null;
        try
        {
            waited.ShouldBeTrue("The exclusive title merge must wait for publication to commit.");
            await publication.CommitAsync(deadline.Token);
            await pending;
            (await writer.PlaySessions.SingleAsync(deadline.Token)).TitleId.ShouldBe(102);
        }
        catch (Exception error)
        {
            primary = error;
            throw;
        }
        finally
        {
            await PostgreSqlLockQueue.CancelAndJoinAsync(deadline, primary, pending);
        }
    }

    [Fact]
    public async Task Publication_LibrariesShareCatalog_SecondLibraryCommitsWhileFirstRemainsOpen()
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        await using var first = _database.CreateContext();
        await using var second = _database.CreateContext();
        var secondLibrary = LibraryEntity.FromDomain(Library.CreateNew("Second library", new(), now: DateTimeOffset.UnixEpoch));
        second.Libraries.Add(secondLibrary);
        await second.SaveChangesAsync(deadline.Token);

        await using var firstTransaction = await first.Database.BeginTransactionAsync(deadline.Token);
        await StagePlayLibraryPublicationAsync(first, _libraryId, deadline.Token);
        await using var secondTransaction = await second.Database.BeginTransactionAsync(deadline.Token);
        await StagePlayLibraryPublicationAsync(second, secondLibrary.Id, deadline.Token);
        await secondTransaction.CommitAsync(deadline.Token);

        await using var observer = _database.CreateContext();
        var generations = await observer.Libraries.ToDictionaryAsync(row => row.Id, row => row.MaterializationGeneration, deadline.Token);
        generations[_libraryId].ShouldBe(0);
        generations[secondLibrary.Id].ShouldBe(1);
        (await observer.MaterializedLibraryReleases.SingleAsync(row => row.LibraryId == secondLibrary.Id, deadline.Token))
            .CatalogReleaseId.ShouldBe(201);
        await firstTransaction.CommitAsync(deadline.Token);
        (await observer.Libraries.SingleAsync(row => row.Id == _libraryId, deadline.Token)).MaterializationGeneration.ShouldBe(1);
        (await observer.MaterializedLibraryReleases.SingleAsync(row => row.LibraryId == _libraryId, deadline.Token))
            .CatalogReleaseId.ShouldBe(201);
    }

    [Fact]
    public async Task Publication_WaitsForExclusiveFence_UnfencedIngestCanRotateTokenBeforeActivation()
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var capture = new PublicationFenceTimeout();
        await using var publisher = new RomdDbContext(_database.CreateOptions(builder => builder.AddInterceptors(capture)));
        var repository = new LibraryRepository(publisher);
        var candidateLibrary = (await repository.GetByIdAsync(_libraryId, deadline.Token))!;
        var candidate = PlayLibraryProjection(_libraryId);

        await using var holder = _database.CreateContext();
        await using var held = await holder.Database.BeginTransactionAsync(deadline.Token);
        await CatalogTopologyFence.AcquireAsync(holder, deadline.Token);

        publisher.Database.SetCommandTimeout(5);
        await using var publication = await publisher.Database.BeginTransactionAsync(deadline.Token);
        var (pending, waited) = await _database.StartWaitingForALockAsync(publisher,
            ct => repository.StageMaterializedProjectionsAndActivateAsync(_libraryId, candidate, 1, candidateLibrary.MaterializationRevision, ct),
            deadline.Token);
        Exception? primary = null;
        try
        {
            waited.ShouldBeTrue();
            capture.CommandTimeout.ShouldBe(0);

            // The ingest writes its source facts and rotates affected libraries in one transaction, without the fence.
            await using var ingester = _database.CreateContext();
            await using var ingest = await ingester.Database.BeginTransactionAsync(deadline.Token);
            var source = new CatalogSourceEntity { Kind = "Dat", Status = "Active" };
            ingester.CatalogSources.Add(source);
            await ingester.SaveChangesAsync(deadline.Token);
            ingester.SourceEntries.Add(new()
            {
                CatalogSourceId = source.Id,
                PlatformId = 91,
                EntryKey = "new-entry",
                Name = "New entry"
            });
            await ingester.SaveChangesAsync(deadline.Token);
            await new LibraryRepository(ingester).FlagForRematerializationByPlatformAsync(91, deadline.Token);
            await ingest.CommitAsync(deadline.Token);

            await held.CommitAsync(deadline.Token);
            (await pending).ShouldBeFalse();
            publisher.Database.GetCommandTimeout().ShouldBe(5);
            await publication.CommitAsync(deadline.Token);

            var stored = (await repository.GetByIdAsync(_libraryId, deadline.Token))!;
            stored.MaterializationRevision.ShouldNotBe(candidateLibrary.MaterializationRevision);
            stored.MaterializationGeneration.ShouldBe(candidateLibrary.MaterializationGeneration);
            stored.NeedsMaterialization.ShouldBeTrue();
            (await publisher.MaterializedLibraryReleases.OrderBy(row => row.DatGameId)
                .Select(row => row.CatalogReleaseId).ToArrayAsync(deadline.Token)).ShouldBe([201, 202]);
        }
        catch (Exception error)
        {
            primary = error;
            throw;
        }
        finally
        {
            await PostgreSqlLockQueue.CancelAndJoinAsync(deadline, primary, pending);
        }
    }

    private static async Task StagePlayLibraryPublicationAsync(RomdDbContext db, int libraryId, CancellationToken ct)
    {
        var repository = new LibraryRepository(db);
        var library = (await repository.GetByIdAsync(libraryId, ct))!;
        (await repository.StageMaterializedProjectionsAndActivateAsync(
            libraryId, PlayLibraryProjection(libraryId), 1, library.MaterializationRevision, ct)).ShouldBeTrue();
    }

    private static MaterializedLibraryProjection PlayLibraryProjection(int libraryId) => new(
        [new(libraryId, 101, 91, null, true, true, true, 1, 1, 1, LibraryTitleAvailability.Playable)],
        [new(libraryId, 101, 201, 201, 201, 91, true, true, true, true, false, null, true, "Test")]);

    private sealed class PublicationFenceTimeout : DbCommandInterceptor
    {
        public int? CommandTimeout { get; private set; }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("pg_advisory_xact_lock_shared", StringComparison.Ordinal))
                CommandTimeout = command.CommandTimeout;
            return base.NonQueryExecutingAsync(command, eventData, result, cancellationToken);
        }
    }

    private sealed class PauseBeforeReleaseProjection : DbCommandInterceptor
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("\"MaterializedLibraryReleases\"", StringComparison.Ordinal) && Entered.TrySetResult())
                await Resume.Task.WaitAsync(cancellationToken);
            return result;
        }
    }
}
