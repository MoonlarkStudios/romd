using System.IO.Abstractions;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Application.Common.Configuration;
using Romd.Infrastructure.Export;

namespace Romd.Infrastructure.Jobs;

public sealed class ExportArtifactCleanupJob
{
    private static readonly TimeSpan MaxAge = TimeSpan.FromHours(24);

    private readonly IExportArtifactCleanupStore _artifacts;
    private readonly IUnitOfWork _unitOfWork;
    private readonly TimeProvider _clock;
    private readonly IRomdOptions _romdOptions;
    private readonly IFileSystem _fileSystem;
    private readonly ILogger<ExportArtifactCleanupJob> _logger;

    public ExportArtifactCleanupJob(
        IExportArtifactCleanupStore artifacts,
        IUnitOfWork unitOfWork,
        TimeProvider clock,
        IRomdOptions romdOptions,
        IFileSystem fileSystem,
        ILogger<ExportArtifactCleanupJob> logger)
    {
        _artifacts = artifacts;
        _unitOfWork = unitOfWork;
        _clock = clock;
        _romdOptions = romdOptions;
        _fileSystem = fileSystem;
        _logger = logger;
    }

    public async Task ExecuteAsync(CancellationToken ct)
    {
        var cutoff = _clock.GetUtcNow() - MaxAge;
        var staleJobs = await _artifacts.GetExpiredArtifactsAsync(cutoff, ct);

        if (staleJobs.Count > 0)
            _logger.LogInformation("Cleaning up {Count} stale export artifacts", staleJobs.Count);

        foreach (var job in staleJobs)
        {
            ct.ThrowIfCancellationRequested();
            if (File.Exists(job.Path))
            {
                try
                {
                    File.Delete(job.Path);
                    _logger.LogDebug("Deleted export artifact {Path}", job.Path);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to delete export artifact {Path}", job.Path);
                    continue;
                }
            }

            await using var transaction = await _unitOfWork.BeginTransactionAsync(ct);
            await _artifacts.ClearExpiredArtifactStagedAsync(job.JobId, job.Path, cutoff, _clock.GetUtcNow(), ct);
            await transaction.CommitAsync(ct);
        }

        await DeleteOrphanedAttemptsAsync(cutoff, ct);
    }

    // A killed attempt's file is referenced by no job row, so it is found by name. A running export can go longer
    // than the cutoff, so age alone never deletes a file: its job must also be over, or purged along with its row.
    private async Task DeleteOrphanedAttemptsAsync(DateTimeOffset cutoff, CancellationToken ct)
    {
        var stale = ExportAttemptFiles.Find(_fileSystem, ExportAttemptFiles.DirectoryUnder(_romdOptions.DataDirectory))
            .Where(attempt => _fileSystem.File.GetLastWriteTimeUtc(attempt.Path) < cutoff.UtcDateTime)
            .ToArray();
        if (stale.Length == 0)
            return;

        var jobs = (await _artifacts.GetArtifactStatesAsync(stale.Select(attempt => attempt.JobId).Distinct().ToArray(), ct))
            .ToDictionary(job => job.JobId);
        foreach (var (path, jobId) in stale)
        {
            ct.ThrowIfCancellationRequested();
            if (jobs.TryGetValue(jobId, out var job)
                && (!job.IsTerminal || Path.GetFileName(job.ExportPath) == Path.GetFileName(path)))
                continue;

            try
            {
                _fileSystem.File.Delete(path);
                _logger.LogInformation("Deleted orphaned export attempt {Path}", path);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                _logger.LogWarning(ex, "Failed to delete orphaned export attempt {Path}", path);
            }
        }
    }
}
