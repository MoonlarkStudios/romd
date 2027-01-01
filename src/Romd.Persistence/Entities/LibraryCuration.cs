using Microsoft.EntityFrameworkCore;
using Romd.Persistence.Identity;

namespace Romd.Persistence.Entities;

public sealed class LibraryViewEntity
{
    public int Id { get; set; }
    public Guid UserId { get; set; }
    public int LibraryId { get; set; }
    public required string Name { get; set; }
    public required string Definition { get; set; }
    public required string Revision { get; set; }
}

// A single short-lived working selection per administrator. A switch never merges audiences.
public sealed class LiveSelectionEntity
{
    public Guid UserId { get; set; }
    public int LibraryId { get; set; }
    public required string Generation { get; set; }
    public required string Definition { get; set; }
    public required string Revision { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
}

public sealed class LiveSelectionItem
{
    public Guid UserId { get; set; }
    public int TitleId { get; set; }
    public int Position { get; set; }
    public bool Excluded { get; set; }
}

internal static class LibraryCuration
{
    public static void Configure(ModelBuilder model)
    {
        var views = model.Entity<LibraryViewEntity>();
        views.HasIndex(v => new { v.UserId, v.LibraryId, v.Id });
        views.HasOne<RomdUser>().WithMany().HasForeignKey(v => v.UserId).OnDelete(DeleteBehavior.Cascade);
        views.HasOne<LibraryEntity>().WithMany().HasForeignKey(v => v.LibraryId).OnDelete(DeleteBehavior.Cascade);
        views.Property(v => v.Name).HasMaxLength(80);
        views.Property(v => v.Definition).HasColumnType("jsonb");

        var selections = model.Entity<LiveSelectionEntity>();
        selections.HasKey(s => s.UserId);
        selections.HasOne<RomdUser>().WithMany().HasForeignKey(s => s.UserId).OnDelete(DeleteBehavior.Cascade);
        selections.HasOne<LibraryEntity>().WithMany().HasForeignKey(s => s.LibraryId).OnDelete(DeleteBehavior.Cascade);
        selections.Property(s => s.Definition).HasColumnType("jsonb");
        selections.HasIndex(s => s.ExpiresAt);

        // A removed title must invalidate review, never silently shrink the frozen set.
        var items = model.Entity<LiveSelectionItem>();
        items.HasKey(i => new { i.UserId, i.TitleId });
        items.HasIndex(i => new { i.UserId, i.Position }).IsUnique();
        items.HasOne<LiveSelectionEntity>().WithMany().HasForeignKey(i => i.UserId).OnDelete(DeleteBehavior.Cascade);
    }
}
