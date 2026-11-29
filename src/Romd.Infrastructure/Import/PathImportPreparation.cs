using System.IO.Abstractions;
using ErrorOr;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Preparation;
using Romd.Application.Common.Configuration;
using Romd.Infrastructure.Jobs;

namespace Romd.Infrastructure.Import;

public sealed class PathImportPreparation(
    IRomdOptions options, IPathValidator validator, IFileSystem fileSystem, ImportEntryBudgetCheck entryBudget)
    : IPathImportPreparation
{
    public async Task<ErrorOr<IPathImportPlan>> InspectAsync(string sourcePath, CancellationToken ct = default)
    {
        var inspected = PathImportFiles.Inspect(options.DataDirectory, sourcePath, validator, fileSystem, ct);
        if (inspected.IsError)
            return inspected.Errors;
        var fits = await entryBudget.ValidateAsync(inspected.Value.Files, ct);
        return fits.IsError ? fits.Errors : inspected.Value;
    }

    public Task<IPreparedJobWorkspace> ReserveAsync(Guid jobId, IJobWorkspaceLease lease, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        string dataDirectory = options.DataDirectory;
        var owned = JobWorkspaceExclusion.RequireLease(lease);
        owned.BeginPreparation(dataDirectory, jobId);
        Directory.CreateDirectory(WorkspaceInputCopies.DirectoryFor(dataDirectory, jobId));
        return Task.FromResult<IPreparedJobWorkspace>(new PreparedJobWorkspace(dataDirectory, jobId, owned));
    }
}
