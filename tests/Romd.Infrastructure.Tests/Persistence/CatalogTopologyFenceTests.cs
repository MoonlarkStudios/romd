using Microsoft.EntityFrameworkCore;
using Npgsql;
using Romd.Application.Common.Concurrency;
using Romd.Persistence;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed class CatalogTopologyFenceTests : IAsyncLifetime
{
    private static readonly TimeSpan WaitLimit = TimeSpan.FromMilliseconds(250);
    private readonly PostgreSqlTestDatabase _database = PostgreSqlTestDatabase.Create();

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BoundedAcquire_HolderOutlastsTheWaitLimit_ThrowsBusyAndAbortsTheWaiter(bool shared)
    {
        await using var holder = _database.CreateContext();
        await using var held = await holder.Database.BeginTransactionAsync();
        // An exclusive holder blocks a shared waiter; a shared holder, such as a play write, blocks an exclusive one.
        if (shared)
            await CatalogTopologyFence.AcquireAsync(holder, CancellationToken.None);
        else
            await CatalogTopologyFence.AcquireSharedAsync(holder, CatalogTopologyFence.RequestWaitLimit, CancellationToken.None);

        await using var waiter = _database.CreateContext();
        await using var waiting = await waiter.Database.BeginTransactionAsync();
        var busy = await Should.ThrowAsync<CatalogTopologyBusyException>(() => shared
            ? CatalogTopologyFence.AcquireSharedAsync(waiter, WaitLimit, CancellationToken.None)
            : CatalogTopologyFence.AcquireAsync(waiter, WaitLimit, CancellationToken.None));

        busy.InnerException.ShouldBeOfType<PostgresException>().SqlState.ShouldBe(PostgresErrorCodes.LockNotAvailable);
        await Should.ThrowAsync<PostgresException>(() => waiter.Database.ExecuteSqlRawAsync("SELECT 1"));
    }

    [Theory]
    [InlineData(null, "0")]
    [InlineData("5s", "5s")]
    public async Task BoundedAcquireShared_NoExclusiveHolder_SharesTheFenceAndRestoresThePriorLockTimeout(
        string? transactionLockTimeout, string expected)
    {
        await using var first = _database.CreateContext();
        await using var firstTransaction = await first.Database.BeginTransactionAsync();
        await CatalogTopologyFence.AcquireSharedAsync(first, WaitLimit, CancellationToken.None);

        await using var second = _database.CreateContext();
        await using var secondTransaction = await second.Database.BeginTransactionAsync();
        if (transactionLockTimeout is not null)
            await second.Database.ExecuteSqlAsync($"SELECT set_config('lock_timeout', {transactionLockTimeout}, true)");
        await CatalogTopologyFence.AcquireSharedAsync(second, WaitLimit, CancellationToken.None);

        (await LockTimeoutAsync(second)).ShouldBe(expected);
        await secondTransaction.CommitAsync();
        (await LockTimeoutAsync(second)).ShouldBe("0");
    }

    [Fact]
    public async Task BoundedAcquireShared_LaterRowLockWaitOutlastsTheWaitLimit_WaitsForTheHolderAndWrites()
    {
        await using (var setup = _database.CreateContext())
            await setup.Database.ExecuteSqlRawAsync(
                """CREATE TABLE romd.fence_probe ("Id" integer PRIMARY KEY, "Value" integer NOT NULL); INSERT INTO romd.fence_probe VALUES (1, 0)""");
        await using var holder = new NpgsqlConnection(_database.ConnectionString);
        await holder.OpenAsync();
        await using var held = await holder.BeginTransactionAsync();
        await using (var hold = new NpgsqlCommand("""SELECT 1 FROM romd.fence_probe WHERE "Id" = 1 FOR UPDATE""", holder, held))
            await hold.ExecuteNonQueryAsync();

        await using var writer = _database.CreateContext();
        await using var writing = await writer.Database.BeginTransactionAsync();
        await CatalogTopologyFence.AcquireSharedAsync(writer, WaitLimit, CancellationToken.None);
        var (pending, waited) = await _database.StartWaitingForALockAsync(writer, ct => writer.Database.ExecuteSqlRawAsync(
            """UPDATE romd.fence_probe SET "Value" = 1 WHERE "Id" = 1""", ct), CancellationToken.None);

        waited.ShouldBeTrue();
        await Task.Delay(WaitLimit * 4);
        pending.IsCompleted.ShouldBeFalse();
        await held.CommitAsync();
        (await pending).ShouldBe(1);
        await writing.CommitAsync();
    }

    [Fact]
    public async Task BoundedAcquireShared_WithoutTransaction_IsAProgrammingError()
    {
        await using var context = _database.CreateContext();

        await Should.ThrowAsync<InvalidOperationException>(() =>
            CatalogTopologyFence.AcquireSharedAsync(context, WaitLimit, CancellationToken.None));
    }

    private static Task<string> LockTimeoutAsync(RomdDbContext context) =>
        context.Database.SqlQueryRaw<string>("SELECT current_setting('lock_timeout') AS \"Value\"").SingleAsync();

    public Task InitializeAsync() => Task.CompletedTask;

    public Task DisposeAsync() => _database.DisposeAsync().AsTask();
}
