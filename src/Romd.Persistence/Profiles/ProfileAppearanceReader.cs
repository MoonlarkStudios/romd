using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Profiles;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Management.Profiles;

namespace Romd.Persistence.Profiles;

internal static class ProfileAppearanceReader
{
    // Writers take the exclusive catalog lock. Concurrent account saves share it so a selected
    // option cannot retire between validation and commit.
    private const int CatalogLock = 82419104;

    internal static Task AcquireCatalogLockAsync(RomdDbContext db, bool exclusive, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Profile appearance writes require an open transaction.");
        return exclusive
            ? db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock({CatalogLock}::bigint)", ct)
            : db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock_shared({CatalogLock}::bigint)", ct);
    }

    internal static ProfileAppearanceOption ToOption(ProfileOptionEntity row) =>
        new(new Sqid(row.Id).ToString(), row.Kind, row.Name, row.BuiltInKey, row.Color, row.AssetHash);

    internal static AdminProfileOption ToAdminOption(ProfileOptionEntity row) =>
        new(ToOption(row), row.State, row.Revision);

    internal static ProfileSelection Selection(ProfileDefaultsEntity row) => new(row.AvatarId, row.AccentId, row.BackdropId);
    internal static ProfileSelection Selection(ConsumerProfileEntity row) => new(row.AvatarId, row.AccentId, row.BackdropId);

    internal static Task<ProfileDefaultsEntity> GetDefaultsAsync(RomdDbContext db, CancellationToken ct) =>
        db.ProfileAppearanceDefaults.SingleAsync(ct);

    internal static async Task<ProfileAppearanceLook> ReadLookAsync(RomdDbContext db, ProfileSelection selection,
        CancellationToken ct)
    {
        var options = await ReadSelectedOptionsAsync(db, selection, ct);
        return Look(options, selection);
    }

    internal static async Task<ErrorOr<ProfileAppearanceLook>> ValidateLookAsync(RomdDbContext db,
        ProfileSelection selection, ProfileSelection? existing, CancellationToken ct)
    {
        var options = await ReadSelectedOptionsAsync(db, selection, ct);
        List<Error> errors = [];
        CheckOption(options, selection.AvatarId, existing?.AvatarId, ProfileOptionKind.Avatar, "avatarId", errors);
        CheckOption(options, selection.AccentId, existing?.AccentId, ProfileOptionKind.Accent, "accentId", errors);
        CheckOption(options, selection.BackdropId, existing?.BackdropId, ProfileOptionKind.Backdrop, "backdropId", errors);
        return errors.Count > 0 ? errors : Look(options, selection);
    }

    private static Task<Dictionary<int, ProfileOptionEntity>> ReadSelectedOptionsAsync(RomdDbContext db,
        ProfileSelection selection, CancellationToken ct) =>
        db.ProfileAppearanceOptions
            .Where(row => row.Id == selection.AvatarId || row.Id == selection.AccentId || row.Id == selection.BackdropId)
            .ToDictionaryAsync(row => row.Id, ct);

    private static ProfileAppearanceLook Look(IReadOnlyDictionary<int, ProfileOptionEntity> options,
        ProfileSelection selection) =>
        new(ToOption(options[selection.AvatarId]), ToOption(options[selection.AccentId]), ToOption(options[selection.BackdropId]));

    private static void CheckOption(IReadOnlyDictionary<int, ProfileOptionEntity> options, int id, int? existing,
        ProfileOptionKind kind, string field, List<Error> errors)
    {
        if (!options.TryGetValue(id, out var option) || option.Kind != kind ||
            (option.State != ProfileOptionState.Published && !(option.State == ProfileOptionState.Retired && id == existing)))
            errors.Add(ProfileAppearanceErrors.Invalid(field, $"Choose an available {kind.ToString().ToLowerInvariant()}."));
    }
}
