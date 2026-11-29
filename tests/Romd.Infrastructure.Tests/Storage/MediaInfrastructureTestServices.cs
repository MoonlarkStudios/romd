using Microsoft.Extensions.Logging.Abstractions;
using System.Buffers.Binary;
using ErrorOr;
using Romd.Admin.Application.Hashing;
using NSubstitute;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Domain.Source.Rom;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Storage.Files;
using Romd.Application.Common.Content;
using Romd.Infrastructure.Realtime;
using Romd.Infrastructure.Storage;
using Romd.Persistence;
using Romd.Persistence.Repositories;
using Romd.Storage;

namespace Romd.Infrastructure.Tests.Storage;

internal static partial class MediaInfrastructureTestServices
{
    // Managed-only fixture composition is explicit about absent native assets and reference authority.
    internal static RomPreparationService ManagedPreparation(IHashingService hashing, Func<RvzVerifier> rvz,
        IRomDiscMediaReferenceStore references) => new(new RomPreparationAdapterRegistry(hashing, rvz,
            () => new RomOriginalMediaIdentifier(rvz()),
            () => throw new NotSupportedException("This managed fixture has no native DVD assets."),
            () => throw new NotSupportedException("This managed fixture has no native CD assets.")), new RomPs2DvdEligibilityResolver(references));

    /// <summary>The real import demand port over production kinds, without resident decoders or a media profile.</summary>
    internal static IMediaReconciliationImportDemand ImportDemand(RomdDbContext db, TimeProvider clock)
    {
        var media = RomMediaPolicyComposition.Create();
        var decision = new MediaReconciliationDecision(media.Kinds, media.Reconciliation, Substitute.For<IMediaHostCapabilities>(),
            Substitute.For<IMediaReconciliationMediaProfile>());
        return Romd.PostgreSql.TestSupport.MediaTestServices.CreateImportDemand(db, media.Kinds, decision, clock);
    }

    internal sealed class EmptyReferences : IRomDiscMediaReferenceStore
    {
        public Task<ErrorOr<IReadOnlyList<RomDiscMediaReferenceRecord>>> FindAsync(RomDiscMediaReferenceQuery query,
            int maximumResults, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();
            return Task.FromResult<ErrorOr<IReadOnlyList<RomDiscMediaReferenceRecord>>>(Array.Empty<RomDiscMediaReferenceRecord>());
        }
    }
    internal static byte[] ChdV5Prefix(uint unitBytes)
    {
        byte[] bytes = new byte[124];
        "MComprHD"u8.CopyTo(bytes);
        BinaryPrimitives.WriteUInt32BigEndian(bytes.AsSpan(8), 124);
        BinaryPrimitives.WriteUInt32BigEndian(bytes.AsSpan(12), 5);
        BinaryPrimitives.WriteUInt32BigEndian(bytes.AsSpan(60), unitBytes);
        return bytes;
    }
    internal static FileStorageService CreateFiles(RomdDbContext db, IContentAddressableStore cas, IUnitOfWork work,
        IFileMutationLock locks, TimeProvider clock) => new(cas, new FileRepository(db), work, locks,
            new AdminRealtimeOutbox(db, clock), NullLogger<FileStorageService>.Instance, clock);

    internal static async Task<StoreResult> StoreRawChdAsync(IContentAddressableStore cas, Stream bytes, CancellationToken ct)
    {
        await using var staged = await cas.StageRawAsync(bytes, ct: ct);
        return await staged.PublishAsync(ct);
    }

}
