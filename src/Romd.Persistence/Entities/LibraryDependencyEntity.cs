using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Romd.Domain.Libraries;

namespace Romd.Persistence.Entities;

/// <summary>Reverse lookup and referential integrity for the builder's library inputs.</summary>
public sealed class LibraryDependencyEntity
{
    public int LibraryId { get; set; }
    public int SourceId { get; set; }
    public LibrarySourceMode Mode { get; set; }

    public static void Configure(EntityTypeBuilder<LibraryDependencyEntity> builder)
    {
        builder.ToTable("LibraryDependencies", table => table.HasCheckConstraint(
            "CK_LibraryDependencies_Distinct", "\"LibraryId\" <> \"SourceId\""));
        builder.HasKey(x => new { x.LibraryId, x.SourceId, x.Mode });
        builder.HasIndex(x => new { x.SourceId, x.Mode, x.LibraryId });
        builder.HasOne<LibraryEntity>().WithMany(x => x.Dependencies).HasForeignKey(x => x.LibraryId)
            .OnDelete(DeleteBehavior.Cascade);
        builder.HasOne<LibraryEntity>().WithMany().HasForeignKey(x => x.SourceId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}
