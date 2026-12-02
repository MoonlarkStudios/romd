using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class ProviderIdentityFingerprintRefreshJobs : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateIndex(
                name: "IX_Jobs_ActiveFingerprintRefresh",
                schema: "romd",
                table: "Jobs",
                column: "JobType",
                unique: true,
                filter: "\"JobType\" = 'provider-identity-fingerprint-refresh' AND \"CompletedAt\" IS NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // An older runtime cannot materialize this internal job subtype. Its dispatch is deleted by cascade.
            migrationBuilder.Sql("""DELETE FROM romd."Jobs" WHERE "JobType" = 'provider-identity-fingerprint-refresh'""");
            migrationBuilder.DropIndex(
                name: "IX_Jobs_ActiveFingerprintRefresh",
                schema: "romd",
                table: "Jobs");
        }
    }
}
