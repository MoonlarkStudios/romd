using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Ingestion.Jobs.Commands.CancelJob;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Application.Common.Security;
using Romd.Domain.Identity;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Libraries;
using Romd.Infrastructure.Realtime;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Libraries;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests;

public sealed partial class AdminMutationOutboxAtomicityTests
{
    [Theory]
    [InlineData("cancelled")]
    [InlineData("expired")]
    [InlineData("reclaimed")]
    public async Task QueueSafety_PublicationWaitingForTopology_LosesExecutionWithoutPublishing(string change)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var database = await TestDatabase.CreateAsync();
        await SeedQueueMaterializationAsync(database, 1, 3);
        var job = await AddQueueMaterializationAsync(database, 1);
        var clock = new ManualTimeProvider(DateTimeOffset.UtcNow);
        var options = new JobExecutionClaimOptions();
        await using var claimDb = database.CreateReadContext();
        var claims = new ClaimedJobRepository<MaterializationJob, MaterializationJobRepository>(
            new MaterializationJobRepository(claimDb, clock), claimDb, clock, options);
        var claim = (await claims.TryClaimExecutionAsync(job.Id, "queued-publication", deadline.Token)).ShouldNotBeNull();

        await using var holder = database.CreateReadContext();
        await using var held = await holder.Database.BeginTransactionAsync(deadline.Token);
        await CatalogTopologyFence.AcquireAsync(holder, deadline.Token);

        await using var worker = database.CreateReadContext();
        int processId = await worker.OpenBackendProcessIdAsync(deadline.Token);
        var (pending, waited) = await PostgreSqlLockQueue.StartAndObserveAsync(async ct =>
        {
            using var fence = JobExecutionFenceScope.Enter(job.Id, claim.FenceToken, clock);
            var work = new EfUnitOfWork(worker);
            var libraries = new LibraryRepository(worker);
            var service = new LibraryMaterializationService(libraries, new MaterializationDataProvider(worker),
                CatalogProjectionTestFactory.Create(worker), new AdminRealtimeOutbox(worker, clock), work,
                NullLogger<LibraryMaterializationService>.Instance, new MaterializationJobRepository(worker, clock), clock, work);
            var executor = new MaterializationJobExecutor(service, libraries, clock, NullLogger<MaterializationJobExecutor>.Instance);
            var execution = new JobContext(null, async token =>
            {
                (await claims.TryUpdateClaimedAsync(claim.Job, claim.FenceToken, token)).ShouldBeTrue();
            }, ct);
            await executor.ExecuteAsync(claim.Job, execution);
            return true;
        }, (operation, ct) => WaitForSharedPublicationFenceAsync(holder, processId, operation, ct), deadline.Token);

        Exception? observed = null;
        Task? cancellationCall = null;
        Guid? remainingToken = claim.FenceToken;
        await using var admin = database.CreateReadContext();
        try
        {
            waited.ShouldBeTrue();
            if (change == "cancelled")
            {
                var actor = Substitute.For<ICurrentUser>();
                actor.UserId.Returns(Guid.NewGuid());
                actor.HasRole(RomdRoleType.Manager).Returns(true);
                var jobs = new JobRepository(admin, clock);
                var delivery = Substitute.For<IJobDeliveryCancellation>();
                var handler = new CancelJobCommandHandler(jobs, new JobCancellationStore(admin, jobs),
                    Substitute.For<IMediaReconciliationRequests>(), new EfUnitOfWork(admin), actor, clock, delivery,
                    NullLogger<CancelJobCommandHandler>.Instance);
                var cancelling = handler.HandleAsync(new(job.Id), deadline.Token);
                cancellationCall = cancelling;
                (await cancelling.WaitAsync(TimeSpan.FromSeconds(5), deadline.Token)).IsError.ShouldBeFalse();
                await delivery.Received(1).RequestStopAsync("queued-publication", CancellationToken.None);
                (await admin.Jobs.SingleAsync(deadline.Token)).Phase.ShouldBe("Cancelled");
                remainingToken = null;
            }
            else
            {
                clock.Advance(options.LeaseDuration + TimeSpan.FromSeconds(1));
                if (change == "reclaimed")
                {
                    var successor = (await claims.TryClaimExecutionAsync(job.Id, "successor", deadline.Token)).ShouldNotBeNull();
                    successor.FenceToken.ShouldNotBe(claim.FenceToken);
                    remainingToken = successor.FenceToken;
                }
            }

            await AssertQueueProjectionsAsync(database, 1, 0, 0);
            pending.IsCompleted.ShouldBeFalse();
            await held.CommitAsync(deadline.Token);
            observed = await Should.ThrowAsync<JobExecutionOwnershipLostException>(() => pending);
            worker.Database.CurrentTransaction.ShouldBeNull();
            await AssertQueueProjectionsAsync(database, 1, 0, 0);
            var stored = await admin.Set<MaterializationJobEntity>().SingleAsync(deadline.Token);
            stored.Phase.ShouldBe(change == "cancelled" ? "Cancelled" : "Materializing");
            stored.ExecutionFenceToken.ShouldBe(remainingToken);
            stored.PublishedGeneration.ShouldBeNull();
            (await admin.AdminRealtimeOutboxEvents.AnyAsync(deadline.Token)).ShouldBeFalse();
        }
        catch (Exception error)
        {
            observed = error;
            throw;
        }
        finally
        {
            if (holder.Database.CurrentTransaction is not null)
                await held.RollbackAsync(CancellationToken.None);
            await PostgreSqlLockQueue.CancelAndJoinAsync(deadline, observed,
                cancellationCall is null ? [pending] : [pending, cancellationCall]);
        }
    }

    private static async Task<bool> WaitForSharedPublicationFenceAsync(RomdDbContext observer, int backend, Task pending,
        CancellationToken ct)
    {
        while (!pending.IsCompleted)
        {
            if (await observer.Database.SqlQuery<bool>($"""
                    SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = {backend} AND locktype = 'advisory'
                        AND mode = 'ShareLock' AND NOT granted) AS "Value"
                    """).SingleAsync(ct))
                return true;
            await Task.Delay(10, ct);
        }

        await pending;
        return false;
    }
}
