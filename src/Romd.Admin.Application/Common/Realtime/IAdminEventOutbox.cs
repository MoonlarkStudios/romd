namespace Romd.Admin.Application.Common.Realtime;

/// <summary>
///     Application-owned enqueue port for admin realtime event intents
///     (docs/decisions/admin-use-case-transaction-event-boundaries.md,
///     "Domain Events Are Transactional Outbox Intents").
///     Enqueue-only: an implementation records the event intent in the caller's
///     current unit of work without committing. The caller owns the commit — an
///     enqueued intent becomes durable together with the business mutation at
///     the caller's next SaveChanges/transaction commit, and is discarded if
///     that commit never happens or rolls back.
/// </summary>
public interface IAdminEventOutbox
{
    /// <summary>
    ///     Records a payload-less admin event intent in the current unit of work.
    /// </summary>
    Task EnqueueAsync(string eventType, CancellationToken ct = default);

    /// <summary>
    ///     Records a payload-less admin signal in the caller's open transaction unless an
    ///     unclaimed pending signal of the same type already exists. The reused signal stays
    ///     locked until the caller commits or rolls back, so the relay cannot deliver it before
    ///     this mutation is visible. Use it only for idempotent refresh signals such as stats.
    /// </summary>
    Task EnqueueCoalescedAsync(string eventType, CancellationToken ct = default);

    /// <summary>
    ///     Records an admin event intent with a payload in the current unit of work.
    /// </summary>
    Task EnqueueAsync<TPayload>(string eventType, TPayload payload, CancellationToken ct = default);
}
