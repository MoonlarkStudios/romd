using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Concurrency;

namespace Romd.Persistence;

/// <summary>
///     Transaction-scoped PostgreSQL advisory lock shared by the catalog-topology writers that delete or
///     regroup (DAT delete/activation, source status, lifecycle and subscription changes, title merges,
///     catalog rebuilds, and disc-set and layout decisions). Row locks cannot serialize writers that touch
///     different tables; one advisory key can. Consumers that write against the current topology and workers
///     publishing a library take it in shared mode. Ingest derivation and game moves do not take it, and a
///     pending replacement ingest holds the <see cref="DatSourceLock" /> instead. The caller-owned transaction releases it.
/// </summary>
public static class CatalogTopologyFence
{
    private const string LockName = "romd.catalog-topology";

    /// <summary>
    ///     How long a request waits for the fence. A catalog rebuild can hold it for minutes; this is well under the
    ///     30-second command timeout, so a request queued behind one answers a retryable refusal instead.
    /// </summary>
    public static readonly TimeSpan RequestWaitLimit = TimeSpan.FromSeconds(10);

    public static Task AcquireAsync(DbContext context, CancellationToken cancellationToken)
    {
        RequireTransaction(context);
        return context.Database.ExecuteSqlAsync(
            $"SELECT pg_advisory_xact_lock(hashtext({LockName}))",
            cancellationToken);
    }

    /// <summary>
    ///     Takes the fence exclusively, waiting at most <paramref name="waitLimit" />; see
    ///     <see cref="AcquireSharedAsync" /> for the bound and its failure.
    /// </summary>
    public static Task AcquireAsync(DbContext context, TimeSpan waitLimit, CancellationToken cancellationToken) =>
        AcquireWithinAsync(context, waitLimit, () => AcquireAsync(context, cancellationToken), cancellationToken);

    /// <summary>
    ///     Takes the fence in shared mode, waiting at most <paramref name="waitLimit" />. The limit is a transaction-local
    ///     <c>lock_timeout</c> that applies only to the fence wait: once the fence is held, the transaction's prior
    ///     <c>lock_timeout</c> is restored for its later lock waits. A wait for the fence that outlasts the limit throws
    ///     <see cref="CatalogTopologyBusyException" /> and leaves the transaction aborted.
    /// </summary>
    public static Task AcquireSharedAsync(DbContext context, TimeSpan waitLimit, CancellationToken cancellationToken) =>
        AcquireWithinAsync(context, waitLimit, () => AcquireSharedCoreAsync(context, cancellationToken), cancellationToken);

    /// <summary>Worker publication queues for the shared fence without a client command deadline.</summary>
    internal static async Task AcquireSharedForPublicationAsync(DbContext context, CancellationToken cancellationToken)
    {
        RequireTransaction(context);
        int? originalTimeout = context.Database.GetCommandTimeout();
        context.Database.SetCommandTimeout(0);
        try
        {
            await AcquireSharedCoreAsync(context, cancellationToken);
        }
        finally
        {
            context.Database.SetCommandTimeout(originalTimeout);
        }
    }

    private static Task AcquireSharedCoreAsync(DbContext context, CancellationToken cancellationToken) =>
        context.Database.ExecuteSqlAsync(
            $"SELECT pg_advisory_xact_lock_shared(hashtext({LockName}))",
            cancellationToken);

    /// <summary>Cache probes may use the topology only when its fence is immediately available.</summary>
    internal static async Task<bool> TryAcquireSharedAsync(DbContext context, CancellationToken ct)
    {
        RequireTransaction(context);
        return await context.Database.SqlQuery<bool>(
            $"SELECT pg_try_advisory_xact_lock_shared(hashtext({LockName})) AS \"Value\"").SingleAsync(ct);
    }

    private static async Task AcquireWithinAsync(DbContext context, TimeSpan waitLimit, Func<Task> acquire,
        CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(waitLimit, TimeSpan.FromMilliseconds(1));
        RequireTransaction(context);
        var priorLockTimeout = await context.Database
            .SqlQuery<string>($"SELECT current_setting('lock_timeout') AS \"Value\"")
            .SingleAsync(cancellationToken);
        await context.Database.ExecuteSqlAsync(
            $"SELECT set_config('lock_timeout', {$"{(long)waitLimit.TotalMilliseconds}ms"}, true)",
            cancellationToken);
        try
        {
            await acquire();
        }
        catch (Exception error) when (PostgreSqlTransactionConflicts.Classify(error) is TransactionConflict.LockTimeout)
        {
            throw new CatalogTopologyBusyException(error);
        }

        await context.Database.ExecuteSqlAsync(
            $"SELECT set_config('lock_timeout', {priorLockTimeout}, true)",
            cancellationToken);
    }

    private static void RequireTransaction(DbContext context)
    {
        if (context.Database.CurrentTransaction is null)
        {
            throw new InvalidOperationException("The catalog topology fence requires a caller-owned transaction.");
        }
    }
}
