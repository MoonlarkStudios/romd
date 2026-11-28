using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Romd.Application.Common.Profiles;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Management.Profiles;
using Romd.Persistence.Entities;
using Romd.Persistence.Identity;

namespace Romd.Persistence.Profiles;

internal sealed class ProfileOptionEntity
{
    public int Id { get; set; }
    public ProfileOptionKind Kind { get; set; }
    public string Name { get; set; } = null!;
    public string? BuiltInKey { get; set; }
    public string? Color { get; set; }
    public string? AssetHash { get; set; }
    public ProfileOptionState State { get; set; }
    public Guid Revision { get; set; }

    public static void Configure(EntityTypeBuilder<ProfileOptionEntity> entity)
    {
        entity.ToTable("ProfileAppearanceOptions", table =>
        {
            table.HasCheckConstraint("CK_ProfileAppearanceOptions_State",
                """ "State" IN ('Draft', 'Published', 'Retired') AND ("BuiltInKey" IS NULL OR "State" = 'Published') """);
            table.HasCheckConstraint("CK_ProfileAppearanceOptions_Content", """
                ("Kind" = 'Accent' AND "Color" IS NOT NULL AND "Color" ~ '^#[0-9A-F]{6}$' AND "AssetHash" IS NULL)
                OR ("Kind" IN ('Avatar', 'Backdrop') AND "Color" IS NULL
                    AND (("AssetHash" IS NULL) <> ("BuiltInKey" IS NULL)))
                """);
        });
        entity.HasKey(row => row.Id);
        entity.Property(row => row.Id).HasIdentityOptions(startValue: 1000);
        entity.Property(row => row.Kind).HasConversion<string>().HasMaxLength(16);
        entity.Property(row => row.State).HasConversion<string>().HasMaxLength(16);
        entity.Property(row => row.Name).HasMaxLength(48);
        entity.Property(row => row.Color).HasMaxLength(7);
        entity.Property(row => row.AssetHash).HasMaxLength(64);
        entity.Property(row => row.BuiltInKey).HasMaxLength(32);
        entity.HasIndex(row => new { row.Kind, row.BuiltInKey }).IsUnique();
        entity.HasOne<ReferenceAssetEntity>().WithMany().HasForeignKey(row => row.AssetHash)
            .OnDelete(DeleteBehavior.Restrict);
        entity.HasData(ProfileAppearanceDefaultsData.Options);
    }
}

internal sealed class ConsumerProfileEntity
{
    public Guid UserId { get; set; }
    public int AvatarId { get; set; }
    public int AccentId { get; set; }
    public int BackdropId { get; set; }
    public Guid Revision { get; set; }

    public static void Configure(EntityTypeBuilder<ConsumerProfileEntity> entity)
    {
        entity.ToTable("ConsumerProfiles");
        entity.HasKey(row => row.UserId);
        entity.HasOne<RomdUser>().WithOne().HasForeignKey<ConsumerProfileEntity>(row => row.UserId)
            .OnDelete(DeleteBehavior.Cascade);
        entity.HasOne<ProfileOptionEntity>().WithMany().HasForeignKey(row => row.AvatarId).OnDelete(DeleteBehavior.Restrict);
        entity.HasOne<ProfileOptionEntity>().WithMany().HasForeignKey(row => row.AccentId).OnDelete(DeleteBehavior.Restrict);
        entity.HasOne<ProfileOptionEntity>().WithMany().HasForeignKey(row => row.BackdropId).OnDelete(DeleteBehavior.Restrict);
    }
}

internal sealed class ProfileDefaultsEntity
{
    public int Id { get; set; }
    public int AvatarId { get; set; }
    public int AccentId { get; set; }
    public int BackdropId { get; set; }
    public Guid Revision { get; set; }

    public static void Configure(EntityTypeBuilder<ProfileDefaultsEntity> entity)
    {
        entity.ToTable("ProfileAppearanceDefaults", table =>
            table.HasCheckConstraint("CK_ProfileAppearanceDefaults_Singleton", """ "Id" = 1 """));
        entity.HasKey(row => row.Id);
        entity.Property(row => row.Id).ValueGeneratedNever();
        entity.HasOne<ProfileOptionEntity>().WithMany().HasForeignKey(row => row.AvatarId).OnDelete(DeleteBehavior.Restrict);
        entity.HasOne<ProfileOptionEntity>().WithMany().HasForeignKey(row => row.AccentId).OnDelete(DeleteBehavior.Restrict);
        entity.HasOne<ProfileOptionEntity>().WithMany().HasForeignKey(row => row.BackdropId).OnDelete(DeleteBehavior.Restrict);
        entity.HasData(new ProfileDefaultsEntity
        {
            Id = 1,
            AvatarId = 101,
            AccentId = 201,
            BackdropId = 301,
            Revision = new Guid("c46e2c64-edfe-41ae-9887-8b0dddfda9c8")
        });
    }
}

internal static class ProfileAppearanceDefaultsData
{
    internal static ProfileOptionEntity[] Options =>
    [
        Option(101, ProfileOptionKind.Avatar, "Otter", "otter"),
        Option(102, ProfileOptionKind.Avatar, "Pilot", "pilot"),
        Option(103, ProfileOptionKind.Avatar, "Pocket", "pocket"),
        Option(104, ProfileOptionKind.Avatar, "Ghost", "ghost"),
        Option(105, ProfileOptionKind.Avatar, "Cabinet", "cabinet"),
        Option(106, ProfileOptionKind.Avatar, "Joystick", "joystick"),
        Option(107, ProfileOptionKind.Avatar, "Token", "token"),
        Option(108, ProfileOptionKind.Avatar, "Cartridge", "cartridge"),
        Option(109, ProfileOptionKind.Avatar, "Mini", "mini"),
        Option(110, ProfileOptionKind.Avatar, "Moon", "moon"),
        Option(111, ProfileOptionKind.Avatar, "UFO", "ufo"),
        Option(112, ProfileOptionKind.Avatar, "Robot", "robot"),
        Option(201, ProfileOptionKind.Accent, "Mint", "mint", "#88C9B9"),
        Option(202, ProfileOptionKind.Accent, "Amber", "amber", "#E6C074"),
        Option(203, ProfileOptionKind.Accent, "Violet", "violet", "#AAA2CC"),
        Option(204, ProfileOptionKind.Accent, "Rose", "rose", "#F09A90"),
        Option(205, ProfileOptionKind.Accent, "Sky", "sky", "#86B6C5"),
        Option(206, ProfileOptionKind.Accent, "Lime", "lime", "#BDD078"),
        Option(207, ProfileOptionKind.Accent, "Coral", "coral", "#EF9871"),
        Option(208, ProfileOptionKind.Accent, "Pearl", "pearl", "#DACED8"),
        Option(301, ProfileOptionKind.Backdrop, "Marquee", "marquee"),
        Option(302, ProfileOptionKind.Backdrop, "Starfield", "stars"),
        Option(303, ProfileOptionKind.Backdrop, "Cartridge", "cartridge"),
        Option(304, ProfileOptionKind.Backdrop, "Dot Matrix", "dot-matrix"),
        Option(305, ProfileOptionKind.Backdrop, "Grid", "grid"),
        Option(306, ProfileOptionKind.Backdrop, "Afterglow", "afterglow")
    ];

    internal static IReadOnlyList<ProfileStarterPack> StarterPacks { get; } = Array.AsReadOnly(new[]
    {
        new ProfileStarterPack("Arcade Cabinet", new ProfileSelection(105, 202, 301).ToContract()),
        new ProfileStarterPack("Pocket Classics", new ProfileSelection(103, 206, 304).ToContract()),
        new ProfileStarterPack("Midnight Arcade", new ProfileSelection(104, 203, 302).ToContract())
    });

    private static ProfileOptionEntity Option(int id, ProfileOptionKind kind, string name, string key, string? color = null) =>
        new()
        {
            Id = id,
            Kind = kind,
            Name = name,
            BuiltInKey = key,
            Color = color,
            State = ProfileOptionState.Published,
            Revision = new Guid(id, 0, 0, new byte[8])
        };
}
