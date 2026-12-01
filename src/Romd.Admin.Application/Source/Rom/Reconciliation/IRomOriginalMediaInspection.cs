using ErrorOr;
using Romd.Domain.Source.Rom;

namespace Romd.Admin.Application.Source.Rom.Reconciliation;

/// <summary>Independently observes retained original bytes. Encoded inputs use the retained-media verifier instead.</summary>
public interface IRomOriginalMediaInspection
{
    /// <summary>
    /// A null-layout observation of the identity prescreen when the retained object's leading bytes prove that no supervised probe can
    /// observe a layout and the whole object then matches its retained size and SHA-256, read once without media capacity, staging or a
    /// child. Null keeps the supervised <see cref="AcquireAsync"/> path, including when the object cannot be read or differs from its
    /// retained identity. The observation matches the one import preparation records for the same content.
    /// </summary>
    Task<RomLogicalInspection?> PrescreenAsync(MediaReconciliationInput.Logical source, CancellationToken ct = default);
    Task<ErrorOr<IRomOriginalMediaInspectionLease>> AcquireAsync(Guid jobId, MediaReconciliationInput.Logical source,
        RomDecoderIdentity.Managed decoder, CancellationToken ct = default);
}
public interface IRomOriginalMediaInspectionLease : IAsyncDisposable
{
    bool ProcessTreeStopped { get; }
    Task<ErrorOr<RomMediaVerificationMeasurement.Whole>> InspectAsync(CancellationToken ct = default);
    Task<ErrorOr<Success>> ReleaseProcessingAsync(CancellationToken ct = default);
}
