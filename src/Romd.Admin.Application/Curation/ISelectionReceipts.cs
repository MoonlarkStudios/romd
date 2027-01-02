using ErrorOr;
using Romd.Contracts.Management.Libraries;

namespace Romd.Admin.Application.Curation;

public interface ISelectionReceipts
{
    /// <summary>Serialize this request for the transaction. Return null for a first submission.</summary>
    Task<ErrorOr<LibraryPickSummary?>> ReplayAsync(Guid requestId, Guid actorId, string intent, CancellationToken ct);

    /// <summary>Stage the immutable acknowledgement in the same transaction as collection creation.</summary>
    void Record(Guid requestId, Guid actorId, string intent, LibraryPickSummary result);
}
