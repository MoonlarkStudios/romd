using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Romd.Persistence.Entities;

// Keep the original acknowledgement even after a collection or the actor is deleted.
public sealed class SelectionReceiptEntity
{
    public Guid RequestId { get; init; }
    public Guid ActorId { get; init; }
    public required string Intent { get; init; }
    public required string Revision { get; init; }
    public int PickedCount { get; init; }
    public string? SourceCollectionId { get; init; }

    public static void Configure(EntityTypeBuilder<SelectionReceiptEntity> builder)
    {
        builder.ToTable("SelectionReceipts");
        builder.HasKey(r => r.RequestId);
        builder.Property(r => r.RequestId).ValueGeneratedNever();
    }
}
