using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using OpenIddict.EntityFrameworkCore;
using Romd.Admin.Application.Common.Realtime;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Models;
using Romd.Contracts.Management.Realtime;
using Romd.Domain.Jobs;
using Romd.Persistence.Realtime;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Infrastructure.Realtime;
using Romd.Infrastructure.Tests.Helpers;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

using ContractJob = Romd.Contracts.Management.Models.Job;
using ContractUploadJob = Romd.Contracts.Management.Models.UploadJob;

using Job = Romd.Domain.Jobs.Job;
using UploadJob = Romd.Domain.Jobs.UploadJob;

namespace Romd.Infrastructure.Tests.Realtime;

public sealed class AdminRealtimeOutboxTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2026, 6, 4, 12, 0, 0, TimeSpan.Zero);
    private const int PersistedSchemaVersion = 7;
    private readonly PostgreSqlTestDatabase _connection;
    private readonly DbContextOptions<RomdDbContext> _contextOptions;
    private readonly ManualTimeProvider _timeProvider = new(Now);

    public static TheoryData<int, string> StructurallyInvalidLibraryUpdatedPayloads => new()
    {
        { AdminRealtimeSchemaVersions.Initial, "{}" },
        {
            AdminRealtimeSchemaVersions.Initial,
            "{\"LibraryId\":23,\"Name\":\"Legacy\",\"ItemCount\":4,\"ConfigurationState\":\"Valid\"}"
        },
        { AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity, "{}" },
        {
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            $"{{\"LibraryId\":\"{IdCoder.Encode(23)}\",\"Name\":\"Current\",\"ItemCount\":4,\"ConfigurationState\":\"Valid\"}}"
        }
    };

    public static TheoryData<int, string> SemanticallyInvalidLibraryUpdatedPayloads => new()
    {
        {
            AdminRealtimeSchemaVersions.Initial,
            "{\"LibraryId\":0,\"Name\":\"Legacy\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"Valid\"}"
        },
        {
            AdminRealtimeSchemaVersions.Initial,
            "{\"LibraryId\":23,\"Name\":\" \",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"Valid\"}"
        },
        {
            AdminRealtimeSchemaVersions.Initial,
            "{\"LibraryId\":23,\"Name\":\"Legacy\",\"NeedsMaterialization\":false,\"ItemCount\":-1,\"ConfigurationState\":\"Valid\"}"
        },
        {
            AdminRealtimeSchemaVersions.Initial,
            "{\"LibraryId\":23,\"Name\":\"Legacy\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\" \"}"
        },
        {
            AdminRealtimeSchemaVersions.Initial,
            "{\"LibraryId\":23,\"Name\":\"Legacy\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"Bogus\"}"
        },
        {
            AdminRealtimeSchemaVersions.Initial,
            "{\"LibraryId\":23,\"Name\":\"Legacy\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"valid\"}"
        },
        {
            AdminRealtimeSchemaVersions.Initial,
            "{\"LibraryId\":23,\"Name\":\"Legacy\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"Valid, Invalid\"}"
        },
        {
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            "{\"LibraryId\":\"invalid!\",\"Name\":\"Current\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"Valid\"}"
        },
        {
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            // Raw Sqids decodes "eED9Qbk" to 42, whose canonical encoding is "eD9Qbk".
            "{\"LibraryId\":\"eED9Qbk\",\"Name\":\"Current\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"Valid\"}"
        },
        {
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            $"{{\"LibraryId\":\"{IdCoder.Encode(23)}\",\"Name\":\" \",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"Valid\"}}"
        },
        {
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            $"{{\"LibraryId\":\"{IdCoder.Encode(23)}\",\"Name\":\"Current\",\"NeedsMaterialization\":false,\"ItemCount\":-1,\"ConfigurationState\":\"Valid\"}}"
        },
        {
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            $"{{\"LibraryId\":\"{IdCoder.Encode(23)}\",\"Name\":\"Current\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\" \"}}"
        },
        {
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            $"{{\"LibraryId\":\"{IdCoder.Encode(23)}\",\"Name\":\"Current\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"Bogus\"}}"
        },
        {
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            $"{{\"LibraryId\":\"{IdCoder.Encode(23)}\",\"Name\":\"Current\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"valid\"}}"
        },
        {
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            $"{{\"LibraryId\":\"{IdCoder.Encode(23)}\",\"Name\":\"Current\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"Valid, Invalid\"}}"
        }
    };

    public AdminRealtimeOutboxTests()
    {
        _connection = PostgreSqlTestDatabase.Create();

        _contextOptions = new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(_connection.ConnectionString)
            .Options;

        using var db = CreateDb();
    }

    [Fact]
    public async Task EnqueueAsync_Event_EnlistsPendingRowWithoutSavingOrCommitting()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);

        await outbox.EnqueueAsync(AdminRealtimeEventTypes.StorageStatsChanged, CancellationToken.None);

        db.Entry(db.AdminRealtimeOutboxEvents.Local.Single()).State.ShouldBe(EntityState.Added);
        await using (var beforeSaveDb = CreateDb())
        {
            (await beforeSaveDb.AdminRealtimeOutboxEvents.CountAsync()).ShouldBe(0);
        }

        await db.SaveChangesAsync();
        var row = await db.AdminRealtimeOutboxEvents.SingleAsync();
        row.EventType.ShouldBe(AdminRealtimeEventTypes.StorageStatsChanged);
        row.PayloadJson.ShouldBe("{}");
        row.SchemaVersion.ShouldBe(AdminRealtimeSchemaVersions.Initial);
        row.CreatedAtUtc.ShouldBe(Now);
        row.AvailableAtUtc.ShouldBe(Now);
        row.ProcessedAtUtc.ShouldBeNull();
        row.Attempts.ShouldBe(0);
        row.LastError.ShouldBeNull();
    }

    [Fact]
    public async Task EnqueueCoalescedAsync_NoPendingSignal_InsertsRowThatCommitsOrRollsBackWithCaller()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);

        await using (var rolledBack = await db.Database.BeginTransactionAsync())
        {
            await outbox.EnqueueCoalescedAsync([AdminRealtimeEventTypes.StorageStatsChanged]);
            await rolledBack.RollbackAsync();
        }
        (await db.AdminRealtimeOutboxEvents.CountAsync()).ShouldBe(0);

        await using (var committed = await db.Database.BeginTransactionAsync())
        {
            await outbox.EnqueueCoalescedAsync([AdminRealtimeEventTypes.StorageStatsChanged]);
            await committed.CommitAsync();
        }

        var row = await db.AdminRealtimeOutboxEvents.SingleAsync();
        row.EventType.ShouldBe(AdminRealtimeEventTypes.StorageStatsChanged);
        row.PayloadJson.ShouldBe("{}");
        row.SchemaVersion.ShouldBe(AdminRealtimeSchemaVersions.Initial);
        row.CreatedAtUtc.ShouldBe(Now);
        row.AvailableAtUtc.ShouldBe(Now);
        row.ProcessedAtUtc.ShouldBeNull();
        row.ClaimId.ShouldBeNull();
        row.Attempts.ShouldBe(0);
    }

    [Fact]
    public async Task EnqueueCoalescedAsync_WithoutCallerTransaction_Throws()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);

        await Should.ThrowAsync<InvalidOperationException>(
            () => outbox.EnqueueCoalescedAsync([AdminRealtimeEventTypes.StorageStatsChanged]));

        (await db.AdminRealtimeOutboxEvents.CountAsync()).ShouldBe(0);
    }

    [Fact]
    public async Task EnqueueCoalescedAsync_UnclaimedPendingSignal_ReusesItAndDelaysClaimUntilCommit()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.StorageStatsChanged);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.CoverageStatsChanged);
        await using var relayDb = CreateDb();
        var relay = new AdminRealtimeOutbox(relayDb, _timeProvider);
        Task<IReadOnlyList<AdminRealtimeOutboxMessage>> claim;

        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            for (int i = 0; i < 3; i++)
            {
                await outbox.EnqueueCoalescedAsync([AdminRealtimeEventTypes.StorageStatsChanged]);
            }

            claim = relay.ClaimPendingAsync(10, TimeSpan.FromMinutes(1));
            // The reused signal must not be delivered before the mutation it covers commits.
            (await Task.WhenAny(claim, Task.Delay(TimeSpan.FromMilliseconds(500)))).ShouldNotBe(claim);
            await transaction.CommitAsync();
        }

        (await claim).Select(message => message.EventType).ShouldBe([
            AdminRealtimeEventTypes.StorageStatsChanged,
            AdminRealtimeEventTypes.CoverageStatsChanged
        ]);
        (await db.AdminRealtimeOutboxEvents.CountAsync()).ShouldBe(2);
    }

    [Fact]
    public async Task EnqueueCoalescedAsync_PendingSignalClaimedOrFailed_InsertsNewSignal()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.HealthStatsChanged);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.HealthStatsChanged);
        var claimed = await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1));
        await outbox.MarkFailedAsync(claimed[1].Id, "SignalR unavailable", TimeSpan.FromSeconds(30));

        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await outbox.EnqueueCoalescedAsync([AdminRealtimeEventTypes.HealthStatsChanged]);
            await transaction.CommitAsync();
        }

        var inserted = await db.AdminRealtimeOutboxEvents.SingleAsync(row => row.Attempts == 0);
        inserted.EventType.ShouldBe(AdminRealtimeEventTypes.HealthStatsChanged);
        inserted.AvailableAtUtc.ShouldBe(Now);
        (await db.AdminRealtimeOutboxEvents.CountAsync()).ShouldBe(3);
    }

    [Fact]
    public async Task EnqueueCoalescedAsync_TypesInDifferentPendingStates_CoalescesEachTypeInOneCommand()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.CoverageStatsChanged);
        await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1));
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.StorageStatsChanged);
        int seededId = await db.AdminRealtimeOutboxEvents.MaxAsync(row => row.Id);
        var commands = new NonQueryCounterInterceptor();
        await using var ingestDb = new RomdDbContext(new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(_connection.ConnectionString)
            .AddInterceptors(commands)
            .Options);
        var ingestOutbox = new AdminRealtimeOutbox(ingestDb, _timeProvider);

        await using (var transaction = await ingestDb.Database.BeginTransactionAsync())
        {
            await ingestOutbox.EnqueueCoalescedAsync([
                AdminRealtimeEventTypes.StorageStatsChanged,
                AdminRealtimeEventTypes.CoverageStatsChanged,
                AdminRealtimeEventTypes.HealthStatsChanged
            ]);
            commands.Count.ShouldBe(1);
            await transaction.CommitAsync();
        }

        // Storage reuses its unclaimed signal; claimed Coverage and absent Health each get a new row.
        var inserted = await db.AdminRealtimeOutboxEvents.AsNoTracking()
            .Where(row => row.Id > seededId)
            .OrderBy(row => row.Id)
            .ToListAsync();
        inserted.Select(row => row.EventType).ShouldBe([
            AdminRealtimeEventTypes.CoverageStatsChanged,
            AdminRealtimeEventTypes.HealthStatsChanged
        ]);
        inserted.ShouldAllBe(row => row.ClaimId == null && row.Attempts == 0 && row.AvailableAtUtc == Now);
        (await db.AdminRealtimeOutboxEvents.CountAsync()).ShouldBe(4);
    }

    [Fact]
    public async Task EnqueueCoalescedAsync_RepeatedTypeWithoutPendingSignal_InsertsOneRow()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);

        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await outbox.EnqueueCoalescedAsync([
                AdminRealtimeEventTypes.HealthStatsChanged,
                AdminRealtimeEventTypes.HealthStatsChanged
            ]);
            await transaction.CommitAsync();
        }

        (await db.AdminRealtimeOutboxEvents.SingleAsync()).EventType.ShouldBe(AdminRealtimeEventTypes.HealthStatsChanged);
    }

    [Fact]
    public async Task EnqueueCoalescedAsync_ConcurrentWriterHoldsPendingSignal_InsertsWithoutWaiting()
    {
        await using var firstDb = CreateDb();
        await using var secondDb = CreateDb();
        var first = new AdminRealtimeOutbox(firstDb, _timeProvider);
        var second = new AdminRealtimeOutbox(secondDb, _timeProvider);
        await EnqueueAndSaveAsync(first, firstDb, AdminRealtimeEventTypes.CoverageStatsChanged);

        await using var firstTransaction = await firstDb.Database.BeginTransactionAsync();
        await first.EnqueueCoalescedAsync([AdminRealtimeEventTypes.CoverageStatsChanged]);
        await using (var secondTransaction = await secondDb.Database.BeginTransactionAsync())
        {
            var enqueue = second.EnqueueCoalescedAsync([AdminRealtimeEventTypes.CoverageStatsChanged]);
            (await Task.WhenAny(enqueue, Task.Delay(TimeSpan.FromSeconds(10)))).ShouldBe(enqueue);
            await enqueue;
            await secondTransaction.CommitAsync();
        }
        await firstTransaction.CommitAsync();

        (await firstDb.AdminRealtimeOutboxEvents.CountAsync()).ShouldBe(2);
    }

    [Fact]
    public async Task EnqueueAsync_LibraryUpdatedPayload_UsesOpaqueIdentitySchemaVersion()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var payload = new AdminRealtimeLibraryUpdatedPayload(
            IdCoder.Encode(17),
            "Curated",
            true,
            9,
            "Valid");

        await outbox.EnqueueAsync(AdminRealtimeEventTypes.LibraryUpdated, payload, CancellationToken.None);
        await db.SaveChangesAsync();

        var row = await db.AdminRealtimeOutboxEvents.SingleAsync();
        row.SchemaVersion.ShouldBe(AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity);
        AdminRealtimePayloadSerializer.Deserialize<AdminRealtimeLibraryUpdatedPayload>(row.PayloadJson)
            .ShouldBe(payload);
    }

    [Fact]
    public async Task SchemaVersion_RowInsertedWithoutIt_DefaultsToInitialAndRoundTripsThroughClaim()
    {
        await using var db = CreateDb();
        await db.Database.ExecuteSqlRawAsync(
            $$"""
             INSERT INTO {{PostgreSqlConfiguration.SchemaName}}."AdminRealtimeOutboxEvents"
                 ("EventType", "PayloadJson", "CreatedAtUtc", "AvailableAtUtc", "Attempts")
             VALUES
                 ({0}, {1}, {2}, {3}, 0)
             """,
            AdminRealtimeEventTypes.HealthStatsChanged,
            "{}",
            Now.ToUnixTimeMilliseconds(),
            Now.ToUnixTimeMilliseconds());

        var row = await db.AdminRealtimeOutboxEvents.SingleAsync();
        row.SchemaVersion.ShouldBe(AdminRealtimeSchemaVersions.Initial);

        string? columnDefault = await db.Database
            .SqlQueryRaw<string?>(
                $"""
                 SELECT column_default AS "Value"
                 FROM information_schema.columns
                 WHERE table_schema = '{PostgreSqlConfiguration.SchemaName}'
                   AND table_name = 'AdminRealtimeOutboxEvents'
                   AND column_name = 'SchemaVersion'
                 """)
            .SingleAsync();
        columnDefault.ShouldBe("1");

        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var claimed = (await outbox.ClaimPendingAsync(1, TimeSpan.FromMinutes(1))).Single();
        claimed.SchemaVersion.ShouldBe(AdminRealtimeSchemaVersions.Initial);
    }

    [Fact]
    public async Task ClaimPendingAsync_PendingRows_ReturnsOrderedRowsAndLeasesThem()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.CoverageStatsChanged);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.HealthStatsChanged);

        var messages = await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1), CancellationToken.None);

        messages.Select(message => message.EventType).ShouldBe([
            AdminRealtimeEventTypes.CoverageStatsChanged,
            AdminRealtimeEventTypes.HealthStatsChanged
        ]);

        var rows = await db.AdminRealtimeOutboxEvents
            .OrderBy(row => row.Id)
            .ToListAsync();
        rows.ShouldAllBe(row => row.Attempts == 1);
        rows.ShouldAllBe(row => row.ClaimId != null);
        rows.ShouldAllBe(row => row.ClaimedAtUtc == Now);
        rows.ShouldAllBe(row => row.AvailableAtUtc == Now.AddMinutes(1));
    }

    [Fact]
    public async Task ClaimPendingAsync_UnexpiredLease_DoesNotReturnDuplicate()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.HealthStatsChanged);

        var firstClaim = await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1), CancellationToken.None);
        var secondClaim = await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1), CancellationToken.None);

        firstClaim.Count.ShouldBe(1);
        secondClaim.ShouldBeEmpty();
    }

    [Fact]
    public async Task ClaimPendingAsync_DispatcherShutsDownAfterClaim_ReclaimsRowAfterLeaseExpiry()
    {
        int claimedId;
        await using (var firstProcessDb = CreateDb())
        {
            var firstProcessOutbox = new AdminRealtimeOutbox(firstProcessDb, _timeProvider);
            await EnqueueAndSaveAsync(firstProcessOutbox, firstProcessDb, AdminRealtimeEventTypes.HealthStatsChanged);
            claimedId = (await firstProcessOutbox.ClaimPendingAsync(
                10,
                TimeSpan.FromMinutes(1),
                CancellationToken.None)).Single().Id;
        }

        _timeProvider.Advance(TimeSpan.FromMinutes(2));

        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var messages = await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1), CancellationToken.None);

        messages.Count.ShouldBe(1);
        messages.Single().Id.ShouldBe(claimedId);
        var row = await db.AdminRealtimeOutboxEvents.SingleAsync();
        row.Attempts.ShouldBe(2);
        row.ClaimedAtUtc.ShouldBe(Now.AddMinutes(2));
    }

    [Fact]
    public async Task MarkProcessedAsync_ClaimedRow_SetsProcessedAtAndClearsClaim()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.HealthStatsChanged);
        var message = (await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1), CancellationToken.None)).Single();

        await outbox.MarkProcessedAsync(message.Id, CancellationToken.None);

        var row = await db.AdminRealtimeOutboxEvents.SingleAsync();
        row.ProcessedAtUtc.ShouldBe(Now);
        row.ClaimId.ShouldBeNull();
        row.ClaimedAtUtc.ShouldBeNull();
    }

    [Fact]
    public async Task MarkFailedAsync_ClaimedRow_StoresErrorAndSchedulesRetry()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.HealthStatsChanged);
        var message = (await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1), CancellationToken.None)).Single();

        await outbox.MarkFailedAsync(message.Id, "hub disconnected", TimeSpan.FromSeconds(30), CancellationToken.None);

        var row = await db.AdminRealtimeOutboxEvents.SingleAsync();
        row.ProcessedAtUtc.ShouldBeNull();
        row.LastError.ShouldBe("hub disconnected");
        row.AvailableAtUtc.ShouldBe(Now.AddSeconds(30));
        row.ClaimId.ShouldBeNull();
        row.ClaimedAtUtc.ShouldBeNull();
    }

    [Fact]
    public async Task DeleteProcessedOlderThanAsync_ProcessedRows_RemovesOnlyExpiredRows()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.StorageStatsChanged);
        await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.CoverageStatsChanged);
        var oldMessage = (await outbox.ClaimPendingAsync(1, TimeSpan.FromMinutes(1), CancellationToken.None)).Single();
        await outbox.MarkProcessedAsync(oldMessage.Id, CancellationToken.None);
        _timeProvider.Advance(TimeSpan.FromDays(8));

        int deleted = await outbox.DeleteProcessedOlderThanAsync(TimeSpan.FromDays(7), CancellationToken.None);

        deleted.ShouldBe(1);
        var remaining = await db.AdminRealtimeOutboxEvents.SingleAsync();
        remaining.EventType.ShouldBe(AdminRealtimeEventTypes.CoverageStatsChanged);
        remaining.ProcessedAtUtc.ShouldBeNull();
    }

    [Fact]
    public async Task OutboxJobNotifier_NotifyJobUpdatedAsync_EnqueuesContractPayload()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var notifier = new OutboxJobNotifier(
            outbox,
            db,
            new AdminRealtimeOutboxNotifierCommitGate(),
            NullLogger<OutboxJobNotifier>.Instance);
        db.Platforms.Add(new PlatformEntity { Id = 42, Ownership = Romd.Domain.ReferenceData.ReferenceOwnership.Installation, BaseName = "Test", BaseCompactLabel = "Test", CanonicalKey = "local-test", ShortName = "local-test", Name = "Test" });
        await db.SaveChangesAsync();
        var job = UploadJob.Create("library.zip", createdAt: _timeProvider.GetUtcNow(), platformId: 42);
        job.Start("hangfire-1", startedAt: _timeProvider.GetUtcNow());

        await notifier.NotifyJobUpdatedAsync(job, CancellationToken.None);

        var message = (await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1), CancellationToken.None)).Single();
        var payload = AdminRealtimePayloadSerializer.Deserialize<ContractJob>(message.PayloadJson);
        message.SchemaVersion.ShouldBe(2);
        var upload = payload.ShouldBeOfType<ContractUploadJob>();
        upload.Id.ShouldBe(job.Id);
        upload.SystemKey.ShouldNotBeNull();
        upload.Phase.ShouldBe(job.Phase);
    }

    [Fact]
    public async Task OutboxJobNotifier_CompletedExport_UsesConfiguredClockForDownloadStatus()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var notifier = new OutboxJobNotifier(outbox, db, new AdminRealtimeOutboxNotifierCommitGate(),
            NullLogger<OutboxJobNotifier>.Instance, _timeProvider);
        var completedAt = _timeProvider.GetUtcNow();
        var job = Romd.Domain.Jobs.ExportJob.CreateAllCatalog(createdAt: completedAt.AddMinutes(-10));
        job.Start("test-export", startedAt: completedAt.AddMinutes(-5));
        job.BeginPackaging();
        job.BeginStoring();
        job.SetExportPath(Path.GetFullPath("completed.zip"));
        job.Complete(completedAt: completedAt);

        _timeProvider.Advance(TimeSpan.FromHours(24) - TimeSpan.FromTicks(1));
        await notifier.NotifyJobUpdatedAsync(job);
        _timeProvider.Advance(TimeSpan.FromTicks(1));
        await notifier.NotifyJobUpdatedAsync(job);

        var messages = await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1));
        var downloads = messages.OrderBy(message => message.Id)
            .Select(message => AdminRealtimePayloadSerializer.Deserialize<ContractJob>(message.PayloadJson)
                .ShouldBeOfType<Romd.Contracts.Management.Models.ExportJob>().HasDownload);
        downloads.ShouldBe([true, false]);
    }

    [Fact]
    public async Task OutboxJobNotifier_NotifyTitleEnrichedAsync_EnqueuesInternalIdPayload()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var notifier = new OutboxJobNotifier(
            outbox,
            db,
            new AdminRealtimeOutboxNotifierCommitGate(),
            NullLogger<OutboxJobNotifier>.Instance);

        await notifier.NotifyTitleEnrichedAsync(10, 20, 30, CancellationToken.None);

        var message = (await outbox.ClaimPendingAsync(10, TimeSpan.FromMinutes(1), CancellationToken.None)).Single();
        var payload = AdminRealtimePayloadSerializer.Deserialize<AdminRealtimeTitleEnrichedOutboxPayload>(message.PayloadJson);
        message.EventType.ShouldBe(AdminRealtimeEventTypes.TitleEnriched);
        payload.ShouldBe(new AdminRealtimeTitleEnrichedOutboxPayload(10, 20, 30));
    }

    [Fact]
    public async Task OutboxStatsNotifier_NotifyHealthChangedAsync_EnqueuesHealthStatsEvent()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var notifier = new OutboxStatsNotifier(
            outbox,
            db,
            new AdminRealtimeOutboxNotifierCommitGate(),
            NullLogger<OutboxStatsNotifier>.Instance);

        await notifier.NotifyHealthChangedAsync(CancellationToken.None);

        var row = await db.AdminRealtimeOutboxEvents.SingleAsync();
        row.EventType.ShouldBe(AdminRealtimeEventTypes.HealthStatsChanged);
        row.PayloadJson.ShouldBe("{}");
    }

    [Fact]
    public async Task OutboxStatsNotifier_ConcurrentNotifications_SerializesScopedContextSaves()
    {
        var interceptor = new DelayingSaveChangesInterceptor();
        var options = new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(_connection.ConnectionString)
            .AddInterceptors(interceptor)
            .Options;
        await using var db = new RomdDbContext(options);
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var notifier = new OutboxStatsNotifier(
            outbox,
            db,
            new AdminRealtimeOutboxNotifierCommitGate(),
            NullLogger<OutboxStatsNotifier>.Instance);

        var first = notifier.NotifyStorageChangedAsync(CancellationToken.None);
        await interceptor.FirstSaveEntered.Task.WaitAsync(TimeSpan.FromSeconds(5));
        var second = notifier.NotifyCoverageChangedAsync(CancellationToken.None);
        interceptor.ReleaseFirstSave.TrySetResult(true);

        await Task.WhenAll(first, second);

        interceptor.SaveCalls.ShouldBe(2);
        interceptor.MaximumConcurrentSaves.ShouldBe(1);
        var eventTypes = await db.AdminRealtimeOutboxEvents
            .OrderBy(entity => entity.Id)
            .Select(entity => entity.EventType)
            .ToListAsync();
        eventTypes.ShouldBe([
            AdminRealtimeEventTypes.StorageStatsChanged,
            AdminRealtimeEventTypes.CoverageStatsChanged
        ]);
    }

    [Fact]
    public async Task ScopedOutboxNotifiers_ConcurrentNotifications_SerializeContextSaves()
    {
        var interceptor = new DelayingSaveChangesInterceptor();
        var options = new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(_connection.ConnectionString)
            .AddInterceptors(interceptor)
            .Options;
        await using var db = new RomdDbContext(options);
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var commitGate = new AdminRealtimeOutboxNotifierCommitGate();
        var statsNotifier = new OutboxStatsNotifier(
            outbox,
            db,
            commitGate,
            NullLogger<OutboxStatsNotifier>.Instance);
        var jobNotifier = new OutboxJobNotifier(
            outbox,
            db,
            commitGate,
            NullLogger<OutboxJobNotifier>.Instance);

        var statsNotification = statsNotifier.NotifyStorageChangedAsync(CancellationToken.None);
        await interceptor.FirstSaveEntered.Task.WaitAsync(TimeSpan.FromSeconds(5));
        var jobNotification = jobNotifier.NotifyJobUpdatedAsync(
            UploadJob.Create("library.zip", createdAt: _timeProvider.GetUtcNow()),
            CancellationToken.None);
        interceptor.ReleaseFirstSave.TrySetResult(true);

        await Task.WhenAll(statsNotification, jobNotification);

        interceptor.SaveCalls.ShouldBe(2);
        interceptor.MaximumConcurrentSaves.ShouldBe(1);
        var eventTypes = await db.AdminRealtimeOutboxEvents
            .OrderBy(entity => entity.Id)
            .Select(entity => entity.EventType)
            .ToListAsync();
        eventTypes.ShouldBe([
            AdminRealtimeEventTypes.StorageStatsChanged,
            AdminRealtimeEventTypes.JobUpdated
        ]);
    }

    [Fact]
    public async Task ScopedOutboxNotifiers_RepeatedSuccessfulPublications_ReleaseOnlyTheirTrackedRows()
    {
        await using var db = CreateDb();
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var commitGate = new AdminRealtimeOutboxNotifierCommitGate();
        var jobNotifier = new OutboxJobNotifier(outbox, db, commitGate, NullLogger<OutboxJobNotifier>.Instance);
        var statsNotifier = new OutboxStatsNotifier(outbox, db, commitGate, NullLogger<OutboxStatsNotifier>.Instance);
        var existing = CreateTrackedEvent(AdminRealtimeEventTypes.CoverageStatsChanged);
        db.AdminRealtimeOutboxEvents.Add(existing);
        await db.SaveChangesAsync();
        var job = UploadJob.Create("library.zip", createdAt: _timeProvider.GetUtcNow());

        for (int i = 0; i < 20; i++)
        {
            await jobNotifier.NotifyJobUpdatedAsync(job);
            await jobNotifier.NotifyTitleEnrichedAsync(10, 20, 30);
            await statsNotifier.NotifyStorageChangedAsync();
            db.ChangeTracker.Entries<AdminRealtimeOutboxEventEntity>()
                .ShouldHaveSingleItem().Entity.ShouldBeSameAs(existing);
        }

        await using var reader = CreateDb();
        var counts = await reader.AdminRealtimeOutboxEvents.GroupBy(row => row.EventType)
            .ToDictionaryAsync(group => group.Key, group => group.Count());
        counts.Count.ShouldBe(4);
        counts[AdminRealtimeEventTypes.JobUpdated].ShouldBe(20);
        counts[AdminRealtimeEventTypes.TitleEnriched].ShouldBe(20);
        counts[AdminRealtimeEventTypes.StorageStatsChanged].ShouldBe(20);
        counts[AdminRealtimeEventTypes.CoverageStatsChanged].ShouldBe(1);
    }

    [Fact]
    public async Task OutboxStatsNotifier_SaveFails_DetachesOnlyItsUncommittedEvent()
    {
        var interceptor = new FailNextSaveChangesInterceptor();
        var options = new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(_connection.ConnectionString)
            .AddInterceptors(interceptor)
            .Options;
        await using var db = new RomdDbContext(options);
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var notifier = new OutboxStatsNotifier(
            outbox,
            db,
            new AdminRealtimeOutboxNotifierCommitGate(),
            NullLogger<OutboxStatsNotifier>.Instance);
        db.AdminRealtimeOutboxEvents.Add(CreateTrackedEvent(AdminRealtimeEventTypes.CoverageStatsChanged));

        await notifier.NotifyHealthChangedAsync(CancellationToken.None);

        interceptor.FailNextSave = false;
        await db.SaveChangesAsync();
        var persisted = await db.AdminRealtimeOutboxEvents.SingleAsync();
        persisted.EventType.ShouldBe(AdminRealtimeEventTypes.CoverageStatsChanged);
    }

    [Fact]
    public async Task OutboxJobNotifier_SaveFails_DetachesOnlyItsUncommittedEvent()
    {
        var interceptor = new FailNextSaveChangesInterceptor();
        var options = new DbContextOptionsBuilder<RomdDbContext>()
            .UseNpgsql(_connection.ConnectionString)
            .AddInterceptors(interceptor)
            .Options;
        await using var db = new RomdDbContext(options);
        var outbox = new AdminRealtimeOutbox(db, _timeProvider);
        var notifier = new OutboxJobNotifier(
            outbox,
            db,
            new AdminRealtimeOutboxNotifierCommitGate(),
            NullLogger<OutboxJobNotifier>.Instance);
        db.AdminRealtimeOutboxEvents.Add(CreateTrackedEvent(AdminRealtimeEventTypes.StorageStatsChanged));

        await notifier.NotifyJobUpdatedAsync(UploadJob.Create("library.zip", createdAt: _timeProvider.GetUtcNow()), CancellationToken.None);

        interceptor.FailNextSave = false;
        await db.SaveChangesAsync();
        var persisted = await db.AdminRealtimeOutboxEvents.SingleAsync();
        persisted.EventType.ShouldBe(AdminRealtimeEventTypes.StorageStatsChanged);
    }

    [Fact]
    public async Task ScopedOutboxPorts_ResolveSameConcreteInstance()
    {
        await using var provider = await CreateServiceProvider(new RecordingAdminRealtimeSink());
        await using var scope = provider.CreateAsyncScope();

        var enqueuePort = scope.ServiceProvider.GetRequiredService<IAdminEventOutbox>();
        var dispatchPort = scope.ServiceProvider.GetRequiredService<IAdminRealtimeOutbox>();

        ReferenceEquals(enqueuePort, dispatchPort).ShouldBeTrue();
    }

    [Fact]
    public async Task AdminRealtimeOutboxDispatcher_DispatchPendingAsync_ForwardsEventsAndMarksProcessed()
    {
        var sink = new RecordingAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink);
        await EnqueueAllEventTypesAsync(provider);
        var dispatcher = new AdminRealtimeOutboxDispatcher(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<AdminRealtimeOutboxDispatcher>.Instance);

        int dispatched = await dispatcher.DispatchPendingAsync(CancellationToken.None);

        dispatched.ShouldBe(6);
        sink.JobUpdates.Count.ShouldBe(1);
        sink.TitleEnrichedPayloads.ShouldBe([new AdminRealtimeTitleEnrichedOutboxPayload(1, 2, 3)]);
        sink.LibraryUpdatedPayloads.ShouldBe([
            new AdminRealtimeLibraryUpdatedPayload(IdCoder.Encode(4), "Arcade", false, 12, "Valid")
        ]);
        sink.StorageChangedCount.ShouldBe(1);
        sink.CoverageChangedCount.ShouldBe(1);
        sink.HealthChangedCount.ShouldBe(1);
        sink.SchemaVersions.ShouldBe([
            PersistedSchemaVersion,
            PersistedSchemaVersion,
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            PersistedSchemaVersion,
            PersistedSchemaVersion,
            PersistedSchemaVersion
        ]);

        await using var scope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var processed = await db.AdminRealtimeOutboxEvents
            .Where(row => row.ProcessedAtUtc != null)
            .CountAsync();
        processed.ShouldBe(6);
    }

    [Fact]
    public async Task AdminRealtimeOutboxDispatcher_DuplicateStats_CoalescesOnlyWithinClaimedBatch()
    {
        var sink = new RecordingAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink);
        async Task EnqueueBatch()
        {
            await using var scope = provider.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            for (int i = 0; i < 3; i++)
            {
                db.AdminRealtimeOutboxEvents.AddRange(
                    CreatePersistedEvent(AdminRealtimeEventTypes.StorageStatsChanged, "{}"),
                    CreatePersistedEvent(AdminRealtimeEventTypes.CoverageStatsChanged, "{}"),
                    CreatePersistedEvent(AdminRealtimeEventTypes.HealthStatsChanged, "{}"));
            }
            await db.SaveChangesAsync();
        }
        var dispatcher = new AdminRealtimeOutboxDispatcher(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<AdminRealtimeOutboxDispatcher>.Instance);

        await EnqueueBatch();
        (await dispatcher.DispatchPendingAsync()).ShouldBe(9);
        sink.StorageChangedCount.ShouldBe(1);
        sink.CoverageChangedCount.ShouldBe(1);
        sink.HealthChangedCount.ShouldBe(1);
        await EnqueueBatch();
        (await dispatcher.DispatchPendingAsync()).ShouldBe(9);
        sink.StorageChangedCount.ShouldBe(2);
        sink.CoverageChangedCount.ShouldBe(2);
        sink.HealthChangedCount.ShouldBe(2);
        await using var assertScope = provider.CreateAsyncScope();
        var assertDb = assertScope.ServiceProvider.GetRequiredService<RomdDbContext>();
        (await assertDb.AdminRealtimeOutboxEvents.CountAsync(row => row.ProcessedAtUtc != null))
            .ShouldBe(18);
    }

    [Fact]
    public async Task AdminRealtimeOutboxDispatcher_DispatchPendingAsync_WhenSinkFailsSchedulesRetry()
    {
        var sink = new ThrowingAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink);
        await using (var scope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope())
        {
            var outbox = scope.ServiceProvider.GetRequiredService<IAdminEventOutbox>();
            var enqueueDb = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            await EnqueueAndSaveAsync(outbox, enqueueDb, AdminRealtimeEventTypes.HealthStatsChanged);
            await EnqueueAndSaveAsync(outbox, enqueueDb, AdminRealtimeEventTypes.HealthStatsChanged);
        }

        var dispatcher = new AdminRealtimeOutboxDispatcher(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<AdminRealtimeOutboxDispatcher>.Instance);

        int dispatched = await dispatcher.DispatchPendingAsync(CancellationToken.None);

        dispatched.ShouldBe(2);
        await using var assertScope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var db = assertScope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var rows = await db.AdminRealtimeOutboxEvents.ToListAsync();
        rows.Count.ShouldBe(2);
        foreach (var row in rows)
        {
            row.ProcessedAtUtc.ShouldBeNull();
            row.LastError.ShouldNotBeNull();
            row.LastError.ShouldContain("SignalR unavailable");
            row.AvailableAtUtc.ShouldBe(Now.AddSeconds(30));
        }
    }

    [Fact]
    public async Task AdminRealtimeOutboxDispatcher_UnsupportedLibraryUpdatedVersion_RetainsRowForRetry()
    {
        var sink = new RecordingAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink);
        await using (var scope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            db.AdminRealtimeOutboxEvents.Add(CreatePersistedEvent(
                AdminRealtimeEventTypes.LibraryUpdated,
                AdminRealtimePayloadSerializer.Serialize(new AdminRealtimeLibraryUpdatedPayload(
                    IdCoder.Encode(19),
                    "Future",
                    false,
                    1,
                    "Valid")),
                schemaVersion: 3));
            await db.SaveChangesAsync();
        }

        var dispatcher = new AdminRealtimeOutboxDispatcher(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<AdminRealtimeOutboxDispatcher>.Instance);

        (await dispatcher.DispatchPendingAsync(CancellationToken.None)).ShouldBe(1);

        sink.LibraryUpdatedPayloads.ShouldBeEmpty();
        await using var assertScope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var row = await assertScope.ServiceProvider.GetRequiredService<RomdDbContext>()
            .AdminRealtimeOutboxEvents
            .SingleAsync();
        row.ProcessedAtUtc.ShouldBeNull();
        row.LastError.ShouldNotBeNull();
        row.LastError.ShouldContain("Unsupported LibraryUpdated schema version '3'");
        row.AvailableAtUtc.ShouldBe(Now.AddSeconds(30));
    }

    [Fact]
    public async Task AdminRealtimeOutboxDispatcher_MalformedLibraryUpdatedV1_RetainsRowForRetry()
    {
        var sink = new RecordingAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink);
        await using (var scope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            db.AdminRealtimeOutboxEvents.Add(CreatePersistedEvent(
                AdminRealtimeEventTypes.LibraryUpdated,
                "{\"LibraryId\":\"not-an-integer\"}",
                AdminRealtimeSchemaVersions.Initial));
            await db.SaveChangesAsync();
        }

        var dispatcher = new AdminRealtimeOutboxDispatcher(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<AdminRealtimeOutboxDispatcher>.Instance);

        (await dispatcher.DispatchPendingAsync(CancellationToken.None)).ShouldBe(1);

        sink.LibraryUpdatedPayloads.ShouldBeEmpty();
        await using var assertScope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var row = await assertScope.ServiceProvider.GetRequiredService<RomdDbContext>()
            .AdminRealtimeOutboxEvents
            .SingleAsync();
        row.ProcessedAtUtc.ShouldBeNull();
        row.LastError.ShouldNotBeNullOrWhiteSpace();
        row.AvailableAtUtc.ShouldBe(Now.AddSeconds(30));
    }

    [Theory]
    [MemberData(nameof(StructurallyInvalidLibraryUpdatedPayloads))]
    [MemberData(nameof(SemanticallyInvalidLibraryUpdatedPayloads))]
    public async Task AdminRealtimeOutboxDispatcher_InvalidLibraryUpdatedPayload_RetainsRowWithoutSending(
        int schemaVersion,
        string payloadJson)
    {
        var sink = new RecordingAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink);
        await using (var scope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            db.AdminRealtimeOutboxEvents.Add(CreatePersistedEvent(
                AdminRealtimeEventTypes.LibraryUpdated,
                payloadJson,
                schemaVersion));
            await db.SaveChangesAsync();
        }

        var dispatcher = new AdminRealtimeOutboxDispatcher(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<AdminRealtimeOutboxDispatcher>.Instance);

        (await dispatcher.DispatchPendingAsync(CancellationToken.None)).ShouldBe(1);

        sink.LibraryUpdatedPayloads.ShouldBeEmpty();
        await using var assertScope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var row = await assertScope.ServiceProvider.GetRequiredService<RomdDbContext>()
            .AdminRealtimeOutboxEvents
            .SingleAsync();
        row.ProcessedAtUtc.ShouldBeNull();
        row.LastError.ShouldNotBeNullOrWhiteSpace();
        row.AvailableAtUtc.ShouldBe(Now.AddSeconds(30));
    }

    [Theory]
    [InlineData(AdminRealtimeSchemaVersions.Initial, "Invalid")]
    [InlineData(AdminRealtimeSchemaVersions.Initial, "RequiresMigration")]
    [InlineData(AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity, "Invalid")]
    [InlineData(AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity, "RequiresMigration")]
    public async Task AdminRealtimeOutboxDispatcher_KnownLibraryConfigurationState_Delivers(
        int schemaVersion,
        string configurationState)
    {
        string libraryId = schemaVersion == AdminRealtimeSchemaVersions.Initial
            ? "23"
            : $"\"{IdCoder.Encode(23)}\"";
        string payloadJson =
            $"{{\"LibraryId\":{libraryId},\"Name\":\"Library\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"{configurationState}\"}}";
        var sink = new RecordingAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink);
        await using (var scope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            db.AdminRealtimeOutboxEvents.Add(CreatePersistedEvent(
                AdminRealtimeEventTypes.LibraryUpdated,
                payloadJson,
                schemaVersion));
            await db.SaveChangesAsync();
        }

        var dispatcher = new AdminRealtimeOutboxDispatcher(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<AdminRealtimeOutboxDispatcher>.Instance);

        (await dispatcher.DispatchPendingAsync(CancellationToken.None)).ShouldBe(1);

        sink.LibraryUpdatedPayloads.ShouldHaveSingleItem().ConfigurationState.ShouldBe(configurationState);
        await using var assertScope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var row = await assertScope.ServiceProvider.GetRequiredService<RomdDbContext>()
            .AdminRealtimeOutboxEvents
            .SingleAsync();
        row.ProcessedAtUtc.ShouldBe(Now);
        row.LastError.ShouldBeNull();
    }

    [Fact]
    public async Task AdminRealtimeOutboxDispatcher_SinkFailsOnce_RetriesThroughSuccessAndMarksProcessed()
    {
        var sink = new FailOnceAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink);
        await using (var scope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope())
        {
            var outbox = scope.ServiceProvider.GetRequiredService<IAdminEventOutbox>();
            var enqueueDb = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            await EnqueueAndSaveAsync(outbox, enqueueDb, AdminRealtimeEventTypes.HealthStatsChanged);
        }

        var dispatcher = new AdminRealtimeOutboxDispatcher(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<AdminRealtimeOutboxDispatcher>.Instance);

        (await dispatcher.DispatchPendingAsync(CancellationToken.None)).ShouldBe(1);
        _timeProvider.Advance(TimeSpan.FromSeconds(31));
        (await dispatcher.DispatchPendingAsync(CancellationToken.None)).ShouldBe(1);

        sink.HealthChangedCount.ShouldBe(1);
        await using var assertScope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var db = assertScope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var rows = await db.AdminRealtimeOutboxEvents.ToListAsync();
        rows.Count.ShouldBe(1);
        rows.Single().Attempts.ShouldBe(2);
        rows.Single().ProcessedAtUtc.ShouldBe(Now.AddSeconds(31));
        rows.Single().LastError.ShouldBeNull();
    }

    [Fact]
    public async Task AdminRealtimeOutboxDispatcher_ProcessedAcknowledgementFails_RedeliversAtLeastOnceAfterLeaseExpiry()
    {
        var sink = new RecordingAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink, failFirstProcessedAcknowledgement: true);
        await using (var scope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope())
        {
            var outbox = scope.ServiceProvider.GetRequiredService<IAdminEventOutbox>();
            var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            await EnqueueAndSaveAsync(outbox, db, AdminRealtimeEventTypes.HealthStatsChanged);
        }

        var dispatcher = new AdminRealtimeOutboxDispatcher(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<AdminRealtimeOutboxDispatcher>.Instance);

        await dispatcher.DispatchPendingAsync(CancellationToken.None);
        sink.HealthChangedCount.ShouldBe(1);

        // The sink succeeded, but durable acknowledgement failed. At-least-once
        // delivery intentionally allows this event to be observed again.
        _timeProvider.Advance(TimeSpan.FromSeconds(31));
        await dispatcher.DispatchPendingAsync(CancellationToken.None);

        sink.HealthChangedCount.ShouldBe(2);
        await using var assertScope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var row = await assertScope.ServiceProvider.GetRequiredService<RomdDbContext>()
            .AdminRealtimeOutboxEvents
            .SingleAsync();
        row.Attempts.ShouldBe(2);
        row.ProcessedAtUtc.ShouldBe(Now.AddSeconds(31));
    }

    [Fact]
    public async Task AdminRealtimeOutboxDispatcher_LegacyTranslationAcknowledgementFails_RedeliversSameOpaquePayload()
    {
        var sink = new RecordingAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink, failFirstProcessedAcknowledgement: true);
        await using (var scope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            db.AdminRealtimeOutboxEvents.Add(CreatePersistedEvent(
                AdminRealtimeEventTypes.LibraryUpdated,
                "{\"LibraryId\":23,\"Name\":\"Legacy\",\"NeedsMaterialization\":false,\"ItemCount\":4,\"ConfigurationState\":\"Valid\"}",
                AdminRealtimeSchemaVersions.Initial));
            await db.SaveChangesAsync();
        }

        var dispatcher = new AdminRealtimeOutboxDispatcher(
            provider.GetRequiredService<IServiceScopeFactory>(),
            NullLogger<AdminRealtimeOutboxDispatcher>.Instance);

        await dispatcher.DispatchPendingAsync(CancellationToken.None);
        _timeProvider.Advance(TimeSpan.FromSeconds(31));
        await dispatcher.DispatchPendingAsync(CancellationToken.None);

        sink.LibraryUpdatedPayloads.ShouldBe([
            new AdminRealtimeLibraryUpdatedPayload(IdCoder.Encode(23), "Legacy", false, 4, "Valid"),
            new AdminRealtimeLibraryUpdatedPayload(IdCoder.Encode(23), "Legacy", false, 4, "Valid")
        ]);
        sink.SchemaVersions.ShouldBe([
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity,
            AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity
        ]);
        await using var assertScope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var row = await assertScope.ServiceProvider.GetRequiredService<RomdDbContext>()
            .AdminRealtimeOutboxEvents
            .SingleAsync();
        row.Attempts.ShouldBe(2);
        row.ProcessedAtUtc.ShouldBe(Now.AddSeconds(31));
    }

    [Fact]
    public async Task Dispatcher_V1ArtworkPayloadWithoutMode_PreservesVersionAndOmissionRatherThanInventingArtwork()
    {
        var sink = new RecordingAdminRealtimeSink();
        await using var provider = await CreateServiceProvider(sink);
        ContractJob dto = new ArtworkCompletionOperation
        {
            Id = Guid.NewGuid(),
            CorrelationId = Guid.NewGuid(),
            SourceFilename = "Fill missing artwork",
            Phase = "Enriching",
            ProgressPercent = 0,
            Errors = []
        };
        string oldPayload = AdminRealtimePayloadSerializer.Serialize(dto);
        oldPayload.ShouldNotContain("mode");
        await using (var db = CreateDb())
        {
            db.AdminRealtimeOutboxEvents.Add(CreatePersistedEvent(AdminRealtimeEventTypes.JobUpdated, oldPayload, 1));
            await db.SaveChangesAsync();
        }
        await new AdminRealtimeOutboxDispatcher(provider.GetRequiredService<IServiceScopeFactory>(), NullLogger<AdminRealtimeOutboxDispatcher>.Instance)
            .DispatchPendingAsync();
        sink.SchemaVersions.ShouldBe([1]);
        sink.JobUpdates.Single().ShouldBeOfType<ArtworkCompletionOperation>().Mode.ShouldBeNull();
        AdminRealtimePayloadSerializer.Serialize(sink.JobUpdates.Single()).ShouldNotContain("mode");
        await using var assert = CreateDb();
        var row = await assert.AdminRealtimeOutboxEvents.SingleAsync();
        row.SchemaVersion.ShouldBe(1);
        row.PayloadJson.ShouldBe(oldPayload);
        row.ProcessedAtUtc.ShouldNotBeNull();
    }

    public void Dispose() => _connection.Dispose();

    private RomdDbContext CreateDb() => new(_contextOptions);

    private async Task<ServiceProvider> CreateServiceProvider(
        IAdminRealtimeEventSink sink,
        bool failFirstProcessedAcknowledgement = false)
    {
        var services = new ServiceCollection();
        services.AddSingleton<TimeProvider>(_timeProvider);
        services.AddDbContext<RomdDbContext>(options => options.UseNpgsql(_connection.ConnectionString));
        services.AddScoped<AdminRealtimeOutbox>();
        services.AddScoped<IAdminEventOutbox>(provider => provider.GetRequiredService<AdminRealtimeOutbox>());
        if (failFirstProcessedAcknowledgement)
        {
            services.AddSingleton<FailedProcessedAcknowledgement>();
            services.AddScoped<IAdminRealtimeOutbox>(provider => new FailFirstProcessedAcknowledgementOutbox(
                provider.GetRequiredService<AdminRealtimeOutbox>(),
                provider.GetRequiredService<FailedProcessedAcknowledgement>()));
        }
        else
        {
            services.AddScoped<IAdminRealtimeOutbox>(provider => provider.GetRequiredService<AdminRealtimeOutbox>());
        }

        services.AddScoped(_ => sink);

        var provider = services.BuildServiceProvider();
        await using var scope = provider.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<RomdDbContext>().Database.EnsureCreatedAsync();
        return provider;
    }

    private static async Task EnqueueAllEventTypesAsync(ServiceProvider provider)
    {
        await using var scope = provider.GetRequiredService<IServiceScopeFactory>().CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var job = UploadJob.Create("library.zip", createdAt: scope.ServiceProvider.GetRequiredService<TimeProvider>().GetUtcNow());
        ContractJob jobDto = Romd.Admin.Application.Ingestion.Jobs.JobMapping.ToContract((Job)job, new Romd.Application.Common.Systems.SystemKeys(new Dictionary<int, string>()));

        db.AdminRealtimeOutboxEvents.AddRange(
            CreatePersistedEvent(AdminRealtimeEventTypes.JobUpdated, AdminRealtimePayloadSerializer.Serialize(jobDto)),
            CreatePersistedEvent(
                AdminRealtimeEventTypes.TitleEnriched,
                AdminRealtimePayloadSerializer.Serialize(new AdminRealtimeTitleEnrichedOutboxPayload(1, 2, 3))),
            CreatePersistedEvent(
                AdminRealtimeEventTypes.LibraryUpdated,
                AdminRealtimePayloadSerializer.Serialize(
                    new AdminRealtimeLibraryUpdatedPayload(IdCoder.Encode(4), "Arcade", false, 12, "Valid")),
                AdminRealtimeSchemaVersions.LibraryUpdatedOpaqueIdentity),
            CreatePersistedEvent(AdminRealtimeEventTypes.StorageStatsChanged, "{}"),
            CreatePersistedEvent(AdminRealtimeEventTypes.CoverageStatsChanged, "{}"),
            CreatePersistedEvent(AdminRealtimeEventTypes.HealthStatsChanged, "{}"));
        await db.SaveChangesAsync();
    }

    private static AdminRealtimeOutboxEventEntity CreatePersistedEvent(
        string eventType,
        string payloadJson,
        int schemaVersion = PersistedSchemaVersion) =>
        new()
        {
            EventType = eventType,
            PayloadJson = payloadJson,
            SchemaVersion = schemaVersion,
            CreatedAtUtc = Now,
            AvailableAtUtc = Now
        };

    private static AdminRealtimeOutboxEventEntity CreateTrackedEvent(string eventType) =>
        new()
        {
            EventType = eventType,
            PayloadJson = "{}",
            SchemaVersion = AdminRealtimeSchemaVersions.Initial,
            CreatedAtUtc = Now,
            AvailableAtUtc = Now
        };

    private static async Task EnqueueAndSaveAsync(
        IAdminEventOutbox outbox,
        RomdDbContext db,
        string eventType)
    {
        await outbox.EnqueueAsync(eventType, CancellationToken.None);
        await db.SaveChangesAsync();
    }

    private class RecordingAdminRealtimeSink : IAdminRealtimeEventSink
    {
        public List<ContractJob> JobUpdates { get; } = [];
        public List<AdminRealtimeTitleEnrichedOutboxPayload> TitleEnrichedPayloads { get; } = [];
        public List<AdminRealtimeLibraryUpdatedPayload> LibraryUpdatedPayloads { get; } = [];
        public List<int> SchemaVersions { get; } = [];
        public int StorageChangedCount { get; private set; }
        public int CoverageChangedCount { get; private set; }
        public int HealthChangedCount { get; private set; }

        public virtual Task SendJobUpdatedAsync(ContractJob job, int schemaVersion, CancellationToken ct = default)
        {
            JobUpdates.Add(job);
            SchemaVersions.Add(schemaVersion);
            return Task.CompletedTask;
        }

        public virtual Task SendTitleEnrichedAsync(
            AdminRealtimeTitleEnrichedOutboxPayload payload,
            int schemaVersion,
            CancellationToken ct = default)
        {
            TitleEnrichedPayloads.Add(payload);
            SchemaVersions.Add(schemaVersion);
            return Task.CompletedTask;
        }

        public virtual Task SendLibraryUpdatedAsync(
            AdminRealtimeLibraryUpdatedPayload payload,
            int schemaVersion,
            CancellationToken ct = default)
        {
            LibraryUpdatedPayloads.Add(payload);
            SchemaVersions.Add(schemaVersion);
            return Task.CompletedTask;
        }

        public virtual Task SendStorageChangedAsync(int schemaVersion, CancellationToken ct = default)
        {
            StorageChangedCount++;
            SchemaVersions.Add(schemaVersion);
            return Task.CompletedTask;
        }

        public virtual Task SendCoverageChangedAsync(int schemaVersion, CancellationToken ct = default)
        {
            CoverageChangedCount++;
            SchemaVersions.Add(schemaVersion);
            return Task.CompletedTask;
        }

        public virtual Task SendHealthChangedAsync(int schemaVersion, CancellationToken ct = default)
        {
            HealthChangedCount++;
            SchemaVersions.Add(schemaVersion);
            return Task.CompletedTask;
        }
    }

    private sealed class ThrowingAdminRealtimeSink : RecordingAdminRealtimeSink
    {
        public override Task SendHealthChangedAsync(int schemaVersion, CancellationToken ct = default)
            => throw new InvalidOperationException("SignalR unavailable");
    }

    private sealed class FailOnceAdminRealtimeSink : RecordingAdminRealtimeSink
    {
        private bool _shouldFail = true;

        public override Task SendHealthChangedAsync(int schemaVersion, CancellationToken ct = default)
        {
            if (_shouldFail)
            {
                _shouldFail = false;
                throw new InvalidOperationException("SignalR temporarily unavailable");
            }

            return base.SendHealthChangedAsync(schemaVersion, ct);
        }
    }

    private sealed class FailedProcessedAcknowledgement
    {
        public bool ShouldFail { get; set; } = true;
    }

    private sealed class FailFirstProcessedAcknowledgementOutbox(
        IAdminRealtimeOutbox inner,
        FailedProcessedAcknowledgement failure) : IAdminRealtimeOutbox
    {
        public Task<IReadOnlyList<AdminRealtimeOutboxMessage>> ClaimPendingAsync(
            int batchSize,
            TimeSpan leaseDuration,
            CancellationToken ct = default) =>
            inner.ClaimPendingAsync(batchSize, leaseDuration, ct);

        public Task MarkProcessedAsync(int id, CancellationToken ct = default)
        {
            if (failure.ShouldFail)
            {
                failure.ShouldFail = false;
                throw new InvalidOperationException("processed acknowledgement unavailable");
            }

            return inner.MarkProcessedAsync(id, ct);
        }

        public Task MarkFailedAsync(
            int id,
            string error,
            TimeSpan retryDelay,
            CancellationToken ct = default) =>
            inner.MarkFailedAsync(id, error, retryDelay, ct);

        public Task<int> DeleteProcessedOlderThanAsync(TimeSpan olderThan, CancellationToken ct = default) =>
            inner.DeleteProcessedOlderThanAsync(olderThan, ct);
    }

    private sealed class FailNextSaveChangesInterceptor : SaveChangesInterceptor
    {
        public bool FailNextSave { get; set; } = true;

        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData,
            InterceptionResult<int> result,
            CancellationToken cancellationToken = default)
        {
            if (FailNextSave)
            {
                throw new DbUpdateException("Injected outbox save failure.");
            }

            return base.SavingChangesAsync(eventData, result, cancellationToken);
        }
    }

    private sealed class NonQueryCounterInterceptor : DbCommandInterceptor
    {
        public int Count { get; private set; }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command,
            CommandEventData eventData,
            InterceptionResult<int> result,
            CancellationToken cancellationToken = default)
        {
            Count++;
            return ValueTask.FromResult(result);
        }
    }

    private sealed class DelayingSaveChangesInterceptor : SaveChangesInterceptor
    {
        private int _activeSaves;

        public TaskCompletionSource<bool> FirstSaveEntered { get; } =
            new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource<bool> ReleaseFirstSave { get; } =
            new(TaskCreationOptions.RunContinuationsAsynchronously);

        public int SaveCalls { get; private set; }
        public int MaximumConcurrentSaves { get; private set; }

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData,
            InterceptionResult<int> result,
            CancellationToken cancellationToken = default)
        {
            int activeSaves = Interlocked.Increment(ref _activeSaves);
            MaximumConcurrentSaves = Math.Max(MaximumConcurrentSaves, activeSaves);
            int saveCall = ++SaveCalls;

            try
            {
                if (saveCall == 1)
                {
                    FirstSaveEntered.TrySetResult(true);
                    await ReleaseFirstSave.Task.WaitAsync(cancellationToken);
                }

                return result;
            }
            finally
            {
                Interlocked.Decrement(ref _activeSaves);
            }
        }
    }
}
