using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Romd.Persistence.Entities;

/// <summary>A saved selection input. A shelf row alone never confers access.</summary>
public sealed class LibraryCollectionSourceEntity
{
    public int LibraryId { get; set; }
    public int Role { get; set; }
    public int CollectionId { get; set; }

    public static void Configure(EntityTypeBuilder<LibraryCollectionSourceEntity> builder)
    {
        builder.ToTable("LibraryCollectionSources");
        builder.HasKey(x => new { x.LibraryId, x.CollectionId });
        builder.HasIndex(x => new { x.CollectionId, x.LibraryId });
        builder.HasOne<LibraryEntity>().WithMany(x => x.SelectionSources).HasForeignKey(x => x.LibraryId)
            .OnDelete(DeleteBehavior.Cascade);
        builder.HasOne<CollectionEntity>().WithMany().HasForeignKey(x => x.CollectionId)
            .OnDelete(DeleteBehavior.Restrict).HasConstraintName("FK_LibraryCollectionSources_Collection");
    }
}
