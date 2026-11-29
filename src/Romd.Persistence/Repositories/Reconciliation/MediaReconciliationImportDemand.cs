using System.Data;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Application.Common.Content;
using Romd.Domain.Source.Rom;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories.Reconciliation;

/// <summary>
/// Skips import demand only for a platform-independent locked settle. Lock order is unchanged: the subject lock request acceptance
/// takes, then the publication lock set the publisher already holds, and never the catalog topology fence. A subject with a retained
/// representation that another ROM also owns, or that retains a stored member file, stages demand without the locked read, because
/// that read would lock sibling ROM rows or stored files outside the publisher's lock set.
/// </summary>
public sealed class MediaReconciliationImportDemand : IMediaReconciliationImportDemand
{
    private const string KindIneligible = "kind-ineligible";
    private readonly RomdDbContext _db;
    private readonly DbContextOptions<RomdDbContext> _readOptions;
    private readonly MediaKindCatalog _kinds;
    private readonly MediaReconciliationDecision _decision;
    private readonly IMediaReconciliationRequests _requests;
    public MediaReconciliationImportDemand(RomdDbContext db, DbContextOptions<RomdDbContext> readOptions, MediaKindCatalog kinds,
        MediaReconciliationDecision decision, IMediaReconciliationRequests requests)
    {
        this._db = db;
        this._readOptions = readOptions;
        this._kinds = kinds;
        this._decision = decision;
        this._requests = requests;
    }
    public async Task<ErrorOr<Success>> StageAsync(MediaReconciliationDemand demand, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(demand);
        if (demand.Cause != MediaReconciliationCause.Import || demand.Subject is not MediaReconciliationSubject.LogicalRom || demand.ConversionRequested)
            throw new ArgumentException("Import demand is an unrequested logical ROM publication.", nameof(demand));
        if (_db.Database.CurrentTransaction?.GetDbTransaction().IsolationLevel != IsolationLevel.ReadCommitted)
            throw new InvalidOperationException("Import demand requires the publisher's ReadCommitted transaction.");
        await MediaReconciliationRequests.LockSubjectAsync(_db, demand.Subject, ct);
        if (!await HasActiveWorkAsync(demand.Subject, ct) && !await ReadExceedsPublicationLocksAsync(demand.Subject.Id, ct) &&
            await SettlesWithoutPlatformAsync(demand, ct))
            return Result.Success;
        var accepted = await _requests.StageSubjectAsync(demand, ct);
        return accepted.IsError ? accepted.Errors : Result.Success;
    }

    private async Task<bool> HasActiveWorkAsync(MediaReconciliationSubject subject, CancellationToken ct)
    {
        string kind = subject.Kind.ToString();
        // Demand staged earlier in this transaction is active; an unchanged entry may be an earlier transaction's acknowledged state.
        if (_db.Set<MediaReconciliationSubjectEntity>().Local.Any(row => row.SubjectKind == kind && row.SubjectId == subject.Id &&
                _db.Entry(row).State is EntityState.Added or EntityState.Modified))
            return true;
        var latest = await _db.Set<MediaReconciliationSubjectEntity>().AsNoTracking().Where(row => row.SubjectKind == kind && row.SubjectId == subject.Id)
            .Select(row => (Guid?)row.LatestJobId).SingleOrDefaultAsync(ct);
        if (latest is null)
            return false;
        var job = await _db.Set<MediaReconciliationJobEntity>().AsNoTracking().Include(row => row.Definition).ThenInclude(row => row.Outcome)
            .SingleAsync(row => row.Id == latest, ct);
        return !job.ToDomain().IsTerminal;
    }

    /// <summary>
    /// Whether the locked fact read would lock beyond the publisher's set: another owner's ROM row or a stored member file of a
    /// representation the subject owns. The answer is stable under the publisher's locks: every output ownership change takes the
    /// owning ROM rows and the representation's advisory lock, the publisher holds the subject row and the advisory lock of every
    /// representation the subject owns, and reconstruction members are immutable facts.
    /// </summary>
    private Task<bool> ReadExceedsPublicationLocksAsync(int romId, CancellationToken ct) =>
        _db.RepresentationOutputs.Where(owned => owned.RomId == romId).AnyAsync(owned =>
            _db.RepresentationOutputs.Any(other => other.RepresentationId == owned.RepresentationId && other.RomId != null && other.RomId != romId) ||
            _db.ReconstructionMembers.Any(member => member.RepresentationId == owned.RepresentationId && member.StoredFileId != null), ct);

    /// <summary>With no kind candidate the resolver falls back under any platform keys, so DAT activation cannot change the settle.</summary>
    private async Task<bool> SettlesWithoutPlatformAsync(MediaReconciliationDemand demand, CancellationToken ct)
    {
        var read = await new MediaReconciliationFactReader(_db, _readOptions, _kinds).ReadLockedAsync(demand.Subject, ct);
        if (read is not MediaReconciliationFactRead.Complete { Facts: MediaReconciliationFacts.Logical logical } ||
            MediaKindResolver.Candidates(_kinds, logical.Content).Count != 0)
            return false;
        // A fresh demand state: no job exists, so the request identity stands in for the discarded capture's job.
        var decided = _decision.Decide(demand.RequestId, new MediaReconciliationDemandState(demand.Subject, 1, demand.ConversionRequested, false), logical, ct);
        return decided is { IsError: false, Value: MediaReconciliationDirective.Settle { Code: KindIneligible } };
    }
}
