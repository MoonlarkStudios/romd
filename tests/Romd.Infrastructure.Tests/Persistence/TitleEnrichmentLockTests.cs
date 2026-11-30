using Microsoft.EntityFrameworkCore;
using Npgsql;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed class TitleEnrichmentLockTests : IAsyncLifetime
{
    private static readonly TimeSpan ShortWait = TimeSpan.FromMilliseconds(300);
    private readonly PostgreSqlTestDatabase _database = PostgreSqlTestDatabase.Create();

    [Fact]
    public async Task TryAcquireSession_TitleHeldBySession_TimesOutAndRefusesTransactionWritersUntilReleased()
    {
        await using var holderContext = _database.CreateContext();
        var lease = (await new TitleEnrichmentLock(holderContext, TimeProvider.System)
            .TryAcquireSessionAsync(7, ShortWait)).ShouldNotBeNull();

        await using var waiter = _database.CreateContext();
        (await new TitleEnrichmentLock(waiter, TimeProvider.System).TryAcquireSessionAsync(7, ShortWait)).ShouldBeNull();
        (await TryLockInTransactionAsync(7)).ShouldBeFalse();
        (await TryLockInTransactionAsync(8)).ShouldBeTrue();
        (await HeldTitlesAsync()).ShouldBe([7]);

        await lease.DisposeAsync();

        (await HeldTitlesAsync()).ShouldBeEmpty();
        (await TryLockInTransactionAsync(7)).ShouldBeTrue();
    }

    [Fact]
    public async Task TryAcquireSession_TransactionHolderCommitsWithinTheWait_AcquiresTheTitle()
    {
        await using var holder = _database.CreateContext();
        await using var held = await holder.Database.BeginTransactionAsync();
        (await new TitleEnrichmentLock(holder, TimeProvider.System).TryLockInTransactionAsync(7)).ShouldBeTrue();

        await using var waiter = _database.CreateContext();
        var acquiring = new TitleEnrichmentLock(waiter, TimeProvider.System)
            .TryAcquireSessionAsync(7, TimeSpan.FromSeconds(20));
        await Task.Delay(ShortWait);
        acquiring.IsCompleted.ShouldBeFalse();
        await held.CommitAsync();

        await using var lease = (await acquiring).ShouldNotBeNull();
        (await HeldTitlesAsync()).ShouldBe([7]);
    }

    [Fact]
    public async Task TryAcquireSession_HolderConnectionDropped_ReleasesTheTitle()
    {
        await using var holderContext = _database.CreateContext();
        var lease = (await new TitleEnrichmentLock(holderContext, TimeProvider.System)
            .TryAcquireSessionAsync(7, ShortWait)).ShouldNotBeNull();

        await TerminateHolderAsync(_database.ConnectionString, 7);

        (await TryLockInTransactionAsync(7)).ShouldBeTrue();
        await lease.DisposeAsync();
        (await HeldTitlesAsync()).ShouldBeEmpty();
    }

    [Fact]
    public async Task TryAcquireSession_UnlockFailsAfterDroppedConnection_KeepsTheContextPool()
    {
        await using var holderContext = _database.CreateContext();
        await using var pooled = new NpgsqlConnection(holderContext.Database.GetConnectionString());
        await pooled.OpenAsync();
        int pooledBackend = await BackendIdAsync(pooled);
        var lease = (await new TitleEnrichmentLock(holderContext, TimeProvider.System)
            .TryAcquireSessionAsync(7, ShortWait)).ShouldNotBeNull();
        await using (var terminate = new NpgsqlCommand(
                         "SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' " +
                         "AND database = (SELECT oid FROM pg_database WHERE datname = current_database()) " +
                         "AND classid = 12904 AND objid = 7 AND objsubid = 2 AND granted", pooled))
            (await terminate.ExecuteScalarAsync()).ShouldBe(true);
        await pooled.CloseAsync();

        await lease.DisposeAsync();

        // The idle connection the scoped context shares survives the lock connection's failed unlock.
        await pooled.OpenAsync();
        (await BackendIdAsync(pooled)).ShouldBe(pooledBackend);
    }

    [Fact]
    public async Task TryLockInTransaction_WithoutTransaction_IsAProgrammingError()
    {
        await using var context = _database.CreateContext();

        await Should.ThrowAsync<InvalidOperationException>(() =>
            new TitleEnrichmentLock(context, TimeProvider.System).TryLockInTransactionAsync(7));
    }

    /// <summary>
    /// Ends the session holding a title's enrichment lock, as a dropped worker connection would, and waits for its
    /// backend to exit so the lock is already released on return.
    /// </summary>
    internal static async Task TerminateHolderAsync(string connectionString, int titleId)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(
            """
            SELECT pg_terminate_backend(pid, 20000) FROM pg_locks
            WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND classid = 12904 AND objid = @title::oid AND objsubid = 2 AND granted
            """, connection);
        command.Parameters.AddWithValue("title", titleId);
        (await command.ExecuteScalarAsync()).ShouldBe(true);
    }

    private static async Task<int> BackendIdAsync(NpgsqlConnection connection)
    {
        await using var command = new NpgsqlCommand("SELECT pg_backend_pid()", connection);
        return (int)(await command.ExecuteScalarAsync())!;
    }

    private async Task<bool> TryLockInTransactionAsync(int titleId)
    {
        await using var context = _database.CreateContext();
        await using var transaction = await context.Database.BeginTransactionAsync();
        return await new TitleEnrichmentLock(context, TimeProvider.System).TryLockInTransactionAsync(titleId);
    }

    private async Task<int[]> HeldTitlesAsync()
    {
        await using var context = _database.CreateContext();
        return await context.Database.SqlQueryRaw<int>(
            """
            SELECT objid::int AS "Value" FROM pg_locks
            WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND classid = 12904 AND objsubid = 2 AND granted
            ORDER BY 1
            """).ToArrayAsync();
    }

    public Task InitializeAsync() => Task.CompletedTask;

    public Task DisposeAsync() => _database.DisposeAsync().AsTask();
}
