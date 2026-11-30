using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

/// <summary>
///     Indexes the representation references that media fact reads filter on; the hash-pinned baseline stays unchanged.
///     The partial unique verification indexes cannot serve an unrestricted representation lookup.
/// </summary>
[DbContext(typeof(RomdDbContext))]
[Migration("20261130120000_MediaFactRepresentationIndexes")]
public sealed class MediaFactRepresentationIndexes : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        CREATE INDEX "IX_Verifications_RepresentationId" ON romd."Verifications" ("RepresentationId");
        CREATE INDEX "IX_VerificationOutputs_RepresentationId" ON romd."VerificationOutputs" ("RepresentationId");
        CREATE INDEX "IX_RepresentationCreations_RepresentationId" ON romd."RepresentationCreations" ("RepresentationId");
        CREATE INDEX "IX_CdEncodingObservations_RepresentationId" ON romd."CdEncodingObservations" ("RepresentationId");
        """);

    protected override void Down(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        DROP INDEX romd."IX_CdEncodingObservations_RepresentationId";
        DROP INDEX romd."IX_RepresentationCreations_RepresentationId";
        DROP INDEX romd."IX_VerificationOutputs_RepresentationId";
        DROP INDEX romd."IX_Verifications_RepresentationId";
        """);
}
