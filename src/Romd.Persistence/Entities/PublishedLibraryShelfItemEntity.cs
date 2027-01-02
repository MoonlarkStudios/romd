using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Romd.Persistence.Entities;

public sealed class PublishedLibraryShelfItemEntity
{
    public int LibraryId { get; set; }
    public int CollectionId { get; set; }
    public int TitleId { get; set; }
    public int SortOrder { get; set; }

    public static void Configure(EntityTypeBuilder<PublishedLibraryShelfItemEntity> builder)
    {
        builder.ToTable("PublishedLibraryShelfItems");
        builder.HasKey(x => new { x.LibraryId, x.CollectionId, x.TitleId });
        builder.HasIndex(x => new { x.LibraryId, x.CollectionId, x.SortOrder, x.TitleId });
        builder.HasIndex(x => new { x.TitleId, x.LibraryId });
        builder.HasOne<PublishedLibraryShelfEntity>().WithMany()
            .HasForeignKey(x => new { x.LibraryId, x.CollectionId }).OnDelete(DeleteBehavior.Cascade);
        builder.HasOne<TitleEntity>().WithMany().HasForeignKey(x => x.TitleId).OnDelete(DeleteBehavior.Cascade);
    }
}
