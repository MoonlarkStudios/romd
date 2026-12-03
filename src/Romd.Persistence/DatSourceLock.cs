using Microsoft.EntityFrameworkCore;

namespace Romd.Persistence;

/// <summary>
///     Transaction-scoped PostgreSQL advisory lock keyed by DAT source ID. Subscription checks and applies, source
///     lifecycle actions, version deletion, platform assignment, game moves and pending replacement ingests try it
///     and report busy instead of waiting. A replacement ingest holds it from its baseline check to its commit. Lock order:
///     catalog (family 146), then source, then the <see cref="CatalogTopologyFence" />, then rows. The caller-owned
///     transaction releases it.
/// </summary>
public static class DatSourceLock
{
    private const int Family = 145;

    public static Task<bool> TryAcquireAsync(DbContext context, int sourceId, CancellationToken cancellationToken)
    {
        if (context.Database.CurrentTransaction is null)
        {
            throw new InvalidOperationException("The DAT source lock requires a caller-owned transaction.");
        }

        return context.Database
            .SqlQuery<bool>($"SELECT pg_try_advisory_xact_lock({Family}, {sourceId}) AS \"Value\"")
            .SingleAsync(cancellationToken);
    }
}
