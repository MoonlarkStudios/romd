namespace Romd.Consumer.Application.Activity;

/// <summary>
///     Application-owned transaction boundary for a play-session upsert.
///     Implementations serialize mutations for one user so duplicate client retries remain safe.
///     The resolved title of an accessible release remains stable through commit. Beginning waits a bounded time
///     for a running catalog update and throws <see cref="Application.Common.Concurrency.CatalogTopologyBusyException" />
///     when the wait times out.
/// </summary>
public interface IPlayActivityUnitOfWork
{
    Task<IPlayActivityTransaction> BeginAsync(Guid userId, CancellationToken ct = default);
}

public interface IPlayActivityTransaction : IAsyncDisposable
{
    Task CommitAsync(CancellationToken ct = default);
}
