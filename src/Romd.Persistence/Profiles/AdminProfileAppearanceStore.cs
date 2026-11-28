using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Profiles;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Profiles;
using Romd.Contracts.Management.Profiles;
using Romd.Persistence.ReferenceData;

namespace Romd.Persistence.Profiles;

public sealed class AdminProfileAppearanceStore(RomdDbContext db, IReadSnapshotTransactionFactory snapshots)
    : IAdminProfileAppearanceStore
{
    private const int MaximumOptionsPerKind = 128;

    public async Task<AdminProfileAppearance> GetCatalogAsync(CancellationToken ct)
    {
        await using var transaction = await snapshots.BeginAsync(ct);
        var rows = await db.ProfileAppearanceOptions.OrderBy(row => row.Id).ToListAsync(ct);
        var result = new AdminProfileAppearance(rows.Select(ProfileAppearanceReader.ToAdminOption).ToArray(),
            await GetDefaultsAsync(ct), ProfileAppearanceDefaultsData.StarterPacks);
        await transaction.CompleteAsync(ct);
        return result;
    }

    public async Task<AdminProfileOption?> GetOptionAsync(int id, CancellationToken ct)
    {
        var row = await db.ProfileAppearanceOptions.SingleOrDefaultAsync(option => option.Id == id, ct);
        return row is null ? null : ProfileAppearanceReader.ToAdminOption(row);
    }

    public async Task<ProfileAppearanceDefaults> GetDefaultsAsync(CancellationToken ct)
    {
        var defaults = await ProfileAppearanceReader.GetDefaultsAsync(db, ct);
        return new(defaults.Revision, await ProfileAppearanceReader.ReadLookAsync(
            db, ProfileAppearanceReader.Selection(defaults), ct));
    }

    public async Task<ErrorOr<IStagedProfileOption>> StageCreateAsync(NewProfileOption option, CancellationToken ct)
    {
        await ProfileAppearanceReader.AcquireCatalogLockAsync(db, exclusive: true, ct);
        if (await db.ProfileAppearanceOptions.CountAsync(row => row.Kind == option.Kind, ct) >= MaximumOptionsPerKind)
            return ProfileAppearanceErrors.CatalogFull();
        if (option.AssetHash is { } hash)
        {
            // Coordinate with expiry of staged assets before creating the durable reference.
            await ReferenceCatalogService.LockAsync(db, ct);
            if (!await db.ReferenceAssets.AnyAsync(row => row.Hash == hash &&
                (row.ContentType == "image/png" || row.ContentType == "image/webp"), ct))
                return ProfileAppearanceErrors.Invalid("assetHash", "Upload a PNG or WebP image before saving this option.");
        }

        var row = new ProfileOptionEntity
        {
            Kind = option.Kind,
            Name = option.Name,
            Color = option.Color,
            AssetHash = option.AssetHash,
            State = ProfileOptionState.Draft,
            Revision = Guid.NewGuid()
        };
        db.ProfileAppearanceOptions.Add(row);
        return new StagedProfileOption(db, row, db.Database.CurrentTransaction!.TransactionId);
    }

    public async Task<ErrorOr<AdminProfileOption>> StageStateAsync(int id, ProfileOptionState state,
        RevisionPrecondition precondition, CancellationToken ct)
    {
        await ProfileAppearanceReader.AcquireCatalogLockAsync(db, exclusive: true, ct);
        var row = await db.ProfileAppearanceOptions.AsTracking().SingleOrDefaultAsync(option => option.Id == id, ct);
        if (row is null)
            return ProfileAppearanceErrors.UnknownOption();
        if (!precondition.IsSatisfiedBy(row.Revision))
            return ProfileAppearanceErrors.Changed();
        if (row.State == state)
            return ProfileAppearanceReader.ToAdminOption(row);
        if (row.BuiltInKey is not null)
            return ProfileAppearanceErrors.BuiltInOption();

        if (state == ProfileOptionState.Retired)
        {
            var defaults = await ProfileAppearanceReader.GetDefaultsAsync(db, ct);
            if (id == defaults.AvatarId || id == defaults.AccentId || id == defaults.BackdropId)
                return ProfileAppearanceErrors.DefaultOption();
        }

        row.State = state;
        row.Revision = Guid.NewGuid();
        return ProfileAppearanceReader.ToAdminOption(row);
    }

    public async Task<ErrorOr<ProfileAppearanceDefaults>> StageDefaultsAsync(ProfileSelection selection,
        RevisionPrecondition precondition, CancellationToken ct)
    {
        await ProfileAppearanceReader.AcquireCatalogLockAsync(db, exclusive: true, ct);
        var defaults = await db.ProfileAppearanceDefaults.AsTracking().SingleAsync(ct);
        var look = await ProfileAppearanceReader.ValidateLookAsync(db, selection, existing: null, ct);
        if (look.IsError)
            return look.Errors;
        if (!precondition.IsSatisfiedBy(defaults.Revision))
            return ProfileAppearanceErrors.Changed();
        if (selection == ProfileAppearanceReader.Selection(defaults))
            return new ProfileAppearanceDefaults(defaults.Revision, look.Value);

        defaults.AvatarId = selection.AvatarId;
        defaults.AccentId = selection.AccentId;
        defaults.BackdropId = selection.BackdropId;
        defaults.Revision = Guid.NewGuid();
        return new ProfileAppearanceDefaults(defaults.Revision, look.Value);
    }

    private sealed class StagedProfileOption(RomdDbContext db, ProfileOptionEntity row, Guid transactionId)
        : IStagedProfileOption
    {
        public AdminProfileOption ReadAfterFlush()
        {
            if (db.Database.CurrentTransaction?.TransactionId != transactionId || row.Id <= 0)
                throw new InvalidOperationException("The profile option must be flushed in its staging transaction.");
            return ProfileAppearanceReader.ToAdminOption(row);
        }
    }
}
