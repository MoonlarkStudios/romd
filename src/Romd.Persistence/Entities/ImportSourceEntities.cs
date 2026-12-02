using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Romd.Domain.Hashing;

namespace Romd.Persistence.Entities;

/// <summary>
///     The version of one path-import source file that the worker last ingested completely. Every
///     fingerprint column is required: a file without a full fingerprint is never recorded.
///     <see cref="Device" /> and <see cref="Inode" /> hold the unsigned filesystem identifiers' bits.
///     <see cref="JobId" /> names the import that wrote the row without a foreign key, so the entry outlives its job.
/// </summary>
internal sealed class ImportSourceEntryEntity
{
    public Sha256 PathKey { get; set; }
    public string RelativePath { get; set; } = null!;
    public long SizeBytes { get; set; }
    public long LastWriteTicks { get; set; }
    public long Device { get; set; }
    public long Inode { get; set; }
    public long ChangeTimeNanoseconds { get; set; }

    /// <summary>
    ///     How many members the file produced. Deleting a ROM removes its
    ///     <see cref="ImportSourceEntryRomEntity" /> rows, so fewer rows than this count means a recorded ROM
    ///     is gone.
    /// </summary>
    public int MemberCount { get; set; }

    public bool TrackingApplied { get; set; }

    /// <summary>Titles covered by ordinary intake of this exact loose source. Null means unproven.</summary>
    public int[]? TrackingTitleIds { get; set; }

    /// <summary>Retained representation and catalog proof for a compound loose CD source.</summary>
    public string? CdProof { get; set; }

    public Guid JobId { get; set; }

    internal static void Configure(EntityTypeBuilder<ImportSourceEntryEntity> builder)
    {
        builder.ToTable("ImportSourceEntries", table =>
            table.HasCheckConstraint("CK_ImportSourceEntries_MemberCount", "\"MemberCount\" > 0"));
        builder.HasKey(row => row.PathKey);
        builder.Property(row => row.PathKey).ValueGeneratedNever();
        builder.Property(row => row.CdProof).HasColumnType("jsonb");
    }
}

/// <summary>
///     The ROM one member of a source file produced. <see cref="MemberPath" /> is empty for a loose file and
///     names the extracted file for an archive or a logical BIN for a loose CD CHD. <see cref="MemberIndex" /> is the member's position among the
///     source's members in ordinal path order; it keys the row because a member path can be longer than a
///     b-tree entry allows. The row has no reference to <c>Files</c>, so stored content is retained as before.
/// </summary>
internal sealed class ImportSourceEntryRomEntity
{
    public Sha256 PathKey { get; set; }
    public int MemberIndex { get; set; }
    public string MemberPath { get; set; } = null!;
    public int RomId { get; set; }

    internal static void Configure(EntityTypeBuilder<ImportSourceEntryRomEntity> builder)
    {
        builder.ToTable("ImportSourceEntryRoms");
        builder.HasKey(row => new { row.PathKey, row.MemberIndex });
        // Deleting a ROM cascades here by ROM ID.
        builder.HasIndex(row => row.RomId);
        builder.HasOne<ImportSourceEntryEntity>().WithMany().HasForeignKey(row => row.PathKey).OnDelete(DeleteBehavior.Cascade);
        builder.HasOne<RomFileEntity>().WithMany().HasForeignKey(row => row.RomId).OnDelete(DeleteBehavior.Cascade);
    }
}

/// <summary>Worker-only proof committed with the successful upload outcome, even when its acknowledgement is lost.</summary>
internal sealed class ImportSourceCdReceiptEntity
{
    public Guid JobItemId { get; set; }
    public Sha256 SourceWitness { get; set; }
    public string CdSource { get; set; } = null!;

    internal static void Configure(EntityTypeBuilder<ImportSourceCdReceiptEntity> builder)
    {
        builder.ToTable("ImportSourceCdReceipts");
        builder.HasKey(row => row.JobItemId);
        builder.Property(row => row.JobItemId).ValueGeneratedNever();
        builder.Property(row => row.CdSource).HasColumnType("jsonb");
        builder.HasOne<JobItemEntity>().WithOne().HasForeignKey<ImportSourceCdReceiptEntity>(row => row.JobItemId)
            .OnDelete(DeleteBehavior.Cascade);
    }
}

/// <summary>One unpromoted proof per exact source and tracking mode, independent of job history.</summary>
internal sealed class ImportSourceCdRecoveryEntity
{
    public Sha256 SourceWitness { get; set; }
    public bool ArchiveOnly { get; set; }
    public Guid JobId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public string CdSource { get; set; } = null!;

    internal static void Configure(EntityTypeBuilder<ImportSourceCdRecoveryEntity> builder)
    {
        builder.ToTable("ImportSourceCdRecoveries");
        builder.HasKey(row => new { row.SourceWitness, row.ArchiveOnly });
        builder.Property(row => row.CdSource).HasColumnType("jsonb");
    }
}
