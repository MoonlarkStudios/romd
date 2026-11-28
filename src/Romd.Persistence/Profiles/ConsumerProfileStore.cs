using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Profiles;
using Romd.Consumer.Application.Profiles;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Consumer.Account;
using Romd.Contracts.Management.Profiles;

namespace Romd.Persistence.Profiles;

public sealed class ConsumerProfileStore(RomdDbContext db) : IConsumerProfileStore
{
    public async Task<ConsumerProfile> GetAsync(Guid userId, CancellationToken ct)
    {
        var current = await FindAsync(userId, ct);
        if (current is not null)
            return new(current.Revision, true, await ProfileAppearanceReader.ReadLookAsync(
                db, ProfileAppearanceReader.Selection(current), ct));

        var defaults = await ProfileAppearanceReader.GetDefaultsAsync(db, ct);
        return new(defaults.Revision, false, await ProfileAppearanceReader.ReadLookAsync(
            db, ProfileAppearanceReader.Selection(defaults), ct));
    }

    public async Task<ProfileAppearanceCatalog> GetCatalogAsync(CancellationToken ct)
    {
        var options = await db.ProfileAppearanceOptions
            .Where(row => row.State == ProfileOptionState.Published)
            .OrderBy(row => row.Id)
            .ToListAsync(ct);
        return new(options.Select(ProfileAppearanceReader.ToOption).ToArray(), ProfileAppearanceDefaultsData.StarterPacks);
    }

    public async Task<ErrorOr<ConsumerProfile>> StageSaveAsync(Guid userId, ProfileSelection selection,
        RevisionPrecondition precondition, CancellationToken ct)
    {
        await ProfileAppearanceReader.AcquireCatalogLockAsync(db, exclusive: false, ct);
        var current = await FindAsync(userId, ct);
        var currentRevision = current?.Revision ?? (await ProfileAppearanceReader.GetDefaultsAsync(db, ct)).Revision;
        var look = await ProfileAppearanceReader.ValidateLookAsync(db, selection,
            current is null ? null : ProfileAppearanceReader.Selection(current), ct);
        if (look.IsError)
            return look.Errors;
        if (!precondition.IsSatisfiedBy(currentRevision))
            return ProfileAppearanceErrors.Changed();

        if (current is not null && ProfileAppearanceReader.Selection(current) == selection)
            return new ConsumerProfile(currentRevision, true, look.Value);

        var nextRevision = Guid.NewGuid();
        var response = new ConsumerProfile(nextRevision, true, look.Value);
        int changed = await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."ConsumerProfiles" ("UserId", "AvatarId", "AccentId", "BackdropId", "Revision")
                VALUES ({userId}, {selection.AvatarId}, {selection.AccentId}, {selection.BackdropId}, {nextRevision})
            ON CONFLICT ("UserId") DO UPDATE SET
                "AvatarId" = EXCLUDED."AvatarId", "AccentId" = EXCLUDED."AccentId",
                "BackdropId" = EXCLUDED."BackdropId", "Revision" = EXCLUDED."Revision"
            WHERE "ConsumerProfiles"."Revision" = {currentRevision}
            """, ct);
        if (changed != 1)
            return ProfileAppearanceErrors.Changed();

        return response;
    }

    private Task<ConsumerProfileEntity?> FindAsync(Guid id, CancellationToken ct) =>
        db.ConsumerProfiles.SingleOrDefaultAsync(row => row.UserId == id, ct);
}
