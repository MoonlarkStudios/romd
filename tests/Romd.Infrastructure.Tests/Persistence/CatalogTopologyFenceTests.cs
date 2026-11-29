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

    [Fact]
    public async Task BoundedAcquireShared_NoExclusiveHolder_SharesTheFenceAndBoundsTheTransactionsLaterWaits()
    {
        await using var first = _database.CreateContext();
        await using var firstTransaction = await first.Database.BeginTransactionAsync();
        await CatalogTopologyFence.AcquireSharedAsync(first, WaitLimit, CancellationToken.None);

        await using var second = _database.CreateContext();
        await using var secondTransaction = await second.Database.BeginTransactionAsync();
        await CatalogTopologyFence.AcquireSharedAsync(second, WaitLimit, CancellationToken.None);

        (await second.Database.SqlQueryRaw<string>("SELECT current_setting('lock_timeout') AS \"Value\"").SingleAsync())
            .ShouldBe("250ms");
        await secondTransaction.CommitAsync();
        (await second.Database.SqlQueryRaw<string>("SELECT current_setting('lock_timeout') AS \"Value\"").SingleAsync())
            .ShouldBe("0");
    }

    [Fact]
    public async Task BoundedAcquireShared_WithoutTransaction_IsAProgrammingError()
    {
        await using var context = _database.CreateContext();

        await Should.ThrowAsync<InvalidOperationException>(() =>
            CatalogTopologyFence.AcquireSharedAsync(context, WaitLimit, CancellationToken.None));
    }

    public Task InitializeAsync() => Task.CompletedTask;

    public Task DisposeAsync() => _database.DisposeAsync().AsTask();
}
