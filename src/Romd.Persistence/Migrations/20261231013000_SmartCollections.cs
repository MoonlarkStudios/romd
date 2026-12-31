using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

/// <summary>One transactional change marker per concurrent catalog writer, independent of shelf edits.</summary>
[DbContext(typeof(RomdDbContext))]
[Migration("20261231013000_SmartCollections")]
public sealed class SmartCollections : Migration
{
    private static readonly string[] Inputs =
    [
        "Titles", "Platforms", "TitleProvisionalMetadata", "TitleProviderMatchStates",
        "TitleExternalIds", "TitleIdentityFingerprintInvalidations"
    ];

    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TABLE romd.smart_catalog_versions (writer bigint PRIMARY KEY);
            CREATE TABLE romd.smart_collection_refresh (
                collection_id integer PRIMARY KEY REFERENCES romd."Collections"("Id") ON DELETE CASCADE,
                observed text,
                checked_at bigint,
                failed_at bigint
            );
            CREATE FUNCTION romd.mark_smart_catalog_change() RETURNS trigger
            LANGUAGE plpgsql AS $body$
            DECLARE
                current_writer bigint := pg_current_xact_id()::text::bigint;
            BEGIN
                IF TG_OP <> 'TRUNCATE' THEN
                    IF NOT EXISTS (SELECT FROM changed_rows) THEN
                        RETURN NULL;
                    END IF;
                END IF;
                IF EXISTS (SELECT FROM romd.smart_catalog_versions WHERE writer = current_writer) THEN
                    RETURN NULL;
                END IF;
                -- Writers share this guard. A publisher or refresh uses a nonblocking
                -- exclusive check only at activation, never during catalog evaluation.
                PERFORM pg_advisory_xact_lock_shared(1380928836, 79);
                UPDATE romd.smart_catalog_versions SET writer = current_writer
                WHERE writer = (SELECT writer FROM romd.smart_catalog_versions LIMIT 1 FOR UPDATE SKIP LOCKED);
                IF NOT FOUND THEN
                    INSERT INTO romd.smart_catalog_versions VALUES (current_writer);
                END IF;
                RETURN NULL;
            END;
            $body$;
            """);
        foreach (string table in Inputs)
        {
            migrationBuilder.Sql($"""
                CREATE TRIGGER smart_catalog_insert AFTER INSERT ON romd."{table}"
                REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_smart_catalog_change();
                CREATE TRIGGER smart_catalog_update AFTER UPDATE ON romd."{table}"
                REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_smart_catalog_change();
                CREATE TRIGGER smart_catalog_delete AFTER DELETE ON romd."{table}"
                REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_smart_catalog_change();
                CREATE TRIGGER smart_catalog_truncate AFTER TRUNCATE ON romd."{table}"
                FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_smart_catalog_change();
                """);
        }
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        foreach (string table in Inputs)
        {
            foreach (string operation in new[] { "insert", "update", "delete", "truncate" })
                migrationBuilder.Sql($"DROP TRIGGER smart_catalog_{operation} ON romd.\"{table}\";");
        }
        migrationBuilder.Sql("""
            DROP FUNCTION romd.mark_smart_catalog_change();
            DROP TABLE romd.smart_collection_refresh;
            DROP TABLE romd.smart_catalog_versions;
            """);
    }
}
