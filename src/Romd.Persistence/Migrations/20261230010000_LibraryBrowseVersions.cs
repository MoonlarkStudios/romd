using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

/// <summary>
/// Changes to sort keys, aliases or shelf order need not publish a library. Keep a small
/// transactional version vector so a continuation can detect them without reading every shelf.
/// </summary>
[DbContext(typeof(RomdDbContext))]
[Migration("20261230010000_LibraryBrowseVersions")]
public sealed class LibraryBrowseVersions : Migration
{
    private static readonly string[] Inputs =
    [
        "Titles", "Platforms", "TitleLookupNames", "MaterializedLibraryTitles",
        "LibraryCollections", "CollectionItems", "TitleProvisionalMetadata", "TitleProviderMatchStates",
        "TitleExternalIds", "TitleIdentityFingerprintInvalidations"
    ];

    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TABLE romd.library_browse_versions (writer bigint PRIMARY KEY);
            CREATE FUNCTION romd.mark_library_browse_change() RETURNS trigger
            LANGUAGE plpgsql AS $body$
            DECLARE
                current_writer bigint := pg_current_xact_id()::text::bigint;
            BEGIN
                -- A clean audit can execute UPDATE without touching any rows. Preserve
                -- the observation and avoid a write in that case.
                IF TG_OP <> 'TRUNCATE' THEN
                    IF NOT EXISTS (SELECT FROM changed_rows) THEN
                        RETURN NULL;
                    END IF;
                END IF;
                -- A transaction marks only once, even during a bulk import. Each concurrent
                -- writer reuses a free slot or adds one instead of waiting on a global lock.
                IF EXISTS (SELECT FROM romd.library_browse_versions WHERE writer = current_writer) THEN
                    RETURN NULL;
                END IF;
                UPDATE romd.library_browse_versions SET writer = current_writer
                WHERE writer = (SELECT writer FROM romd.library_browse_versions
                                LIMIT 1 FOR UPDATE SKIP LOCKED);
                IF NOT FOUND THEN
                    INSERT INTO romd.library_browse_versions VALUES (current_writer);
                END IF;
                RETURN NULL;
            END;
            $body$;
            """);
        foreach (string table in Inputs)
        {
            migrationBuilder.Sql($"""
                CREATE TRIGGER library_browse_insert AFTER INSERT ON romd."{table}"
                REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_library_browse_change();
                CREATE TRIGGER library_browse_update AFTER UPDATE ON romd."{table}"
                REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_library_browse_change();
                CREATE TRIGGER library_browse_delete AFTER DELETE ON romd."{table}"
                REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_library_browse_change();
                CREATE TRIGGER library_browse_truncate AFTER TRUNCATE ON romd."{table}"
                FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_library_browse_change();
                """);
        }
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        foreach (string table in Inputs)
        {
            foreach (string operation in new[] { "insert", "update", "delete", "truncate" })
                migrationBuilder.Sql($"DROP TRIGGER library_browse_{operation} ON romd.\"{table}\";");
        }
        migrationBuilder.Sql("""
            DROP FUNCTION romd.mark_library_browse_change();
            DROP TABLE romd.library_browse_versions;
            """);
    }
}
