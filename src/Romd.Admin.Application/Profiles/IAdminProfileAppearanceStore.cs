using ErrorOr;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Profiles;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Management.Profiles;

namespace Romd.Admin.Application.Profiles;

public sealed record NewProfileOption(ProfileOptionKind Kind, string Name, string? Color, string? AssetHash);

public interface IAdminProfileAppearanceStore
{
    Task<AdminProfileAppearance> GetCatalogAsync(CancellationToken ct);
    Task<AdminProfileOption?> GetOptionAsync(int id, CancellationToken ct);
    Task<ProfileAppearanceDefaults> GetDefaultsAsync(CancellationToken ct);
    Task<ErrorOr<IStagedProfileOption>> StageCreateAsync(NewProfileOption option, CancellationToken ct);
    Task<ErrorOr<AdminProfileOption>> StageStateAsync(int id, ProfileOptionState state,
        RevisionPrecondition precondition, CancellationToken ct);
    Task<ErrorOr<ProfileAppearanceDefaults>> StageDefaultsAsync(ProfileSelection selection,
        RevisionPrecondition precondition, CancellationToken ct);
}

public interface IStagedProfileOption
{
    AdminProfileOption ReadAfterFlush();
}
