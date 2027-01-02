using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class CatalogSelectionRules : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "CatalogRulesJson",
                schema: "romd",
                table: "Collections",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "FollowsRule",
                schema: "romd",
                table: "CollectionItems",
                type: "boolean",
                nullable: false,
                defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "CatalogRulesJson",
                schema: "romd",
                table: "Collections");

            migrationBuilder.DropColumn(
                name: "FollowsRule",
                schema: "romd",
                table: "CollectionItems");
        }
    }
}
