using Romd.Admin.Application.Common.Persistence;
using Romd.Domain.Libraries;

namespace Romd.Admin.Application.Libraries;

/// <summary>Prepares and activates a materialization job's projection, leaving its outcome and commit to the caller.</summary>
public interface ILibraryPublicationTransactionFactory
{
    Task<(ITransaction Transaction, bool Activated)> BeginPublicationAsync(Guid jobId, int libraryId,
        MaterializedLibraryProjection projection, int itemCount, Guid materializationToken, CancellationToken ct = default);
}
