namespace Romd.Contracts.Management.Users;

public enum LibraryAccessAction { Add, Remove, SetStarting }

public sealed record ChangeLibraryAccessRequest(
    [property: System.Text.Json.Serialization.JsonRequired] LibraryAccessAction Action,
    string LibraryId,
    string? ReplacementLibraryId = null);

public sealed record UserLibraryMembership(string LibraryId, string Name, bool IsStarting, string State);

public sealed record UserLibraryAccess(
    Guid UserId, string Email, IReadOnlyList<UserLibraryMembership> Memberships, string Revision);
