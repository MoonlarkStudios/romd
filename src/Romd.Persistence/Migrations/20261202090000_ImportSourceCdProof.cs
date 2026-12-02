using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class ImportSourceCdProof : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "CdProof",
                schema: "romd",
                table: "ImportSourceEntries",
                type: "jsonb",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "ImportSourceCdReceipts",
                schema: "romd",
                columns: table => new
                {
                    JobItemId = table.Column<Guid>(type: "uuid", nullable: false),
                    SourceWitness = table.Column<byte[]>(type: "bytea", maxLength: 32, nullable: false),
                    CdSource = table.Column<string>(type: "jsonb", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ImportSourceCdReceipts", x => x.JobItemId);
                    table.ForeignKey(
                        name: "FK_ImportSourceCdReceipts_JobItems_JobItemId",
                        column: x => x.JobItemId,
                        principalSchema: "romd",
                        principalTable: "JobItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.Sql("""
                DO $private_receipt$
                BEGIN
                    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_admin') THEN
                        REVOKE ALL PRIVILEGES ON romd."ImportSourceCdReceipts" FROM romd_admin;
                    END IF;
                    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_consumer') THEN
                        REVOKE ALL PRIVILEGES ON romd."ImportSourceCdReceipts" FROM romd_consumer;
                    END IF;
                END
                $private_receipt$;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ImportSourceCdReceipts",
                schema: "romd");

            migrationBuilder.DropColumn(
                name: "CdProof",
                schema: "romd",
                table: "ImportSourceEntries");
        }
    }
}
