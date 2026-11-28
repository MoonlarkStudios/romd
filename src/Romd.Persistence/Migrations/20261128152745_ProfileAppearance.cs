using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

#pragma warning disable CA1814 // Prefer jagged arrays over multidimensional

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class ProfileAppearance : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ProfileAppearanceOptions",
                schema: "romd",
                columns: table => new
                {
                    Id = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:IdentitySequenceOptions", "'1000', '1', '', '', 'False', '1'")
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    Kind = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    Name = table.Column<string>(type: "character varying(48)", maxLength: 48, nullable: false),
                    BuiltInKey = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: true),
                    Color = table.Column<string>(type: "character varying(7)", maxLength: 7, nullable: true),
                    AssetHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    State = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    Revision = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProfileAppearanceOptions", x => x.Id);
                    table.CheckConstraint("CK_ProfileAppearanceOptions_Content", "(\"Kind\" = 'Accent' AND \"Color\" IS NOT NULL AND \"Color\" ~ '^#[0-9A-F]{6}$' AND \"AssetHash\" IS NULL)\nOR (\"Kind\" IN ('Avatar', 'Backdrop') AND \"Color\" IS NULL\n    AND ((\"AssetHash\" IS NULL) <> (\"BuiltInKey\" IS NULL)))");
                    table.CheckConstraint("CK_ProfileAppearanceOptions_State", " \"State\" IN ('Draft', 'Published', 'Retired') AND (\"BuiltInKey\" IS NULL OR \"State\" = 'Published') ");
                    table.ForeignKey(
                        name: "FK_ProfileAppearanceOptions_ReferenceAssets_AssetHash",
                        column: x => x.AssetHash,
                        principalSchema: "romd",
                        principalTable: "ReferenceAssets",
                        principalColumn: "Hash",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "ConsumerProfiles",
                schema: "romd",
                columns: table => new
                {
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    AvatarId = table.Column<int>(type: "integer", nullable: false),
                    AccentId = table.Column<int>(type: "integer", nullable: false),
                    BackdropId = table.Column<int>(type: "integer", nullable: false),
                    Revision = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ConsumerProfiles", x => x.UserId);
                    table.ForeignKey(
                        name: "FK_ConsumerProfiles_AspNetUsers_UserId",
                        column: x => x.UserId,
                        principalSchema: "romd",
                        principalTable: "AspNetUsers",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ConsumerProfiles_ProfileAppearanceOptions_AccentId",
                        column: x => x.AccentId,
                        principalSchema: "romd",
                        principalTable: "ProfileAppearanceOptions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ConsumerProfiles_ProfileAppearanceOptions_AvatarId",
                        column: x => x.AvatarId,
                        principalSchema: "romd",
                        principalTable: "ProfileAppearanceOptions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ConsumerProfiles_ProfileAppearanceOptions_BackdropId",
                        column: x => x.BackdropId,
                        principalSchema: "romd",
                        principalTable: "ProfileAppearanceOptions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "ProfileAppearanceDefaults",
                schema: "romd",
                columns: table => new
                {
                    Id = table.Column<int>(type: "integer", nullable: false),
                    AvatarId = table.Column<int>(type: "integer", nullable: false),
                    AccentId = table.Column<int>(type: "integer", nullable: false),
                    BackdropId = table.Column<int>(type: "integer", nullable: false),
                    Revision = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProfileAppearanceDefaults", x => x.Id);
                    table.CheckConstraint("CK_ProfileAppearanceDefaults_Singleton", " \"Id\" = 1 ");
                    table.ForeignKey(
                        name: "FK_ProfileAppearanceDefaults_ProfileAppearanceOptions_AccentId",
                        column: x => x.AccentId,
                        principalSchema: "romd",
                        principalTable: "ProfileAppearanceOptions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ProfileAppearanceDefaults_ProfileAppearanceOptions_AvatarId",
                        column: x => x.AvatarId,
                        principalSchema: "romd",
                        principalTable: "ProfileAppearanceOptions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ProfileAppearanceDefaults_ProfileAppearanceOptions_Backdrop~",
                        column: x => x.BackdropId,
                        principalSchema: "romd",
                        principalTable: "ProfileAppearanceOptions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.InsertData(
                schema: "romd",
                table: "ProfileAppearanceOptions",
                columns: new[] { "Id", "AssetHash", "BuiltInKey", "Color", "Kind", "Name", "Revision", "State" },
                values: new object[,]
                {
                    { 101, null, "otter", null, "Avatar", "Otter", new Guid("00000065-0000-0000-0000-000000000000"), "Published" },
                    { 102, null, "pilot", null, "Avatar", "Pilot", new Guid("00000066-0000-0000-0000-000000000000"), "Published" },
                    { 103, null, "pocket", null, "Avatar", "Pocket", new Guid("00000067-0000-0000-0000-000000000000"), "Published" },
                    { 104, null, "ghost", null, "Avatar", "Ghost", new Guid("00000068-0000-0000-0000-000000000000"), "Published" },
                    { 105, null, "cabinet", null, "Avatar", "Cabinet", new Guid("00000069-0000-0000-0000-000000000000"), "Published" },
                    { 106, null, "joystick", null, "Avatar", "Joystick", new Guid("0000006a-0000-0000-0000-000000000000"), "Published" },
                    { 107, null, "token", null, "Avatar", "Token", new Guid("0000006b-0000-0000-0000-000000000000"), "Published" },
                    { 108, null, "cartridge", null, "Avatar", "Cartridge", new Guid("0000006c-0000-0000-0000-000000000000"), "Published" },
                    { 109, null, "mini", null, "Avatar", "Mini", new Guid("0000006d-0000-0000-0000-000000000000"), "Published" },
                    { 110, null, "moon", null, "Avatar", "Moon", new Guid("0000006e-0000-0000-0000-000000000000"), "Published" },
                    { 111, null, "ufo", null, "Avatar", "UFO", new Guid("0000006f-0000-0000-0000-000000000000"), "Published" },
                    { 112, null, "robot", null, "Avatar", "Robot", new Guid("00000070-0000-0000-0000-000000000000"), "Published" },
                    { 201, null, "mint", "#88C9B9", "Accent", "Mint", new Guid("000000c9-0000-0000-0000-000000000000"), "Published" },
                    { 202, null, "amber", "#E6C074", "Accent", "Amber", new Guid("000000ca-0000-0000-0000-000000000000"), "Published" },
                    { 203, null, "violet", "#AAA2CC", "Accent", "Violet", new Guid("000000cb-0000-0000-0000-000000000000"), "Published" },
                    { 204, null, "rose", "#F09A90", "Accent", "Rose", new Guid("000000cc-0000-0000-0000-000000000000"), "Published" },
                    { 205, null, "sky", "#86B6C5", "Accent", "Sky", new Guid("000000cd-0000-0000-0000-000000000000"), "Published" },
                    { 206, null, "lime", "#BDD078", "Accent", "Lime", new Guid("000000ce-0000-0000-0000-000000000000"), "Published" },
                    { 207, null, "coral", "#EF9871", "Accent", "Coral", new Guid("000000cf-0000-0000-0000-000000000000"), "Published" },
                    { 208, null, "pearl", "#DACED8", "Accent", "Pearl", new Guid("000000d0-0000-0000-0000-000000000000"), "Published" },
                    { 301, null, "marquee", null, "Backdrop", "Marquee", new Guid("0000012d-0000-0000-0000-000000000000"), "Published" },
                    { 302, null, "stars", null, "Backdrop", "Starfield", new Guid("0000012e-0000-0000-0000-000000000000"), "Published" },
                    { 303, null, "cartridge", null, "Backdrop", "Cartridge", new Guid("0000012f-0000-0000-0000-000000000000"), "Published" },
                    { 304, null, "dot-matrix", null, "Backdrop", "Dot Matrix", new Guid("00000130-0000-0000-0000-000000000000"), "Published" },
                    { 305, null, "grid", null, "Backdrop", "Grid", new Guid("00000131-0000-0000-0000-000000000000"), "Published" },
                    { 306, null, "afterglow", null, "Backdrop", "Afterglow", new Guid("00000132-0000-0000-0000-000000000000"), "Published" }
                });

            migrationBuilder.InsertData(
                schema: "romd",
                table: "ProfileAppearanceDefaults",
                columns: new[] { "Id", "AccentId", "AvatarId", "BackdropId", "Revision" },
                values: new object[] { 1, 201, 101, 301, new Guid("c46e2c64-edfe-41ae-9887-8b0dddfda9c8") });

            migrationBuilder.CreateIndex(
                name: "IX_ConsumerProfiles_AccentId",
                schema: "romd",
                table: "ConsumerProfiles",
                column: "AccentId");

            migrationBuilder.CreateIndex(
                name: "IX_ConsumerProfiles_AvatarId",
                schema: "romd",
                table: "ConsumerProfiles",
                column: "AvatarId");

            migrationBuilder.CreateIndex(
                name: "IX_ConsumerProfiles_BackdropId",
                schema: "romd",
                table: "ConsumerProfiles",
                column: "BackdropId");

            migrationBuilder.CreateIndex(
                name: "IX_ProfileAppearanceDefaults_AccentId",
                schema: "romd",
                table: "ProfileAppearanceDefaults",
                column: "AccentId");

            migrationBuilder.CreateIndex(
                name: "IX_ProfileAppearanceDefaults_AvatarId",
                schema: "romd",
                table: "ProfileAppearanceDefaults",
                column: "AvatarId");

            migrationBuilder.CreateIndex(
                name: "IX_ProfileAppearanceDefaults_BackdropId",
                schema: "romd",
                table: "ProfileAppearanceDefaults",
                column: "BackdropId");

            migrationBuilder.CreateIndex(
                name: "IX_ProfileAppearanceOptions_AssetHash",
                schema: "romd",
                table: "ProfileAppearanceOptions",
                column: "AssetHash");

            migrationBuilder.CreateIndex(
                name: "IX_ProfileAppearanceOptions_Kind_BuiltInKey",
                schema: "romd",
                table: "ProfileAppearanceOptions",
                columns: new[] { "Kind", "BuiltInKey" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ConsumerProfiles",
                schema: "romd");

            migrationBuilder.DropTable(
                name: "ProfileAppearanceDefaults",
                schema: "romd");

            migrationBuilder.DropTable(
                name: "ProfileAppearanceOptions",
                schema: "romd");
        }
    }
}
