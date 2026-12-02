using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Libraries;
using Romd.Domain.Libraries;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;

namespace Romd.Persistence;

/// <summary>
///     EF Core implementation of IUnitOfWork.
/// </summary>
public sealed class EfUnitOfWork : IUnitOfWork, ILibraryPublicationTransactionFactory
{
    private readonly RomdDbContext _context;

    public EfUnitOfWork(RomdDbContext context)
    {
        _context = context;
    }

    public async Task<ITransaction> BeginTransactionAsync(CancellationToken cancellationToken = default)
    {
        var transaction = await OpenTransactionAsync(cancellationToken);
        if (JobExecutionFenceScope.Current is { } fence)
        {
            try
            {
                await LockJobExecutionAsync(transaction, fence, cancellationToken);
            }
            catch (Exception error)
            {
                await TransactionCleanup.DisposeAsync(transaction, false, error);
                throw;
            }
        }
        return new EfTransaction(transaction, _context);
    }

    public async Task<(ITransaction Transaction, bool Activated)> BeginPublicationAsync(Guid jobId, int libraryId,
        MaterializedLibraryProjection projection, int itemCount, Guid materializationToken, CancellationToken ct = default)
    {
        if (JobExecutionFenceScope.Current is not { } fence || fence.JobId != jobId)
            throw new JobExecutionOwnershipLostException();

        var transaction = await OpenTransactionAsync(ct);
        try
        {
            var libraries = new LibraryRepository(_context);
            // A queued worker owns only scratch rows until it can acquire the shared topology fence.
            await libraries.PrepareMaterializedPublicationAsync(libraryId, projection, ct);
            await LockJobExecutionAsync(transaction, fence, ct);
            // The row acquisition can itself wait, so check the lease against a fresh time under the lock.
            if (!await OwnedJobs(fence.JobId, fence.Token, fence.Clock.GetUtcNow()).OfType<MaterializationJobEntity>()
                    .AnyAsync(job => job.LibraryId == libraryId, ct))
                throw new JobExecutionOwnershipLostException();

            bool activated = await libraries.StagePreparedMaterializedPublicationAsync(libraryId, projection, itemCount, materializationToken, ct);
            return (new EfTransaction(transaction, _context), activated);
        }
        catch (Exception error)
        {
            _context.LockedJobExecution = null;
            await TransactionCleanup.DisposeAsync(transaction, false, error);
            throw;
        }
    }

    private async Task<IDbContextTransaction> OpenTransactionAsync(CancellationToken ct)
    {
        var transaction = await _context.Database.BeginTransactionAsync(ct);
        _context.LockedJobExecution = null;
        return transaction;
    }

    private async Task LockJobExecutionAsync(IDbContextTransaction transaction, (Guid JobId, Guid Token, TimeProvider Clock) fence,
        CancellationToken ct)
    {
        var now = fence.Clock.GetUtcNow();
        int owned = await OwnedJobs(fence.JobId, fence.Token, now)
            .ExecuteUpdateAsync(setters => setters.SetProperty(job => job.UpdatedAt, now), ct);
        if (owned != 1)
            throw new JobExecutionOwnershipLostException();
        _context.LockedJobExecution = (transaction.TransactionId, fence.JobId, fence.Token);
    }

    private IQueryable<JobEntity> OwnedJobs(Guid jobId, Guid token, DateTimeOffset now) =>
        _context.Jobs.Where(job => job.Id == jobId && job.ExecutionFenceToken == token
            && job.ExecutionLeaseExpiresAtUtc > now && job.CompletedAt == null);

    public Task FlushAsync(CancellationToken cancellationToken = default) =>
        _context.SaveChangesAsync(cancellationToken);

    public TransactionConflict ConflictOf(Exception error) => PostgreSqlTransactionConflicts.Classify(error);

    private sealed class EfTransaction : ITransaction
    {
        private readonly IDbContextTransaction _transaction;
        private readonly RomdDbContext _context;
        private bool _commitSucceeded;
        private bool _rollbackAttempted;
        private bool _disposed;

        public EfTransaction(IDbContextTransaction transaction, RomdDbContext context)
        {
            _transaction = transaction;
            _context = context;
        }

        public async Task CommitAsync(CancellationToken cancellationToken = default)
        {
            if (_commitSucceeded)
            {
                return;
            }

            try
            {
                await _context.SaveChangesAsync(cancellationToken);
                await _transaction.CommitAsync(cancellationToken);
                _commitSucceeded = true;
                _context.LockedJobExecution = null;
            }
            catch
            {
                await RollbackAfterFailedCommitAsync();
                throw;
            }
        }

        public async Task RollbackAsync(CancellationToken cancellationToken = default)
        {
            if (_commitSucceeded || _rollbackAttempted)
            {
                return;
            }

            _rollbackAttempted = true;
            _context.LockedJobExecution = null;
            try
            {
                await _transaction.RollbackAsync(cancellationToken);
            }
            finally
            {
                _context.ChangeTracker.Clear();
            }
        }

        public async ValueTask DisposeAsync()
        {
            if (_disposed)
            {
                return;
            }

            _disposed = true;
            try
            {
                if (!_commitSucceeded && !_rollbackAttempted)
                {
                    await RollbackAsync(CancellationToken.None);
                }
                else if (!_commitSucceeded)
                {
                    _context.ChangeTracker.Clear();
                }
            }
            finally
            {
                _context.LockedJobExecution = null;
                await _transaction.DisposeAsync();
            }
        }

        private async Task RollbackAfterFailedCommitAsync()
        {
            _context.LockedJobExecution = null;
            if (!_rollbackAttempted)
            {
                _rollbackAttempted = true;
                try
                {
                    await _transaction.RollbackAsync(CancellationToken.None);
                }
                catch
                {
                    // Preserve the original commit failure. The transaction is still disposed by
                    // the caller and tracked state is cleared regardless of rollback outcome.
                }
            }

            _context.ChangeTracker.Clear();
        }
    }
}
