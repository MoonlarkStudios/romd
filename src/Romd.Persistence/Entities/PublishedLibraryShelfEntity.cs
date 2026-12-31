using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Romd.Persistence.Entities;

// CollectionId remains the public shelf identity, even when an editor removes
// the last placement and deletes the shared collection before publishing.
public sealed class PublishedLibraryShelfEntity
{
    public int LibraryId { get; set; }
    public int CollectionId { get; set; }
    public string Name { get; set; } = null!;
    public string? Description { get; set; }
    public int? CoverMediaId { get; set; }
    public int? PlatformId { get; set; }
    public int SortOrder { get; set; }
    public bool IsFeatured { get; set; }
    public int TotalCount { get; set; }

    public static void Configure(EntityTypeBuilder<PublishedLibraryShelfEntity> builder)
    {
        builder.ToTable("PublishedLibraryShelves");
        builder.HasKey(x => new { x.LibraryId, x.CollectionId });
        builder.Property(x => x.Name).HasMaxLength(200);
        builder.Property(x => x.Description).HasMaxLength(2000);
        builder.HasOne<LibraryEntity>().WithMany().HasForeignKey(x => x.LibraryId).OnDelete(DeleteBehavior.Cascade);
        builder.HasOne<PlatformEntity>().WithMany().HasForeignKey(x => x.PlatformId).OnDelete(DeleteBehavior.SetNull);
        builder.HasOne<TitleMediaEntity>().WithMany().HasForeignKey(x => x.CoverMediaId).OnDelete(DeleteBehavior.SetNull);
    }
}
