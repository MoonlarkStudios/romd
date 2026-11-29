using ErrorOr;
using Romd.Application.Common.Ids;
using Romd.Contracts.Common.Profiles;

namespace Romd.Application.Common.Profiles;

public readonly record struct ProfileSelection(int AvatarId, int AccentId, int BackdropId)
{
    public static ErrorOr<ProfileSelection> Parse(ProfileAppearanceSelection selection)
    {
        List<Error> errors = [];
        int avatar = Decode(selection.AvatarId, "avatarId", errors);
        int accent = Decode(selection.AccentId, "accentId", errors);
        int backdrop = Decode(selection.BackdropId, "backdropId", errors);
        return errors.Count > 0 ? errors : new ProfileSelection(avatar, accent, backdrop);
    }

    public ProfileAppearanceSelection ToContract() => new(new Sqid(AvatarId).ToString(),
        new Sqid(AccentId).ToString(), new Sqid(BackdropId).ToString());

    private static int Decode(string? value, string field, List<Error> errors)
    {
        if (Sqid.TryParse(value, null, out var id) && id.Value > 0)
            return id.Value;

        errors.Add(ProfileAppearanceErrors.Invalid(field, "Choose an option from the profile catalog."));
        return 0;
    }
}

public static class ProfileAppearanceErrors
{
    public static Error Invalid(string field, string message) =>
        Error.Validation("ProfileAppearance.Invalid", message, new Dictionary<string, object> { ["field"] = field });

    public static Error Changed() =>
        Error.Custom(412, "ProfileAppearance.PreconditionFailed", "This appearance changed. Reload it before saving again.");

    public static Error UnknownOption() =>
        Error.NotFound("ProfileAppearance.OptionNotFound", "No profile option has this ID.");

    public static Error CatalogFull() =>
        Error.Conflict("ProfileAppearance.CatalogFull", "This catalog already has the maximum number of options of this kind.");

    public static Error DefaultOption() =>
        Error.Conflict("ProfileAppearance.DefaultOption", "Choose a different server default before retiring this option.");

    public static Error BuiltInOption() =>
        Error.Conflict("ProfileAppearance.BuiltInOption", "Built-in profile options stay available.");
}
