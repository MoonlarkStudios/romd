using ErrorOr;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Validation;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Bundles;

namespace Romd.Admin.Application.Bundles;

public sealed record BundleChange(int? BundleId, string Name, int[] CollectionIds)
{
    public static ErrorOr<BundleChange> Read(int? id, string? name, IReadOnlyList<string>? keys)
    {
        if (string.IsNullOrWhiteSpace(name) || name.Trim().Length > 200)
            return FieldErrors.Validation("Bundles.InvalidName", "Choose a bundle name up to 200 characters.", "name");
        if (keys is null or { Count: 0 or > 500 })
            return BundleErrors.InvalidMembers();

        var ids = new HashSet<int>();
        foreach (var key in keys)
            if (!IdCoder.TryDecode(key, out int collectionId) || !ids.Add(collectionId))
                return BundleErrors.InvalidMembers();
        return new BundleChange(id, name.Trim(), ids.Order().ToArray());
    }
}

public static class BundleErrors
{
    public static Error InvalidMembers() => FieldErrors.Validation("Bundles.InvalidMembers",
        "Choose 1 to 500 different collections.", "collectionIds");
    public static Error NotFound() => Error.NotFound("Bundles.NotFound", "Bundle not found.");
    public static Error InUse() => Error.Conflict("Bundles.InUse", "Remove the bundle from each library before deleting it.");
    public static Error Changed() => Error.Conflict("Bundles.Changed",
        "The bundle, its collections or its libraries changed. Review the changes again.");
    public static Error Stale() => Error.Custom(412, "Bundles.PreconditionFailed", "The bundle changed. Reload it before editing.");
}

public sealed record BundlePlan(BundlePreview Preview, int[] LinkedLibraries);

public interface IBundlePlanner
{
    Task<ErrorOr<BundlePlan>> PlanBundleAsync(BundleChange change, Guid actorId, CancellationToken ct);
}

public interface IStagedBundle
{
    int ReadIdAfterFlush();
}

public interface IBundleRepository
{
    Task<ErrorOr<Page<BundleSummary>>> ListAsync(string? query, string? cursor, int limit, CancellationToken ct);
    Task<ErrorOr<BundleDetail>> GetAsync(int id, CancellationToken ct);
    Task<ErrorOr<Success>> LockAsync(int? id, int[] proposed, RevisionPrecondition? condition, CancellationToken ct);
    Task<IStagedBundle> SaveStagedAsync(BundleChange change, DateTimeOffset now, Guid actorId, CancellationToken ct);
    Task InvalidateStagedAsync(int[] libraries, bool removals, DateTimeOffset now, CancellationToken ct);
    Task<ErrorOr<Deleted>> DeleteStagedAsync(int id, CancellationToken ct);
}
