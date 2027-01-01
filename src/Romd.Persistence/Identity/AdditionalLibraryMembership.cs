namespace Romd.Persistence.Identity;

/// <summary>A secondary grant. The existing account assignment remains the starting library.</summary>
public sealed class AdditionalLibraryMembership
{
    public Guid UserId { get; init; }
    public int LibraryId { get; init; }
}
