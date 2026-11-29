using Microsoft.EntityFrameworkCore;
using Npgsql;
using Romd.Admin.Application.Titles;

namespace Romd.Persistence.Repositories;

/// <summary>
///     Advisory lock family 12904 keyed by title ID. Session leases hold it on their own pooled connection, separate
///     from the scoped context, so the holder's own transactions never wait on it. PostgreSQL releases it when that
///     connection ends.
/// </summary>
public sealed class TitleEnrichmentLock(RomdDbContext context, TimeProvider clock) : ITitleEnrichmentLock
{
    internal const int Family = 12904;
    private static readonly TimeSpan PollInterval = TimeSpan.FromMilliseconds(200);

    public async Task<IAsyncDisposable?> TryAcquireSessionAsync(int titleId, TimeSpan wait,
        CancellationToken cancellationToken = default)
    {
        var connection = new NpgsqlConnection(context.Database.GetConnectionString()
            ?? throw new InvalidOperationException("A session enrichment lock requires a connection string."));
        try
        {
            await connection.OpenAsync(cancellationToken);
            var deadline = clock.GetUtcNow() + wait;
            while (!await ExecuteAsync(connection, "SELECT pg_try_advisory_lock(@family, @title)", titleId,
                       cancellationToken))
            {
                if (clock.GetUtcNow() >= deadline)
                {
                    await connection.DisposeAsync();
                    return null;
                }
                await Task.Delay(PollInterval, clock, cancellationToken);
            }
            return new SessionLease(connection, titleId);
        }
        catch
        {
            await connection.DisposeAsync();
            throw;
        }
    }

    public async Task<bool> TryLockInTransactionAsync(int titleId, CancellationToken cancellationToken = default)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("A transaction enrichment lock requires a caller-owned transaction.");
        return await context.Database
            .SqlQuery<bool>($"SELECT pg_try_advisory_xact_lock({Family}, {titleId}) AS \"Value\"")
            .SingleAsync(cancellationToken);
    }

    private static async Task<bool> ExecuteAsync(NpgsqlConnection connection, string sql, int titleId,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        command.Parameters.AddWithValue("family", Family);
        command.Parameters.AddWithValue("title", titleId);
        return (bool)(await command.ExecuteScalarAsync(cancellationToken))!;
    }

    private sealed class SessionLease(NpgsqlConnection connection, int titleId) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            try
            {
                await ExecuteAsync(connection, "SELECT pg_advisory_unlock(@family, @title)", titleId,
                    CancellationToken.None);
            }
            catch (Exception error) when (error is NpgsqlException or InvalidOperationException)
            {
                // A pooled session keeps its advisory locks until reused, so retire it instead of returning it.
                NpgsqlConnection.ClearPool(connection);
            }
            finally
            {
                await connection.DisposeAsync();
            }
        }
    }
}
