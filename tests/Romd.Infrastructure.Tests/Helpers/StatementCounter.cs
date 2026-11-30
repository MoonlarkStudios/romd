using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Romd.Infrastructure.Tests.Helpers;

/// <summary>Counts what PostgreSQL receives: every EF command plus each transaction's BEGIN and COMMIT.</summary>
internal sealed class StatementCounter : DbCommandInterceptor, IDbTransactionInterceptor
{
    public List<string> Sql { get; } = [];
    public int Count => Sql.Count;

    public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
        CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
    {
        Sql.Add(command.CommandText);
        return ValueTask.FromResult(result);
    }

    public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command,
        CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        Sql.Add(command.CommandText);
        return ValueTask.FromResult(result);
    }

    public override ValueTask<InterceptionResult<object>> ScalarExecutingAsync(DbCommand command,
        CommandEventData eventData, InterceptionResult<object> result, CancellationToken cancellationToken = default)
    {
        Sql.Add(command.CommandText);
        return ValueTask.FromResult(result);
    }

    public ValueTask<DbTransaction> TransactionStartedAsync(DbConnection connection, TransactionEndEventData eventData,
        DbTransaction result, CancellationToken cancellationToken = default)
    {
        Sql.Add("BEGIN " + eventData.Transaction.IsolationLevel);
        return ValueTask.FromResult(result);
    }

    public Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
        CancellationToken cancellationToken = default)
    {
        Sql.Add("COMMIT");
        return Task.CompletedTask;
    }
}
