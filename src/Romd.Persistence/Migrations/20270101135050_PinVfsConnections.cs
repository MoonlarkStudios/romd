using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class PinVfsConnections : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "LibraryId",
                schema: "romd",
                table: "VfsConnections",
                type: "integer",
                nullable: true);

            migrationBuilder.Sql("""
                UPDATE romd."VfsConnections" AS connection
                SET "LibraryId" = account."LibraryId"
                FROM romd."AspNetUsers" AS account
                WHERE connection."UserId" = account."Id"
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "LibraryId",
                schema: "romd",
                table: "VfsConnections");
        }
    }
}
