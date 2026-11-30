using ErrorOr;

namespace Romd.Admin.Application.Ingestion.Preparation;

/// <summary>Captured input identity; the filename must already be a safe single path component.</summary>
public sealed record JobWorkspaceInput(Guid JobId, string FileName);

public interface IUploadWorkspacePreparation
{
    /// <summary>
    ///     Copies only bytes, without accepting a job. The owner must check request replay before
    ///     acquiring the lease and again before calling this method. The caller retains its stream,
    ///     which is read once, forward-only. A failed or refused copy leaves no workspace.
    /// </summary>
    Task<ErrorOr<IPreparedUpload>> PrepareAsync(
        JobWorkspaceInput input, Stream source, IJobWorkspaceLease lease, CancellationToken ct = default);
}

/// <summary>A prepared upload: the number of bytes copied and fresh reads of the workspace copy.</summary>
public interface IPreparedUpload : IPreparedJobWorkspace
{
    long Length { get; }

    /// <summary>Opens the workspace copy for reading; the caller owns the stream. Requires the live lease.</summary>
    Stream OpenRead();
}

public interface IReplaceDatWorkspacePreparation
{
    /// <summary>Copies reviewed bytes without saving a job. The caller retains its source stream.</summary>
    Task<IPreparedJobWorkspace> PrepareAsync(
        JobWorkspaceInput input, Stream source, IJobWorkspaceLease lease, CancellationToken ct = default);
}
