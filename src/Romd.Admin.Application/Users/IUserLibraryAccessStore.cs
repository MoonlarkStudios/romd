using ErrorOr;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Pagination;
using Romd.Contracts.Management.Users;

namespace Romd.Admin.Application.Users;

public sealed record LibraryGrant(int Id, string Name, string State);

public sealed record LibraryAccessSnapshot(
    Guid UserId, string Email, string? ConcurrencyStamp, int? StartingId,
    IReadOnlyList<LibraryGrant> Grants)
{
    public UserLibraryAccess ToResponse()
    {
        var memberships = Grants.OrderByDescending(row => row.Id == StartingId).ThenBy(row => row.Id)
            .Select(row => new UserLibraryMembership(IdCoder.Encode(row.Id), row.Name, row.Id == StartingId, row.State)).ToArray();
        var revision = KeysetCursor.Fingerprint("admin.user.library-access", UserId, ConcurrencyStamp, Email, memberships);
        return new(UserId, Email, memberships, revision);
    }

    public static Error Changed() =>
        Error.Custom(412, "Users.PreconditionFailed", "Library access changed. Review the current memberships before saving.");
}

public interface IUserLibraryAccessStore
{
    Task<ErrorOr<LibraryAccessSnapshot>> ReadAsync(Guid userId, bool forUpdate, CancellationToken ct);
    Task<ErrorOr<Success>> StageAsync(LibraryAccessSnapshot before, int[] grants, int? startingId,
        DateTimeOffset now, CancellationToken ct);
}
