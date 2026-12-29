using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class LibraryInheritance : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "IsInherited",
                schema: "romd",
                table: "LibraryCollections",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "HasCustomShelfOrder",
                schema: "romd",
                table: "Libraries",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<int[]>(
                name: "HiddenInheritedCollectionIds",
                schema: "romd",
                table: "Libraries",
                type: "integer[]",
                nullable: false,
                defaultValueSql: "'{}'::integer[]");

            migrationBuilder.AddColumn<int>(
                name: "SourceLibraryId",
                schema: "romd",
                table: "Libraries",
                type: "integer",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_Libraries_SourceLibraryId",
                schema: "romd",
                table: "Libraries",
                column: "SourceLibraryId");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Libraries_DistinctSource",
                schema: "romd",
                table: "Libraries",
                sql: "\"SourceLibraryId\" <> \"Id\"");

            migrationBuilder.AddForeignKey(
                name: "FK_Libraries_Libraries_SourceLibraryId",
                schema: "romd",
                table: "Libraries",
                column: "SourceLibraryId",
                principalSchema: "romd",
                principalTable: "Libraries",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_Libraries_Libraries_SourceLibraryId",
                schema: "romd",
                table: "Libraries");

            migrationBuilder.DropIndex(
                name: "IX_Libraries_SourceLibraryId",
                schema: "romd",
                table: "Libraries");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Libraries_DistinctSource",
                schema: "romd",
                table: "Libraries");

            migrationBuilder.DropColumn(
                name: "IsInherited",
                schema: "romd",
                table: "LibraryCollections");

            migrationBuilder.DropColumn(
                name: "HasCustomShelfOrder",
                schema: "romd",
                table: "Libraries");

            migrationBuilder.DropColumn(
                name: "HiddenInheritedCollectionIds",
                schema: "romd",
                table: "Libraries");

            migrationBuilder.DropColumn(
                name: "SourceLibraryId",
                schema: "romd",
                table: "Libraries");
        }
    }
}
