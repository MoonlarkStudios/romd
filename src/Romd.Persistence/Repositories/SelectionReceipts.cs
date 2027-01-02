using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Curation;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed class SelectionReceipts(RomdDbContext db) : ISelectionReceipts
{
    private const int SelectionLockFamily = 153;

    public async Task<ErrorOr<LibraryPickSummary?>> ReplayAsync(Guid requestId, Guid actorId, string intent, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Selection replay requires a transaction.");
        if (requestId == Guid.Empty)
            return Error.Validation("Selection.InvalidRequest", "Supply a request ID for this selection.");
        // The lock serializes even a first submission. Only the full UUID identifies the receipt.
        await JobAcceptanceLock.AcquireAsync(db, SelectionLockFamily, requestId.GetHashCode(), ct);
        var receipt = await db.SelectionReceipts.SingleOrDefaultAsync(r => r.RequestId == requestId, ct);
        if (receipt is null)
            return ErrorOrFactory.From((LibraryPickSummary?)null);
        if (receipt.ActorId != actorId || receipt.Intent != intent)
            return Error.Conflict("Selection.RequestReused", "This request ID was already used. Review the selection again.");
        return new LibraryPickSummary(receipt.Revision, receipt.PickedCount, receipt.SourceCollectionId);
    }

    public void Record(Guid requestId, Guid actorId, string intent, LibraryPickSummary result)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Recording a selection requires a transaction.");
        db.SelectionReceipts.Add(new SelectionReceiptEntity
        {
            RequestId = requestId,
            ActorId = actorId,
            Intent = intent,
            Revision = result.Revision,
            PickedCount = result.PickedCount,
            SourceCollectionId = result.SourceCollectionId
        });
    }
}
