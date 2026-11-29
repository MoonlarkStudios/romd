using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

/// <summary>
///     Indexes SHA-1 ROM lookups and the logical ROM references on SQL-owned media facts; the hash-pinned baseline stays unchanged.
///     SHA-1 stays non-unique because logical ROM identity is the unique SHA-256 and CD import inserts by that key alone.
/// </summary>
[DbContext(typeof(RomdDbContext))]
[Migration("20261128200000_RomLookupIndexes")]
public sealed class RomLookupIndexes : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        CREATE INDEX "IX_Roms_Sha1" ON romd."Roms" ("Sha1");
        CREATE INDEX "IX_Roms_PreferredOutputId" ON romd."Roms" ("PreferredOutputId");
        CREATE INDEX "IX_RepresentationOutputs_RomId" ON romd."RepresentationOutputs" ("RomId");
        """);

    protected override void Down(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        DROP INDEX romd."IX_RepresentationOutputs_RomId";
        DROP INDEX romd."IX_Roms_PreferredOutputId";
        DROP INDEX romd."IX_Roms_Sha1";
        """);
}
