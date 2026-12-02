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
            migrationBuilder.CreateIndex(
                name: "IX_ImportSourceCdReceipts_SourceWitness",
                schema: "romd",
                table: "ImportSourceCdReceipts",
                column: "SourceWitness");

            // Older workers delayed settlement after the final outcome if CD proof promotion was busy.
            // Let those deliveries resume from their durable outcomes even after the original retry age.
            migrationBuilder.Sql("""
                UPDATE romd."Jobs"
                SET "FirstDeferralAt" = NULL, "DeferralCount" = 0
                WHERE "JobType" = 'upload' AND "CompletedAt" IS NULL AND "Phase" = 'IngestingRoms'
                    AND "LastDeferralError" = 'The CD source proof is waiting for its current catalog binding.'
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_ImportSourceCdReceipts_SourceWitness",
                schema: "romd",
                table: "ImportSourceCdReceipts");
        }
    }
}
