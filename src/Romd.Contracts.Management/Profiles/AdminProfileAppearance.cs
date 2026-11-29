using System.ComponentModel.DataAnnotations;
using Romd.Contracts.Common.Profiles;

namespace Romd.Contracts.Management.Profiles;

public enum ProfileOptionState { Draft, Published, Retired }

public sealed record AdminProfileOption(ProfileAppearanceOption Option, ProfileOptionState State, Guid Revision);

public sealed record ProfileAppearanceDefaults(Guid Revision, ProfileAppearanceLook Look);

public sealed record AdminProfileAppearance(IReadOnlyList<AdminProfileOption> Options,
    ProfileAppearanceDefaults Defaults, IReadOnlyList<ProfileStarterPack> StarterPacks);

public sealed record CreateProfileOptionRequest(
    [property: Required] ProfileOptionKind? Kind,
    [property: Required, StringLength(48)] string Name,
    string? Color = null,
    string? AssetHash = null);

public sealed record UpdateProfileOptionRequest([property: Required] ProfileOptionState? State);
