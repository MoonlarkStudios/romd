using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Romd.Domain.Hashing;

namespace Romd.Persistence.Entities;

/// <summary>
///     The version of one path-import source file that the worker last ingested completely. Every
///     fingerprint column is required: a file without a full fingerprint is never recorded.
///     <see cref="Inode" /> holds the unsigned inode number's bits. <see cref="JobId" /> names the import
///     that wrote the row and is not a foreign key, so the entry outlives its job.
/// </summary>
internal sealed class ImportSourceEntryEntity
{
    public Sha256 PathKey { get; set; }
    public string RelativePath { get; set; } = null!;
    public long SizeBytes { get; set; }
    public long LastWriteTicks { get; set; }
    public long Inode { get; set; }
    public long ChangeTimeNanoseconds { get; set; }

    /// <summary>
    ///     How many ROMs the file produced. Deleting a ROM removes its <see cref="ImportSourceEntryRomEntity" />
    ///     row, so fewer rows than this count means a recorded ROM is gone.
    /// </summary>
    public int RomCount { get; set; }

    public bool TrackingApplied { get; set; }
    public Guid JobId { get; set; }

    internal static void Configure(EntityTypeBuilder<ImportSourceEntryEntity> builder)
    {
        builder.ToTable("ImportSourceEntries", table =>
            table.HasCheckConstraint("CK_ImportSourceEntries_RomCount", "\"RomCount\" > 0"));
        builder.HasKey(row => row.PathKey);
        builder.Property(row => row.PathKey).ValueGeneratedNever();
    }
}

/// <summary>A ROM a source file produced. It has no reference to <c>Files</c>, so stored content is retained as before.</summary>
internal sealed class ImportSourceEntryRomEntity
{
    public Sha256 PathKey { get; set; }
    public int RomId { get; set; }

    internal static void Configure(EntityTypeBuilder<ImportSourceEntryRomEntity> builder)
    {
        builder.ToTable("ImportSourceEntryRoms");
        builder.HasKey(row => new { row.PathKey, row.RomId });
        // Deleting a ROM cascades here by ROM ID.
        builder.HasIndex(row => row.RomId);
        builder.HasOne<ImportSourceEntryEntity>().WithMany().HasForeignKey(row => row.PathKey).OnDelete(DeleteBehavior.Cascade);
        builder.HasOne<RomFileEntity>().WithMany().HasForeignKey(row => row.RomId).OnDelete(DeleteBehavior.Cascade);
    }
}
