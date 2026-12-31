using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Romd.Persistence.Configuration;

namespace Romd.Persistence.Entities;

public sealed class BundleEntity : EntityBase, IEditableEntity
{
    public string Name { get; set; } = null!;
    public Guid Revision { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid CreatedByUserId { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedByUserId { get; set; }
    public List<BundleCollectionEntity> Members { get; set; } = [];
    public List<LibraryBundleEntity> Libraries { get; set; } = [];

    public static void Configure(EntityTypeBuilder<BundleEntity> builder)
    {
        builder.ConfigureEntity("Bundles");
        builder.ToTable("Bundles", table => table.HasCheckConstraint("CK_Bundles_Name", "btrim(\"Name\") <> ''"));
        builder.Property(b => b.Name).IsRequired().HasMaxLength(200);
        builder.HasIndex(b => new { b.Name, b.Id });
        builder.Property(b => b.Revision).HasDefaultValueSql("gen_random_uuid()").IsConcurrencyToken();
    }
}

public sealed class BundleCollectionEntity
{
    public int BundleId { get; set; }
    public int CollectionId { get; set; }
    public BundleEntity Bundle { get; set; } = null!;
    public CollectionEntity Collection { get; set; } = null!;

    public static void Configure(EntityTypeBuilder<BundleCollectionEntity> builder)
    {
        builder.ToTable("BundleCollections");
        builder.HasKey(x => new { x.BundleId, x.CollectionId });
        builder.HasIndex(x => new { x.CollectionId, x.BundleId });
        builder.HasOne(x => x.Bundle).WithMany(b => b.Members).HasForeignKey(x => x.BundleId)
            .OnDelete(DeleteBehavior.Cascade);
        builder.HasOne(x => x.Collection).WithMany().HasForeignKey(x => x.CollectionId)
            .OnDelete(DeleteBehavior.Restrict).HasConstraintName("FK_BundleCollections_Collection");
    }
}

public sealed class LibraryBundleEntity
{
    public int[] SkippedCollectionIds { get; set; } = [];
    public int LibraryId { get; set; }
    public int BundleId { get; set; }
    public LibraryEntity Library { get; set; } = null!;
    public BundleEntity Bundle { get; set; } = null!;

    public static void Configure(EntityTypeBuilder<LibraryBundleEntity> builder)
    {
        builder.ToTable("LibraryBundles");
        builder.Property(x => x.SkippedCollectionIds).HasDefaultValueSql("ARRAY[]::integer[]");
        builder.HasKey(x => new { x.LibraryId, x.BundleId });
        builder.HasIndex(x => new { x.BundleId, x.LibraryId });
        builder.HasOne(x => x.Library).WithMany(l => l.Bundles).HasForeignKey(x => x.LibraryId)
            .OnDelete(DeleteBehavior.Cascade);
        builder.HasOne(x => x.Bundle).WithMany(b => b.Libraries).HasForeignKey(x => x.BundleId)
            .OnDelete(DeleteBehavior.Restrict).HasConstraintName("FK_LibraryBundles_Bundle");
    }
}

/// <summary>Read-only union for impact and invalidation. Direct links and bundle paths stay distinct when editing.</summary>
public sealed class EffectiveLibraryCollectionSourceEntity
{
    public int LibraryId { get; init; }
    public int CollectionId { get; init; }
    public int Role { get; init; }

    public static void Configure(EntityTypeBuilder<EffectiveLibraryCollectionSourceEntity> builder) =>
        builder.HasNoKey().ToView("EffectiveLibraryCollectionSources", "romd");
}
