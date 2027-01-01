using System.Text.Json;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using OpenIddict.Abstractions;
using Romd.Admin.Application.Users;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Security;
using Romd.Domain.Identity;
using Romd.Domain.Libraries;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Identity;

public sealed class UserLibraryAccessStore(RomdDbContext db, IAccountSessions sessions, IAuditContext audit,
    IOpenIddictTokenManager tokens) : IUserLibraryAccessStore
{
    public async Task<ErrorOr<LibraryAccessSnapshot>> ReadAsync(Guid userId, bool forUpdate, CancellationToken ct)
    {
        if (forUpdate)
        {
            await AccountAccessGuard.LockAsync(db, ct);
            await VfsConnectionStore.LockUserAsync(db, userId, ct);
        }

        var user = await db.Users.AsNoTracking().Where(row => row.Id == userId && row.Id != SystemActor.UserId)
            .Select(row => new { row.Email, row.ConcurrencyStamp, row.LibraryId }).SingleOrDefaultAsync(ct);
        if (user is null)
            return UserErrors.NotFound();

        var libraries = await db.Libraries.AsNoTracking().Where(library => library.Id == user.LibraryId ||
            db.AdditionalLibraryMemberships.Any(row => row.UserId == userId && row.LibraryId == library.Id)).ToListAsync(ct);
        var grants = libraries.Select(library => new LibraryGrant(library.Id, library.Name,
            LibraryEntity.DeserializeConfig(library.ConfigurationJson, library.ConfigurationState, library.ConfigurationError).State
                != LibraryConfigurationState.Valid ? "InvalidRules" :
            library.NeedsMaterialization && library.LastMaterializedAt is null ? "NeedsPublication" : "Available")).ToArray();
        return new LibraryAccessSnapshot(userId, user.Email ?? "", user.ConcurrencyStamp, user.LibraryId, grants);
    }

    public async Task<ErrorOr<Success>> StageAsync(LibraryAccessSnapshot before, int[] grants,
        int? startingId, DateTimeOffset now, CancellationToken ct)
    {
        var userId = before.UserId;
        var oldStamp = await db.Users.Where(row => row.Id == userId).Select(row => row.SecurityStamp).SingleAsync(ct);
        var stamp = Guid.NewGuid().ToString();
        var version = Guid.NewGuid().ToString();
        var changed = await db.Users.Where(row => row.Id == userId && row.ConcurrencyStamp == before.ConcurrencyStamp)
            .ExecuteUpdateAsync(update => update.SetProperty(row => row.LibraryId, startingId)
                .SetProperty(row => row.UpdatedAt, now).SetProperty(row => row.SecurityStamp, stamp)
                .SetProperty(row => row.ConcurrencyStamp, version), ct);
        if (changed != 1)
            return LibraryAccessSnapshot.Changed();

        var previous = before.Grants.Select(grant => grant.Id).ToArray();
        var secondary = grants.Where(id => id != startingId).ToArray();
        await db.AdditionalLibraryMemberships.Where(row => row.UserId == userId && !secondary.Contains(row.LibraryId))
            .ExecuteDeleteAsync(ct);
        foreach (var id in secondary.Except(previous.Where(id => id != before.StartingId)))
            db.AdditionalLibraryMemberships.Add(new() { UserId = userId, LibraryId = id });

        // Preserve only valid credentials on retained grants. A new grant must never revive an old mount.
        var retained = previous.Intersect(grants).ToArray();
        var connections = db.VfsConnections.Where(row => row.UserId == userId && row.RevokedAt == null);
        await connections.Where(row => row.LibraryId == null || !retained.Contains(row.LibraryId.Value))
            .ExecuteUpdateAsync(update => update.SetProperty(row => row.RevokedAt, now), ct);
        await connections.Where(row => row.AccountStamp == oldStamp)
            .ExecuteUpdateAsync(update => update.SetProperty(row => row.AccountStamp, stamp), ct);

        await sessions.RevokeAsync(userId, null, null, audit.ActorId, "Account access changed", ct);
        await tokens.RevokeBySubjectAsync(userId.ToString(), ct);
        db.AdminAuditEvents.Add(new()
        {
            ActorId = audit.ActorId,
            OccurredAt = now,
            TargetType = "User",
            TargetId = userId.ToString(),
            Action = "Library access changed",
            Changes = JsonSerializer.Serialize(new
            {
                Libraries = new { Before = previous.Order().Select(IdCoder.Encode), After = grants.Order().Select(IdCoder.Encode) },
                StartingLibrary = new { Before = Encode(before.StartingId), After = Encode(startingId) }
            })
        });
        return Result.Success;
    }

    private static string? Encode(int? id) => id is { } value ? IdCoder.Encode(value) : null;
}
