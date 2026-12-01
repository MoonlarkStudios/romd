using Romd.Persistence;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed class DatSourceLockTests : IAsyncLifetime
{
    private readonly PostgreSqlTestDatabase _database = PostgreSqlTestDatabase.Create();

    [Fact]
    public async Task TryAcquire_SourceHeldByAnotherTransaction_RefusesThatSourceUntilTheHolderEnds()
    {
        await using var holder = _database.CreateContext();
        await using var held = await holder.Database.BeginTransactionAsync();
        (await DatSourceLock.TryAcquireAsync(holder, 21, CancellationToken.None)).ShouldBeTrue();

        await using var contender = _database.CreateContext();
        await using var contending = await contender.Database.BeginTransactionAsync();
        (await DatSourceLock.TryAcquireAsync(contender, 21, CancellationToken.None)).ShouldBeFalse();
        (await DatSourceLock.TryAcquireAsync(contender, 22, CancellationToken.None)).ShouldBeTrue();

        await held.RollbackAsync();
        (await DatSourceLock.TryAcquireAsync(contender, 21, CancellationToken.None)).ShouldBeTrue();
    }

    [Fact]
    public async Task TryAcquire_WithoutCallerTransaction_Throws()
    {
        await using var context = _database.CreateContext();

        await Should.ThrowAsync<InvalidOperationException>(
            () => DatSourceLock.TryAcquireAsync(context, 21, CancellationToken.None));
    }

    public Task InitializeAsync() => Task.CompletedTask;

    public Task DisposeAsync() => _database.DisposeAsync().AsTask();
}
