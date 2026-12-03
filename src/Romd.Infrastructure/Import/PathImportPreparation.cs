using System.IO.Abstractions;
using ErrorOr;
using Romd.Admin.Application.Ingestion.Extraction;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Preparation;
using Romd.Application.Common.Configuration;
using Romd.Infrastructure.Jobs;

namespace Romd.Infrastructure.Import;

public sealed class PathImportPreparation(
    IRomdOptions options, IPathValidator validator, IFileSystem fileSystem, ImportEntryBudgetCheck entryBudget,
    IArchiveExtractorResolver archives)
    : IPathImportPreparation
{
    public async Task<ErrorOr<IPathImportPlan>> InspectAsync(string sourcePath, bool move, bool mayReuseArchives,
        CancellationToken ct = default)
    {
        var inspected = PathImportFiles.Inspect(options.DataDirectory, sourcePath, move, archives, validator, fileSystem, ct,
            deferArchiveCopyCapacity: mayReuseArchives);
        if (inspected.IsError)
            return inspected.Errors;
        // Like the worker, charge the workspace entry budget only for the files staging copies there.
        var fits = await entryBudget.ValidateAsync(
            inspected.Value.Files.Where(file => PathImportFiles.CopiesIntoWorkspace(file, move, archives)).ToArray(), ct);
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
