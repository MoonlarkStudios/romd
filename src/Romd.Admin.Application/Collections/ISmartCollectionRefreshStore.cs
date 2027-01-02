namespace Romd.Admin.Application.Collections;

public sealed record SmartRefreshRequest(int Id, Guid Revision);

public interface ISmartCollectionRefreshStore
{
    Task<IReadOnlyList<SmartRefreshRequest>> PendingAsync(DateTimeOffset now, int afterId, CancellationToken ct);
    /// <summary>False discards all staged changes. The caller owns the transaction.</summary>
    Task<bool> StageRefreshAsync(SmartRefreshRequest request, DateTimeOffset now, CancellationToken ct);
    Task RecordFailureAsync(SmartRefreshRequest request, DateTimeOffset now, CancellationToken ct);
}
