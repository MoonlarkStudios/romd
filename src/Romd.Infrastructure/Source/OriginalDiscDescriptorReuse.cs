using System.Security.Cryptography;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Rom;
using Romd.Domain.Catalog;
using Romd.Domain.Hashing;
using Romd.Domain.Jobs;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Storage;

namespace Romd.Infrastructure.Source;

/// <summary>Reuses a complete pending descriptor only while this copy import proves all of its siblings unchanged.</summary>
internal sealed class OriginalDiscDescriptorReuse(IOriginalDiscDescriptorRepository descriptors,
    IRomCatalogMatchReader catalog, IRomRepository roms, IJobItemRepository outcomes, IUnitOfWork unitOfWork,
    RomPreparationAdapterRegistry preparation, TimeProvider clock)
{
    internal async Task<JobItem?> TryAsync(string path, Stream stream, SourceFileFence source, UploadItemContext item, CancellationToken ct)
    {
        if (source.Staged.SizeBytes is < 1 or > OriginalCueDescriptor.MaximumBytes ||
            PathImportFiles.ReadCacheIdentity(path, clock) != source.Staged)
            return null;

        byte[] bytes = new byte[(int)source.Staged.SizeBytes];
        await stream.ReadExactlyAsync(bytes, ct);
        if (!source.ReadExactStagedIdentity ||
            preparation.Detect(bytes, Path.GetFileName(path)) is not IdentityPreparationAdapter)
            return null;

        string entryPoint = item.RelativePath.Replace(Path.DirectorySeparatorChar, '/');
        var parsed = OriginalCueDescriptor.Parse(bytes, entryPoint);
        if (parsed.Issue is not null)
            return null;

        var sha1 = Sha1.FromSpan(SHA1.HashData(bytes));
        var sha256 = Sha256.FromSpan(SHA256.HashData(bytes));
        await using var transaction = await unitOfWork.BeginTransactionAsync(ct);
        var prior = await outcomes.FindOutcomeAsync(item.JobId, JobItemKind.Rom, item.RelativePath, ct);
        if (prior is not null)
            return prior;
        if (!await descriptors.CanReuseStagedAsync(item.JobId, item.RelativePath, entryPoint, sha256, bytes.Length, parsed.Dependencies, ct) ||
            (await catalog.ReadIdentifiedAsync([sha1], ct)).Contains(sha1) ||
            await roms.ExistsBySha1Async(sha1, ct))
            return null;

        var outcome = JobItem.ForRom(item.JobId, item.RelativePath, bytes.Length, RomIngestOutcome.Deduplicated,
            null, [], null, null, createdAt: clock.GetUtcNow(), archiveOnly: true,
            reason: JobItemReason.DiscDescriptorKept).WithUploadIdentity();
        await outcomes.AddStagedAsync(outcome, ct);
        try
        {
            await transaction.CommitAsync(ct);
        }
        catch (Exception error) when (error is not (OperationCanceledException or JobExecutionOwnershipLostException))
        {
            throw new UploadOutcomeUncertainException("The unchanged descriptor outcome was not acknowledged.", error);
        }
        return outcome;
    }
}
