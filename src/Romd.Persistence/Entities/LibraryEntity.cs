using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Romd.Domain.Identity;
using Romd.Domain.Libraries;
using Romd.Persistence.Configuration;

namespace Romd.Persistence.Entities;

public sealed class LibraryEntity : EntityBase, IEditableEntity
{
    public List<LibraryDependencyEntity> Dependencies { get; set; } = [];
    public List<LibraryBundleEntity> Bundles { get; set; } = [];
    public List<LibraryCollectionSourceEntity> SelectionSources { get; set; } = [];
    public int? SourceLibraryId { get; set; }
    public int[] HiddenInheritedCollectionIds { get; set; } = [];
    public bool HasCustomShelfOrder { get; set; }
    public string Name { get; set; } = null!;
    public string ConfigurationJson { get; set; } = "{}";
    public string? PublishedExceptionsJson { get; set; }
    public string ConfigurationState { get; set; } = LibraryConfigurationState.Valid.ToString();
    public string? ConfigurationError { get; set; }
    public bool IsDefault { get; set; }
    public bool NeedsMaterialization { get; set; }
    public bool HasUnclaimedMaterializationUpdates { get; set; }
    public long MaterializationGeneration { get; set; }
    public Guid MaterializationRevision { get; set; } = Guid.NewGuid();
    public DateTimeOffset? LastMaterializedAt { get; set; }
    public int ItemCount { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid CreatedByUserId { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedByUserId { get; set; }

    public static void Configure(EntityTypeBuilder<LibraryEntity> builder)
    {
        builder.ConfigureEntity("Libraries");

        builder.HasOne<LibraryEntity>().WithMany().HasForeignKey(l => l.SourceLibraryId)
            .OnDelete(DeleteBehavior.Restrict);
        builder.ToTable(table => table.HasCheckConstraint(
            "CK_Libraries_DistinctSource", "\"SourceLibraryId\" <> \"Id\""));
        builder.Property(l => l.HiddenInheritedCollectionIds).HasDefaultValueSql("'{}'::integer[]");
        builder.Property(l => l.HasCustomShelfOrder).HasDefaultValue(false);

        builder.Property(l => l.Name)
            .IsRequired()
            .HasMaxLength(200);

        builder.HasIndex(l => l.Name)
            .IsUnique();

        builder.Property(l => l.IsDefault)
            .HasDefaultValue(false);

        builder.HasIndex(l => l.IsDefault)
            .IsUnique()
            .HasFilter("\"IsDefault\"")
            .HasDatabaseName("IX_Libraries_IsDefault_Unique");

        builder.Property(l => l.ConfigurationJson)
            .IsRequired()
            .HasColumnType("TEXT");

        builder.Property(l => l.PublishedExceptionsJson).HasColumnType("jsonb");

        builder.Property(l => l.ConfigurationState)
            .IsRequired()
            .HasMaxLength(50)
            .HasDefaultValue(LibraryConfigurationState.Valid.ToString());

        builder.Property(l => l.ConfigurationError)
            .HasMaxLength(2000);

        builder.HasIndex(l => l.ConfigurationState);
        builder.HasIndex(l => l.NeedsMaterialization);

        builder.Property(l => l.MaterializationRevision)
            .HasDefaultValueSql("gen_random_uuid()");

        builder.Property(l => l.HasUnclaimedMaterializationUpdates)
            .HasDefaultValue(false);

        builder.Property(l => l.MaterializationGeneration)
            .HasDefaultValue(0L);

        builder.ToTable(table => table.HasCheckConstraint(
            "CK_Libraries_MaterializationGeneration",
            "\"MaterializationGeneration\" >= 0"));
    }

    public Library ToDomain()
    {
        var parsed = DeserializeConfig(ConfigurationJson, ConfigurationState, ConfigurationError);
        if (parsed.State == LibraryConfigurationState.Valid && parsed.Configuration.SourceLibraryId != SourceLibraryId)
            parsed = new(LibraryConfiguration.InvalidFailClosedSentinel, LibraryConfigurationState.Invalid,
                "The source library does not match the saved library configuration.");
        var configuration = parsed.Configuration;
        if (parsed.State == LibraryConfigurationState.Valid && (SelectionSources.Count > 0 || Bundles.Count > 0))
        {
            int[] Ids(LibraryInputRole role) => SelectionSources.Where(s => s.Role == (int)role).Select(s => s.CollectionId).ToArray();
            configuration = configuration with
            {
                Bundles = Bundles.Select(link => new LibraryBundleInput(link.BundleId, link.Bundle.Name, link.Bundle.Revision,
                    link.Bundle.Members.Select(m => m.CollectionId).ToArray())
                { SkippedCollectionIds = link.SkippedCollectionIds }).ToArray(),
                SourceCollectionIds = Ids(LibraryInputRole.Include),
                RequiredCollectionIds = Ids(LibraryInputRole.Require),
                ExcludedCollectionIds = Ids(LibraryInputRole.Exclude)
            };
            if ((SelectionSources.Any(s => !Enum.IsDefined((LibraryInputRole)s.Role))
                    ? "Unknown collection selection role."
                    : LibraryConfigurationValidator.Validate(configuration)) is { } error)
            {
                configuration = LibraryConfiguration.InvalidFailClosedSentinel;
                parsed = new(configuration, LibraryConfigurationState.Invalid, error);
            }
        }
        return Library.RehydrateWithMaterializationGeneration(
            Id,
            Name,
            configuration,
            parsed.State,
            parsed.Error,
            IsDefault,
            NeedsMaterialization,
            LastMaterializedAt,
            ItemCount,
            CreatedAt,
            UpdatedAt,
            MaterializationGeneration,
            MaterializationRevision,
            // Only bootstrap creates libraries as the system actor. Renames and edits retain this origin.
            isStarter: CreatedByUserId == SystemActor.UserId);
    }

    public static LibraryEntity FromDomain(Library domain)
    {
        return new LibraryEntity
        {
            Id = domain.Id,
            Name = domain.Name,
            SourceLibraryId = domain.Configuration.SourceLibraryId,
            Bundles = domain.Configuration.Bundles.Select(b =>
                new LibraryBundleEntity { LibraryId = domain.Id, BundleId = b.BundleId, SkippedCollectionIds = b.SkippedCollectionIds.ToArray() }).ToList(),
            SelectionSources = domain.Configuration.DirectCollections().Select(id =>
                new LibraryCollectionSourceEntity
                {
                    LibraryId = domain.Id,
                    CollectionId = id,
                    Role = (int)(domain.Configuration.RequiredCollectionIds.Contains(id) ? LibraryInputRole.Require :
                        domain.Configuration.ExcludedCollectionIds.Contains(id) ? LibraryInputRole.Exclude : LibraryInputRole.Include)
                }).ToList(),
            Dependencies = domain.Configuration.LibraryInputs.Select(i =>
                new LibraryDependencyEntity { LibraryId = domain.Id, SourceId = i.LibraryId, Mode = i.Mode }).ToList(),
            ConfigurationJson = JsonSerializer.Serialize(domain.Configuration),
            ConfigurationState = domain.ConfigurationState.ToString(),
            ConfigurationError = domain.ConfigurationError,
            IsDefault = domain.IsDefault,
            NeedsMaterialization = domain.NeedsMaterialization,
            MaterializationGeneration = domain.MaterializationGeneration,
            MaterializationRevision = domain.MaterializationRevision,
            LastMaterializedAt = domain.LastMaterializedAt,
            ItemCount = domain.ItemCount,
            CreatedAt = domain.CreatedAt,
            UpdatedAt = domain.UpdatedAt
        };
    }

    internal static LibraryConfiguration DeserializeConfig(string json)
    {
        return DeserializeConfig(json, LibraryConfigurationState.Valid.ToString(), null).Configuration;
    }

    internal static LibraryConfigurationReadResult DeserializeConfig(
        string json,
        string configurationState,
        string? configurationError)
    {
        try
        {
            var persistedState = Enum.TryParse<LibraryConfigurationState>(configurationState, out var state)
                ? state
                : LibraryConfigurationState.Invalid;

            if (persistedState != LibraryConfigurationState.Valid)
            {
                return new LibraryConfigurationReadResult(
                    LibraryConfiguration.InvalidFailClosedSentinel,
                    persistedState,
                    configurationError ?? "Library configuration is not valid.");
            }

            var configuration = JsonSerializer.Deserialize<LibraryConfiguration>(json);
            if (configuration is null)
                return Invalid("Library configuration JSON did not contain a configuration.");

            var validationError = LibraryConfigurationValidator.Validate(configuration);
            return validationError is not null
                ? Invalid(validationError)
                : new LibraryConfigurationReadResult(configuration, LibraryConfigurationState.Valid, null);
        }
        catch (Exception ex) when (ex is JsonException or NotSupportedException)
        {
            return Invalid(ex.Message);
        }

        static LibraryConfigurationReadResult Invalid(string error) =>
            new(LibraryConfiguration.InvalidFailClosedSentinel, LibraryConfigurationState.Invalid, error);
    }

    internal sealed record LibraryConfigurationReadResult(
        LibraryConfiguration Configuration,
        LibraryConfigurationState State,
        string? Error);
}
