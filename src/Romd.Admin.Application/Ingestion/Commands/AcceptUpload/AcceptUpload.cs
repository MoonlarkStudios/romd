using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Ingestion.Preparation;
using Romd.Admin.Application.Titles;
using Romd.Application.Common.Configuration;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Security;
using Romd.Domain.Jobs;

namespace Romd.Admin.Application.Ingestion.Commands.AcceptUpload;

public enum UploadKind { Generic, Dat, Rom }

public sealed record AcceptUploadCommand(
    UploadKind Kind, IUploadInput? Input, int? PlatformId = null,
    int? MaxParallelRoms = null, bool? AllowUnidentified = null, bool? ArchiveOnly = null,
    bool? TrackedOnly = null, Guid? RequestId = null, Guid? BatchId = null) : ICommand<Guid>;

public sealed class AcceptUploadCommandHandler(
    ITrackedTitleReader trackedTitles, IFileClassifier classifier, IJobRepository jobs,
    IJobWorkspaceExclusion exclusion, IUploadWorkspacePreparation workspace,
    IUploadJobAcceptance acceptance, IUnitOfWork work, ICurrentUser currentUser,
    IRomdOptions options, TimeProvider clock, ILogger<AcceptUploadCommandHandler> logger)
    : ICommandHandler<AcceptUploadCommand, Guid>
{
    public async Task<ErrorOr<Guid>> HandleAsync(AcceptUploadCommand command, CancellationToken ct = default)
    {
        if (!Enum.IsDefined(command.Kind))
            throw new ArgumentOutOfRangeException(nameof(command));
        var input = command.Input;
        if (input is null || string.IsNullOrWhiteSpace(input.FileName)
            || Path.GetFileName(input.FileName.Replace('\\', '/')) is "" or "." or "..")
            return UploadErrors.FileRequired();
        if (command.Kind == UploadKind.Generic)
        {
            if (command.MaxParallelRoms is < 1 or > 32)
                return UploadErrors.InvalidConcurrency();
            if (command.RequestId == Guid.Empty || command.BatchId == Guid.Empty
                || command.RequestId.HasValue != command.BatchId.HasValue)
                return UploadErrors.InvalidIdentity();
        }
        if (command.Kind != UploadKind.Dat && command.TrackedOnly == true
            && !await trackedTitles.HasTrackedAsync(cancellationToken: ct))
            return UploadErrors.NoTrackedTitles();

        Stream? content = null;
        IJobWorkspaceLease? lease = null;
        ITransaction? transaction = null;
        UploadJob? job = null;
        IPreparedUpload? unpublished = null;
        bool committed = false;
        bool durableAcceptance = false;
        Exception? primary = null;
        try
        {
            var actor = currentUser.UserId;
            string filename = Path.GetFileName(input.FileName.Replace('\\', '/'));
            // The clock and fresh identity are sampled even for replay, before either lookup.
            job = UploadJob.Create(filename, clock.GetUtcNow(),
                command.Kind == UploadKind.Rom ? null : command.PlatformId, actor,
                command.Kind == UploadKind.Generic ? command.RequestId : null,
                command.Kind == UploadKind.Generic ? command.BatchId : null);
            var settings = command.Kind == UploadKind.Generic
                ? new UploadJobOptions
                {
                    PlatformId = command.PlatformId,
                    CreatedByUserId = actor,
                    MaxParallelRoms = command.MaxParallelRoms ?? 4,
                    AllowUnidentified = command.AllowUnidentified ?? false,
                    ArchiveOnly = command.ArchiveOnly ?? false,
                    TrackedOnly = command.TrackedOnly ?? false
                }
                : new UploadJobOptions
                {
                    PlatformId = job.PlatformId,
                    CreatedByUserId = actor,
                    TrackedOnly = command.Kind == UploadKind.Rom && command.TrackedOnly == true
                };
            var previous = await jobs.GetByIdAsync(job.Id, ct);
            if (previous is not null)
            {
                var replay = Reuse(previous, job, settings);
                durableAcceptance = !replay.IsError;
                return replay;
            }
            lease = await exclusion.AcquireAsync(job.Id, ct);
            previous = await jobs.GetByIdAsync(job.Id, ct);
            if (previous is not null)
            {
                var replay = Reuse(previous, job, settings);
                durableAcceptance = !replay.IsError;
                return replay;
            }
            job.SetMaxParallelRoms(settings.MaxParallelRoms);
            job.SetAllowUnidentified(settings.AllowUnidentified);
            job.SetArchiveOnly(settings.ArchiveOnly);
            job.SetTrackedOnly(settings.TrackedOnly);
            // Replay is settled, so only now is the file read, straight into the workspace.
            content = input.OpenRead();
            var bounded = Bounded(command.Kind, content);
            var prepared = await workspace.PrepareAsync(new(job.Id, filename), bounded ?? content, lease, ct);
            if (prepared.IsError)
                return bounded is not null && await ExceedsUploadLimitAsync(bounded, prepared.FirstError, ct)
                    ? UploadErrors.FileTooLarge(MaximumUploadBytes)
                    : prepared.Errors;
            unpublished = prepared.Value;
            if (await RefusalAsync(command.Kind, prepared.Value, input.FileName, ct) is { } refusal)
                return refusal;
            unpublished = null;
            transaction = await work.BeginTransactionAsync(ct);
            await acceptance.AddStagedAsync(job, ct);
            ct.ThrowIfCancellationRequested();
            await transaction.CommitAsync(ct);
            committed = true;
            durableAcceptance = true;
            return job.Id;
        }
        catch (Exception error)
        {
            primary = error;
            throw;
        }
        finally
        {
            // Complete inputs survive every acceptance fault, including a lost commit acknowledgement.
            // Keep the worker/orphan exclusion through transaction and owned-stream disposal.
            Exception? cleanup = null;
            // Before the transaction nothing was published, so a refused or faulted copy is discarded under the lease.
            if (unpublished is not null)
            {
                try
                { await unpublished.DiscardAsync(CancellationToken.None); }
                catch (Exception error)
                {
                    cleanup ??= error;
                    logger.LogWarning(error, "Failed to discard the unpublished workspace for upload job {JobId}", job?.Id);
                }
            }
            await ReleaseAsync(transaction, "transaction");
            await ReleaseAsync(content, "upload stream");
            await ReleaseAsync(lease, "workspace lease");
            if (primary is null && !durableAcceptance && cleanup is not null)
                System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(cleanup).Throw();

            async ValueTask ReleaseAsync(IAsyncDisposable? resource, string name)
            {
                if (resource is null)
                    return;
                try
                { await resource.DisposeAsync(); }
                catch (Exception error)
                {
                    cleanup ??= error;
                    logger.LogWarning(error, "Failed to release {Resource} for upload job {JobId}; commit acknowledged: {Committed}",
                        name, job?.Id, committed);
                }
            }
        }
    }

    private long MaximumUploadBytes => options.MaxUploadBytes > 0 ? options.MaxUploadBytes : 64L * 1024 * 1024 * 1024;

    /// <summary>DAT input keeps only its route's request limit; other input ends one byte past the upload maximum.</summary>
    private ReadLimitStream? Bounded(UploadKind kind, Stream content) =>
        kind == UploadKind.Dat || MaximumUploadBytes == long.MaxValue
            ? null
            : new ReadLimitStream(content, MaximumUploadBytes + 1);

    /// <summary>
    ///     When free space ran out first, reads the rest of the bounded input without writing it, so a
    ///     file above the upload maximum keeps its size refusal. Reading stops one byte past that maximum.
    /// </summary>
    private static async Task<bool> ExceedsUploadLimitAsync(ReadLimitStream bounded, Error refusal, CancellationToken ct)
    {
        if (refusal.Code != UploadErrors.InsufficientStorage().Code)
            return false;
        await bounded.CopyToAsync(Stream.Null, ct);
        return bounded.LimitReached;
    }

    /// <summary>
    ///     Refuses an empty or oversized copy, then classifies the DAT and ROM workspace copy:
    ///     DAT input must be a DAT, and ROM input must not be one.
    /// </summary>
    private async Task<Error?> RefusalAsync(UploadKind kind, IPreparedUpload prepared, string originalName, CancellationToken ct)
    {
        if (prepared.Length == 0)
            return UploadErrors.FileRequired();
        if (kind != UploadKind.Dat && prepared.Length > MaximumUploadBytes)
            return UploadErrors.FileTooLarge(MaximumUploadBytes);
        if (kind == UploadKind.Generic)
            return null;
        await using var copy = prepared.OpenRead();
        var type = (await classifier.ClassifyAsync(copy, originalName, ct)).Type;
        return kind switch
        {
            UploadKind.Dat when type != FileType.Dat => UploadErrors.InvalidDatFile(type),
            UploadKind.Rom when type == FileType.Dat => UploadErrors.InvalidRomFile(),
            _ => null
        };
    }

    private static ErrorOr<Guid> Reuse(Job previous, UploadJob job, UploadJobOptions settings) =>
        previous is UploadJob existing
        && existing.ImportSourcePath is null
        && existing.CreatedByUserId == settings.CreatedByUserId
        && existing.SourceFilename == job.SourceFilename
        && existing.CorrelationId == job.CorrelationId
        && existing.PlatformId == settings.PlatformId
        && existing.AllowUnidentified == settings.AllowUnidentified
        && existing.ArchiveOnly == settings.ArchiveOnly
        && existing.TrackedOnly == settings.TrackedOnly
        && existing.MaxParallelRoms == settings.MaxParallelRoms
            ? existing.Id : UploadErrors.RequestIdReused();
}
