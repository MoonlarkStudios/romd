namespace Romd.Persistence.MetadataProviders;

internal static class TitleIdentityFingerprintPrivileges
{
    // Worker startup applies these grants after migrating; the creating migration keeps a frozen
    // copy, so a change here needs no migration edit. A restore recreates objects
    // with schema defaults and can retain an already-applied migration history.
    internal const string ApplySql = """
        DO $fingerprint_grants$
        DECLARE grantee text;
        BEGIN
          FOR grantee IN
            SELECT 'PUBLIC'
            UNION ALL
            SELECT quote_ident(rolname) FROM pg_roles WHERE rolname IN ('romd_admin', 'romd_consumer', 'romd_worker')
          LOOP
            EXECUTE format('REVOKE ALL ON romd."TitleIdentityFingerprints", romd."TitleIdentityFingerprintInvalidations",
              romd."FreshTitleIdentityFingerprints" FROM %s', grantee);
            EXECUTE format('REVOKE ALL ("TitleId", "PolicyVersion", "Fingerprint", "HasDatMatches")
              ON romd."TitleIdentityFingerprints", romd."FreshTitleIdentityFingerprints" FROM %s', grantee);
            EXECUTE format('REVOKE ALL ("TitleId", "WriterXid") ON romd."TitleIdentityFingerprintInvalidations" FROM %s', grantee);
            EXECUTE format('REVOKE ALL ON FUNCTION romd.title_identity_try_lock_refresh() FROM %s', grantee);
            IF grantee <> 'PUBLIC' THEN
              EXECUTE format('GRANT SELECT ON romd."TitleIdentityFingerprints", romd."TitleIdentityFingerprintInvalidations",
                romd."FreshTitleIdentityFingerprints" TO %s', grantee);
            END IF;
          END LOOP;

          IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_admin') THEN
            GRANT INSERT ("TitleId") ON romd."TitleIdentityFingerprints" TO romd_admin;
            GRANT INSERT ON romd."TitleIdentityFingerprintInvalidations" TO romd_admin;
          END IF;

          IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_worker') THEN
            GRANT INSERT ("TitleId"), UPDATE ("PolicyVersion", "Fingerprint", "HasDatMatches")
              ON romd."TitleIdentityFingerprints" TO romd_worker;
            GRANT INSERT, DELETE ON romd."TitleIdentityFingerprintInvalidations" TO romd_worker;
            GRANT EXECUTE ON FUNCTION romd.title_identity_try_lock_refresh() TO romd_worker;
          END IF;
        END
        $fingerprint_grants$;
        """;
}
