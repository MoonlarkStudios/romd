using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class RecoverImportSourceCdReceipts : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ImportSourceCdRecoveries",
                schema: "romd",
                columns: table => new
                {
                    SourceWitness = table.Column<byte[]>(type: "bytea", maxLength: 32, nullable: false),
                    ArchiveOnly = table.Column<bool>(type: "boolean", nullable: false),
                    JobId = table.Column<Guid>(type: "uuid", nullable: false),
                    CreatedAt = table.Column<long>(type: "bigint", nullable: false),
                    CdSource = table.Column<string>(type: "jsonb", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ImportSourceCdRecoveries", x => new { x.SourceWitness, x.ArchiveOnly });
                });

            migrationBuilder.Sql("""
                INSERT INTO romd."ImportSourceCdRecoveries" ("SourceWitness", "ArchiveOnly", "JobId", "CreatedAt", "CdSource")
                SELECT DISTINCT ON (receipt."SourceWitness", COALESCE(item."ArchiveOnly", TRUE))
                    receipt."SourceWitness", COALESCE(item."ArchiveOnly", TRUE), item."JobId", item."CreatedAt", receipt."CdSource"
                FROM romd."ImportSourceCdReceipts" receipt
                JOIN romd."JobItems" item ON item."Id" = receipt."JobItemId"
                ORDER BY receipt."SourceWitness", COALESCE(item."ArchiveOnly", TRUE), item."CreatedAt" DESC, item."Id" DESC;

                DO $cd_recovery_grants$
                BEGIN
                    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_admin') THEN
                        REVOKE ALL PRIVILEGES ON romd."ImportSourceCdRecoveries" FROM romd_admin;
                    END IF;
                    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_consumer') THEN
                        REVOKE ALL PRIVILEGES ON romd."ImportSourceCdRecoveries" FROM romd_consumer;
                    END IF;
                END
                $cd_recovery_grants$;

                UPDATE romd."Jobs"
                SET "FirstDeferralAt" = NULL, "DeferralCount" = 0
                WHERE "JobType" = 'upload' AND "CompletedAt" IS NULL AND "Phase" = 'IngestingRoms'
                    AND "LastDeferralError" = 'The CD source proof is waiting for its current catalog binding.'
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ImportSourceCdRecoveries",
                schema: "romd");
        }
    }
}
