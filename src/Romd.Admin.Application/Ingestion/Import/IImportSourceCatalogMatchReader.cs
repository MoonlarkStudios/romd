using Romd.Domain.Hashing;

namespace Romd.Admin.Application.Ingestion.Import;

/// <summary>Checks current catalog admission for a batch of unchanged source outcomes.</summary>
public interface IImportSourceCatalogMatchReader
{
    /// <summary>Matches live title or BIOS authority using the rules for ordinary ROM admission.</summary>
    Task<IReadOnlySet<Sha1>> ReadIdentifiedAsync(IReadOnlyCollection<Sha1> hashes, CancellationToken ct);
}
