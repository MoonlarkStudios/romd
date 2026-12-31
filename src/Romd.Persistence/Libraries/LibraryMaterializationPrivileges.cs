namespace Romd.Persistence.Libraries;

internal static class LibraryMaterializationPrivileges
{
    // Worker startup applies these grants after migrating; the creating migration keeps a frozen
    // copy, so a change here needs no migration edit. An already-current no-ACL restore gets
    // PUBLIC EXECUTE from PostgreSQL's defaults.
    internal const string ApplySql = """
        DO $library_materialization_grants$
        DECLARE
            functions CONSTANT text :=
                'romd.mark_platform_library_materialization_changed(integer, boolean, bigint),
                 romd.claim_library_materialization_revision(integer),
                 romd.lock_platform_library_materialization_inputs(integer[])';
            runtime text;
        BEGIN
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', functions);
            FOR runtime IN SELECT rolname FROM pg_roles
                WHERE rolname IN ('romd_admin', 'romd_worker', 'romd_consumer')
            LOOP
                EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', functions, runtime);
                EXECUTE format('REVOKE ALL ON romd."PublishedLibraryShelves", romd."PublishedLibraryShelfItems" FROM %I', runtime);
                EXECUTE format('GRANT SELECT ON romd."PublishedLibraryShelves", romd."PublishedLibraryShelfItems" TO %I', runtime);
                IF runtime = 'romd_worker' THEN
                    GRANT INSERT, UPDATE, DELETE ON romd."PublishedLibraryShelves", romd."PublishedLibraryShelfItems" TO romd_worker;
                END IF;
                IF runtime IN ('romd_admin', 'romd_worker') THEN
                    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', functions, runtime);
                END IF;
            END LOOP;
        END
        $library_materialization_grants$;
        """;
}
