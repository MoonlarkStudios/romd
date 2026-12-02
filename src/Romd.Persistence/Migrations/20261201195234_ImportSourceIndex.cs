using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class ImportSourceIndex : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ImportSourceEntries",
                schema: "romd",
                columns: table => new
                {
                    PathKey = table.Column<byte[]>(type: "bytea", maxLength: 32, nullable: false),
                    RelativePath = table.Column<string>(type: "text", nullable: false),
                    SizeBytes = table.Column<long>(type: "bigint", nullable: false),
                    LastWriteTicks = table.Column<long>(type: "bigint", nullable: false),
                    Device = table.Column<long>(type: "bigint", nullable: false),
                    Inode = table.Column<long>(type: "bigint", nullable: false),
                    ChangeTimeNanoseconds = table.Column<long>(type: "bigint", nullable: false),
                    MemberCount = table.Column<int>(type: "integer", nullable: false),
                    TrackingApplied = table.Column<bool>(type: "boolean", nullable: false),
                    JobId = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ImportSourceEntries", x => x.PathKey);
                    table.CheckConstraint("CK_ImportSourceEntries_MemberCount", "\"MemberCount\" > 0");
                });

            migrationBuilder.CreateTable(
                name: "ImportSourceEntryRoms",
                schema: "romd",
                columns: table => new
                {
                    PathKey = table.Column<byte[]>(type: "bytea", maxLength: 32, nullable: false),
                    MemberIndex = table.Column<int>(type: "integer", nullable: false),
                    MemberPath = table.Column<string>(type: "text", nullable: false),
                    RomId = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ImportSourceEntryRoms", x => new { x.PathKey, x.MemberIndex });
                    table.ForeignKey(
                        name: "FK_ImportSourceEntryRoms_ImportSourceEntries_PathKey",
                        column: x => x.PathKey,
                        principalSchema: "romd",
                        principalTable: "ImportSourceEntries",
                        principalColumn: "PathKey",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ImportSourceEntryRoms_Roms_RomId",
                        column: x => x.RomId,
                        principalSchema: "romd",
                        principalTable: "Roms",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ImportSourceEntryRoms_RomId",
                schema: "romd",
                table: "ImportSourceEntryRoms",
                column: "RomId");

            // Remove inherited default grants in the same transaction that creates the tables.
            // The worker's startup grant policy also reapplies these restrictions on later starts.
            migrationBuilder.Sql("""
                DO $import_source_index$
                BEGIN
                    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_admin') THEN
                        REVOKE ALL PRIVILEGES ON romd."ImportSourceEntries", romd."ImportSourceEntryRoms" FROM romd_admin;
                    END IF;
                    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_consumer') THEN
                        REVOKE ALL PRIVILEGES ON romd."ImportSourceEntries", romd."ImportSourceEntryRoms" FROM romd_consumer;
                    END IF;
                END
                $import_source_index$;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ImportSourceEntryRoms",
                schema: "romd");

            migrationBuilder.DropTable(
                name: "ImportSourceEntries",
                schema: "romd");
        }
    }
}
