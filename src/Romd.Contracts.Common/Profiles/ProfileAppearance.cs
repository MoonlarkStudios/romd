using System.ComponentModel.DataAnnotations;

namespace Romd.Contracts.Common.Profiles;

public enum ProfileOptionKind { Avatar, Accent, Backdrop }

public sealed record ProfileAppearanceOption(string Id, ProfileOptionKind Kind, string Name,
    string? BuiltInKey, string? Color, string? AssetHash);

public sealed record ProfileAppearanceLook(ProfileAppearanceOption Avatar, ProfileAppearanceOption Accent,
    ProfileAppearanceOption Backdrop);

public sealed record ProfileAppearanceSelection(
    [property: Required] string AvatarId,
    [property: Required] string AccentId,
    [property: Required] string BackdropId);

public sealed record ProfileStarterPack(string Name, ProfileAppearanceSelection Look);

public sealed record ProfileAppearanceCatalog(IReadOnlyList<ProfileAppearanceOption> Options,
    IReadOnlyList<ProfileStarterPack> StarterPacks);
