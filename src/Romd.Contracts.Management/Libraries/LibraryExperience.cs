using Romd.Contracts.Common.Artwork;
using Romd.Contracts.Common.ReferenceCatalog;

namespace Romd.Contracts.Management.Libraries;

public sealed record LibraryAttachment(
    string CollectionId, string Name, string? Description, string? CoverUrl,
    int SortOrder, bool IsFeatured, int VisibleCount, int TotalCount, int LibraryCount, bool IsInherited = false, bool IsSmart = false);

public sealed record LibraryAttachmentRequest(string CollectionId, bool IsFeatured, bool ConfirmSmart = false);
public sealed record SetLibraryAttachmentsRequest(IReadOnlyList<LibraryAttachmentRequest> Collections);

public sealed record LibraryPreviewTitle(string Id, string Name, string PlatformName, string? CoverUrl)
{
    public SystemSummary? System { get; init; }
    public DateOnly? ReleaseDate { get; init; }
    public IReadOnlyList<ResolvedArtwork> Artwork { get; init; } = [];
    public bool IsPublished { get; init; }
    public bool IsTracked { get; init; }
    public bool? IsSelected { get; init; }
    public bool IsEligible { get; init; }
    public bool IsOwned { get; init; }
    public bool IsPlayable { get; init; }
    public string? Reason { get; init; }
    public int AttachedCollectionCount { get; init; }
}

public sealed record CollectionLibraryPlacement(string LibraryId, string Name, bool IsFeatured)
{
    public bool HasShelf { get; init; }
    public bool PublishedShelf { get; init; }
    public bool PublishedFeatured { get; init; }
    public bool Direct { get; init; }
    public IReadOnlyList<string> BundleNames { get; init; } = [];
    public int LiveVisibleCount { get; init; }
    public bool PendingChanges { get; init; }
}
