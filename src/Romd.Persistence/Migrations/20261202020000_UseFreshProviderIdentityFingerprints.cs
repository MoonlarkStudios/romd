using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

[DbContext(typeof(RomdDbContext))]
[Migration("20261202020000_UseFreshProviderIdentityFingerprints")]
public sealed class UseFreshProviderIdentityFingerprints : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        // Keep the catalog walk out of each inlined browse and ratings subquery plan.
        migrationBuilder.Sql("""
            CREATE FUNCTION romd.provider_identity_fingerprint_live(title_id integer, policy_version text)
            RETURNS TABLE ("Fingerprint" text, "HasDatMatches" boolean)
            LANGUAGE sql STABLE ROWS 1
            SET search_path TO 'pg_catalog', 'romd'
            AS $function$
              SELECT live."Fingerprint", live."HasDatMatches"
              FROM romd.provider_identity_fingerprints_live(ARRAY[title_id], policy_version) live;
            $function$;
            """);
        migrationBuilder.Sql(ProvisionalMetadataSql);
        migrationBuilder.Sql(ProvisionalArtworkPlatformAliasEvidence.DefineProvisionalGame(
            ProvisionalArtworkPlatformAliasEvidence.PlatformAliasCheck,
            """
              LEFT JOIN romd."FreshTitleIdentityFingerprints" stored
                ON stored."TitleId" = candidate."TitleId" AND stored."PolicyVersion" = policy_version
            """,
            """
            COALESCE(stored."Fingerprint", (
                  SELECT live."Fingerprint"
                  FROM romd.provider_identity_fingerprint_live(title_id, policy_version) live))
            """));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql(ProvisionalTitleMetadata.MatchFunctionsSql.Replace(
            "CREATE FUNCTION", "CREATE OR REPLACE FUNCTION", StringComparison.Ordinal));
        migrationBuilder.Sql("DROP FUNCTION romd.provider_provisional_metadata_matches(text, text);");
        migrationBuilder.Sql(ProvisionalArtworkPlatformAliasEvidence.DefineProvisionalGame(
            ProvisionalArtworkPlatformAliasEvidence.PlatformAliasCheck));
        migrationBuilder.Sql("DROP FUNCTION romd.provider_identity_fingerprint_live(integer, text);");
    }

    private const string ProvisionalMetadataSql = """
        CREATE FUNCTION romd.provider_provisional_metadata_matches(policy_version text, provisional_policy_version text)
        RETURNS TABLE ("TitleId" integer, "ProviderGameId" text, "MatchRevision" uuid)
        LANGUAGE sql STABLE AS $function$
          SELECT candidate."TitleId", decision.value ->> 'ProvisionalGameId', candidate."Revision"
          FROM romd."TitleProviderMatchStates" candidate
          CROSS JOIN LATERAL (
            SELECT CASE WHEN candidate."DecisionJson" IS JSON OBJECT THEN candidate."DecisionJson"::jsonb END AS value
          ) decision
          LEFT JOIN romd."FreshTitleIdentityFingerprints" stored
            ON stored."TitleId" = candidate."TitleId" AND stored."PolicyVersion" = policy_version
          LEFT JOIN LATERAL (
            SELECT origin."Fingerprint", origin."HasDatMatches"
            FROM romd.provider_identity_fingerprint_live(candidate."TitleId", policy_version) origin
            WHERE stored."Fingerprint" IS NULL
            -- Keep the freshness filter ahead of live evaluation, including when the function inlines.
            OFFSET 0
          ) live ON true
          WHERE candidate."ProviderId" = 'igdb'
            AND NOT candidate."SuppressAutomaticMatch" AND NOT candidate."AutomaticallyTrusted"
            AND candidate."MatcherVersion" = policy_version
            AND candidate."InputFingerprint" = COALESCE(stored."Fingerprint", live."Fingerprint")
            AND COALESCE(stored."HasDatMatches", live."HasDatMatches")
            AND decision.value ->> 'State' = 'NeedsReview'
            AND decision.value ->> 'PosterPolicyVersion' = provisional_policy_version
            AND decision.value #>> '{Candidates,0,Game,Id}' = decision.value ->> 'ProvisionalGameId'
            AND NOT EXISTS (
              SELECT FROM romd."TitleExternalIds" existing
              WHERE existing."TitleId" = candidate."TitleId" AND lower(existing."Provider") = 'igdb'
            );
        $function$;

        CREATE OR REPLACE FUNCTION romd.provider_provisional_metadata_game(
          title_id integer, provider_id text, policy_version text, provisional_policy_version text)
        RETURNS text
        LANGUAGE sql STABLE AS $function$
          SELECT proof."ProviderGameId"
          FROM romd.provider_provisional_metadata_matches(policy_version, provisional_policy_version) proof
          WHERE provider_id = 'igdb' AND proof."TitleId" = title_id;
        $function$;

        CREATE OR REPLACE FUNCTION romd.current_provisional_title_metadata(policy_version text, provisional_policy_version text)
        RETURNS SETOF romd."TitleProvisionalMetadata"
        LANGUAGE sql STABLE AS $function$
          SELECT metadata.*
          FROM romd."TitleProvisionalMetadata" metadata
          WHERE metadata."ProviderId" = 'igdb'
            AND EXISTS (
              SELECT FROM romd.provider_provisional_metadata_matches(policy_version, provisional_policy_version) proof
              WHERE proof."TitleId" = metadata."TitleId"
                AND proof."MatchRevision" = metadata."MatchRevision"
                AND proof."ProviderGameId" = metadata."ProviderGameId"
              -- Keep the proof filter local to the metadata row. Expanding its predicates into
              -- the parent browse join underestimates the number of matching metadata rows.
              OFFSET 0
            );
        $function$;
        """;
}
