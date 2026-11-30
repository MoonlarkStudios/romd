using Hangfire;
using Hangfire.Server;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Romd.Application.Common.Configuration;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;

namespace Romd.Infrastructure.Jobs;

/// <summary>
///     Background service that cleans up orphaned job workspaces and detects stale jobs.
///     Runs on startup and periodically to clean workspaces older than max age
///     and mark jobs as failed if they haven't reported progress.
/// </summary>
public sealed class OrphanedJobCleanupJob
{
    private static readonly TimeSpan MaxWorkspaceAge = TimeSpan.FromHours(4);
    private static readonly TimeSpan StaleJobThreshold = TimeSpan.FromMinutes(30);
    private readonly ILogger<OrphanedJobCleanupJob> _logger;

    private readonly IRomdOptions _options;
    private readonly IServiceProvider _serviceProvider;
    private readonly TimeProvider _timeProvider;

    public OrphanedJobCleanupJob(
        IRomdOptions options,
        IServiceProvider serviceProvider,
        TimeProvider timeProvider,
        ILogger<OrphanedJobCleanupJob> logger)
    {
        _options = options;
        _serviceProvider = serviceProvider;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    private string WorkspacesBasePath => Path.Combine(_options.DataDirectory, "temp", "jobs");

    [AutomaticRetry(Attempts = 1)]
    [Queue(JobQueues.Default)]
    public async Task ExecuteAsync(PerformContext ctx)
    {
        await FailStaleJobsAsync(ctx.CancellationToken.ShutdownToken);
        await CleanupWorkspacesAsync(ctx.CancellationToken.ShutdownToken);
        await ProcessImportManifestsAsync(ctx.CancellationToken.ShutdownToken);
    }

    private async Task FailStaleJobsAsync(CancellationToken ct)
    {
        try
        {
            using var scope = _serviceProvider.CreateScope();
            var repository = scope.ServiceProvider.GetRequiredService<IUploadJobRepository>();

            int failedCount = await repository.FailStaleJobsAsync(StaleJobThreshold, ct);

            if (failedCount > 0)
            {
                _logger.LogWarning(
                    "Marked {Count} stale job(s) as failed (no progress for {Minutes} minutes)",
                    failedCount,
                    StaleJobThreshold.TotalMinutes);
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error detecting stale jobs");
        }
    }

    private async Task CleanupWorkspacesAsync(CancellationToken ct)
    {
        if (!Directory.Exists(WorkspacesBasePath))
        {
            return;
        }

        int cleanedCount = 0;
        string[] directories = Directory.GetDirectories(WorkspacesBasePath);

        foreach (string directory in directories)
        {
            try
            {
                string directoryName = Path.GetFileName(directory);
                if (!Guid.TryParseExact(directoryName, "N", out var jobId))
                {
                    // A job's partial copies are swept with its journals below.
                    if (Path.GetExtension(directoryName) == PathImportCopyJournal.PartialCopiesExtension &&
                        Guid.TryParseExact(Path.GetFileNameWithoutExtension(directoryName), "N", out _))
                        continue;
                    // Not a valid job directory name, clean it up
                    DeleteDirectory(directory);
                    cleanedCount++;
                    continue;
                }

                // Check workspace age
                var creationTime = Directory.GetCreationTimeUtc(directory);
                var age = _timeProvider.GetUtcNow().UtcDateTime - creationTime;

                if (age > MaxWorkspaceAge)
                {
                    using var executionLock = JobWorkspace.TryAcquireExecutionLock(_options.DataDirectory, jobId);
                    if (executionLock is null)
                        continue;
                    using var scope = _serviceProvider.CreateScope();
                    var job = await scope.ServiceProvider.GetRequiredService<IJobRepository>().GetByIdAsync(jobId, ct);
                    if (job is { IsTerminal: false })
                        continue;
                    _logger.LogDebug("Cleaning workspace {Directory} ({Hours:F1} hours old)",
                        directoryName, age.TotalHours);
                    DeleteDirectory(directory);
                    if (!Directory.Exists(directory))
                    {
                        JobWorkspace.DeleteExtractionCheckpoint(directory);
                        PathImportCopyJournal.Delete(directory);
                    }
                    cleanedCount++;
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to clean up workspace directory {Directory}", directory);
            }
        }

        if (cleanedCount > 0)
        {
            _logger.LogInformation("Cleaned up {Count} orphaned job workspace(s)", cleanedCount);
        }

        // A process can die after deleting the workspace but before deleting its journals or partial copies.
        // Unavailable persistence or active ownership always leaves recovery metadata intact.
        foreach (string path in Directory.EnumerateFileSystemEntries(WorkspacesBasePath, "*.*"))
        {
            string name = Path.GetFileName(path);
            if (!Guid.TryParseExact(name.Split('.')[0], "N", out var jobId))
                continue;
            if (name[32..] is not (".extraction.json" or ".extraction.json.pending" or ".copies.json" or ".copies.json.pending" or
                PathImportCopyJournal.PartialCopiesExtension))
                continue;
            string workspace = Path.Combine(WorkspacesBasePath, jobId.ToString("N"));
            try
            {
                using var executionLock = JobWorkspace.TryAcquireExecutionLock(_options.DataDirectory, jobId);
                if (executionLock is null || Directory.Exists(workspace))
                    continue;
                using var scope = _serviceProvider.CreateScope();
                var job = await scope.ServiceProvider.GetRequiredService<IJobRepository>().GetByIdAsync(jobId, ct);
                if (job is { IsTerminal: false })
                    continue;
                if (job is null && _timeProvider.GetUtcNow().UtcDateTime - File.GetCreationTimeUtc(path) <= MaxWorkspaceAge)
                    continue;
                JobWorkspace.DeleteExtractionCheckpoint(workspace);
                PathImportCopyJournal.Delete(workspace);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to clean recovery journal {Journal}", path);
            }
        }
    }

    /// <summary>
    ///     Retries interrupted source cleanup from a persisted completion. Discards terminal
    ///     manifests without cleanup authority, and ages out unresolvable manifests.
    /// </summary>
    private async Task ProcessImportManifestsAsync(CancellationToken ct)
    {
        if (!Directory.Exists(WorkspacesBasePath))
        {
            return;
        }

        foreach (string manifestPath in Directory.GetFiles(WorkspacesBasePath, "*.import.json"))
        {
            try
            {
                await ProcessImportManifestAsync(manifestPath, ct);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to process import manifest {Manifest}", manifestPath);
            }
        }
    }

    private async Task ProcessImportManifestAsync(string manifestPath, CancellationToken ct)
    {
        string fileName = Path.GetFileName(manifestPath);
        UploadJob? job = null;
        bool hasJobId = Guid.TryParseExact(fileName[..fileName.IndexOf('.')], "N", out Guid jobId);
        using var executionLock = hasJobId ? JobWorkspace.TryAcquireExecutionLock(_options.DataDirectory, jobId) : null;
        if (hasJobId)
        {
            if (executionLock is null)
                return;

            using var scope = _serviceProvider.CreateScope();
            job = await scope.ServiceProvider
                .GetRequiredService<IUploadJobRepository>()
                .GetByIdAsync(jobId, ct);

            // Deferred imports still need their original file stamps to finish a safe move.
            if (job is { IsTerminal: false })
                return;

            if (job is not null && await scope.ServiceProvider
                    .GetRequiredService<ImportSourceCleanup>()
                    .RunCompletedAsync(job, ct))
            {
                if (!File.Exists(manifestPath))
                    return;
            }
            else if (job is { IsTerminal: true })
            {
                _logger.LogInformation(
                    "Import job {JobId} is terminal as {Phase}; deleting its import manifest, source files retained",
                    job.Id, job.Phase);
                File.Delete(manifestPath + ".pending");
                File.Delete(manifestPath);
                return;
            }
        }

        var retryWindowStartedAt = File.GetCreationTimeUtc(manifestPath);
        // A long run can finish after the original manifest's orphan age. Give a newly
        // completed job the same cleanup window, including when its source mount is offline.
        if (job?.CompletedAt is { UtcDateTime: var finishedAt } && finishedAt > retryWindowStartedAt)
            retryWindowStartedAt = finishedAt;
        var age = _timeProvider.GetUtcNow().UtcDateTime - retryWindowStartedAt;
        if (age > MaxWorkspaceAge)
        {
            LogManifestAgeOut(fileName, age, job?.Phase, job?.ImportMove ?? await TryReadMoveAsync(manifestPath, ct));
            File.Delete(manifestPath + ".pending");
            File.Delete(manifestPath);
        }
    }

    private static async Task<bool?> TryReadMoveAsync(string manifestPath, CancellationToken ct)
    {
        try
        {
            return await ImportManifest.ReadAsync(manifestPath, ct) is { IsSupportedVersion: true } manifest
                ? manifest.Move
                : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Text.Json.JsonException)
        {
            return null;
        }
    }

    private void LogManifestAgeOut(string fileName, TimeSpan age, string? phase, bool? move)
    {
        switch (move)
        {
            case true:
                _logger.LogWarning(
                    "Aging out move-mode import manifest {Manifest} ({Hours:F1} hours old, job phase {Phase}); any remaining source files stay retained and must be removed manually",
                    fileName, age.TotalHours, phase ?? "unknown");
                break;
            case false:
                _logger.LogWarning(
                    "Aging out copy-mode import manifest {Manifest} ({Hours:F1} hours old, job phase {Phase}); copy imports leave source files in place",
                    fileName, age.TotalHours, phase ?? "unknown");
                break;
            default:
                _logger.LogWarning(
                    "Aging out unreadable import manifest {Manifest} ({Hours:F1} hours old, job phase {Phase}); source files stay retained, and a move import may have left originals to remove manually",
                    fileName, age.TotalHours, phase ?? "unknown");
                break;
        }
    }

    private void DeleteDirectory(string directory)
    {
        try
        {
            Directory.Delete(directory, true);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to delete directory {Directory}", directory);
        }
    }
}
