using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Romd.Persistence.MediaFacts;

namespace Romd.Persistence.Migrations;

/// <summary>
///     Functions only; the hash-pinned baseline stays unchanged. A trust check builds the identity fingerprint
///     only when the walk compares it, and the requirement facts build a batch's fingerprints in one set-based
///     call. Both still read live facts.
/// </summary>
[DbContext(typeof(RomdDbContext))]
[Migration("20261201000000_SetBasedProviderIdentityFingerprints")]
public sealed class SetBasedProviderIdentityFingerprints : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        // The body of provider_identity_fingerprint for every title in the array, so one statement replaces a
        // function call per title. A change to that function's evidence or encoding must change this one too.
        migrationBuilder.Sql("""
            CREATE FUNCTION romd.provider_identity_fingerprints(title_ids integer[], policy_version text)
             RETURNS TABLE ("TitleId" integer, "Fingerprint" text)
             LANGUAGE sql
             STABLE
            AS $function$
              SELECT t."Id", encode(sha256(convert_to((jsonb_build_object(
                'Encoding', 'identity-db-1', 'Policy', policy_version,
                'Name', t."Name", 'Platform', jsonb_build_array(p."Name", p."ShortName"),
                'Local', COALESCE((
                  SELECT jsonb_agg(jsonb_build_array(e.name, e.year) ORDER BY e.name COLLATE "C", e.year COLLATE "C")
                  FROM (
                    SELECT DISTINCT g."Name" AS name, g."Year" AS year
                    FROM romd."TitleSourceLinks" l
                    JOIN romd."SourceEntries" s ON s."Id" = l."SourceEntryId"
                    JOIN romd."CatalogSources" c ON c."Id" = s."CatalogSourceId" AND c."Status" = 'Active'
                    JOIN romd."DatGames" g ON g."SourceEntryId" = l."SourceEntryId"
                    JOIN romd."DatFiles" d ON d."Id" = g."DatFileId" AND d."Lifecycle" = 'Active'
                    WHERE l."TitleId" = t."Id" AND NOT g."IsBios"
                  ) e
                ), '[]'::jsonb),
                'Confirmed', COALESCE((
                  SELECT jsonb_agg(jsonb_build_array(e."Provider", e."ExternalId") ORDER BY e."Provider" COLLATE "C")
                  FROM romd."TitleExternalIds" e WHERE e."TitleId" = t."Id" AND e."IsConfirmed"
                ), '[]'::jsonb)
              ) || COALESCE((
                SELECT jsonb_build_object('DatMatches', jsonb_agg(
                  jsonb_build_array(m."DatFileId", m."GameId", m."RomFileId")
                  ORDER BY m."DatFileId", m."GameId", m."RomFileId"))
                FROM romd.provider_identity_dat_matches(t."Id") m
                HAVING count(*) > 0
              ), '{}'::jsonb))::text, 'UTF8')), 'hex')
              FROM romd."Titles" t JOIN romd."Platforms" p ON p."Id" = t."PlatformId"
              WHERE t."Id" = ANY(title_ids);
            $function$;
            """);
        // The walk compares the fingerprint only for an unconfirmed link whose state is automatically trusted
        // under this policy version. It decides every other outcome first.
        migrationBuilder.Sql(TrustWalkSql("""
            CASE WHEN EXISTS (
                  SELECT FROM romd."TitleExternalIds" link
                  JOIN romd."TitleProviderMatchStates" state
                    ON state."TitleId" = link."TitleId" AND state."ProviderId" = link."Provider"
                  WHERE link."TitleId" = title_id AND link."Provider" = provider_id AND NOT link."IsConfirmed"
                    AND state."AutomaticallyTrusted" AND NOT state."SuppressAutomaticMatch"
                    AND state."MatcherVersion" IS NOT DISTINCT FROM policy_version
                ) THEN romd.provider_identity_fingerprint(title_id, policy_version) END
            """));
        // As before, only a title with a current match state that is not suppressed gets a fingerprint.
        migrationBuilder.Sql(RequirementFactsSql("""
             SELECT t."Id", f."Fingerprint" AS fingerprint FROM title t
             LEFT JOIN romd.provider_identity_fingerprints(ARRAY(SELECT s."TitleId" FROM romd."TitleProviderMatchStates" s
             WHERE s."TitleId"=ANY(title_ids) AND NOT s."SuppressAutomaticMatch" AND s."MatcherVersion"=policy_version),policy_version) f ON f."TitleId"=t."Id"
            """));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql(RequirementFactsSql(null));
        migrationBuilder.Sql(TrustWalkSql("romd.provider_identity_fingerprint(title_id, policy_version)"));
        migrationBuilder.Sql("DROP FUNCTION romd.provider_identity_fingerprints(integer[], text);");
    }

    private static string TrustWalkSql(string fingerprint) => $$"""
        CREATE OR REPLACE FUNCTION romd.provider_identity_trusted_walk(title_id integer, provider_id text, policy_version text, visited text[])
         RETURNS boolean
         LANGUAGE sql
         STABLE
        AS $function$
          SELECT romd.provider_identity_trusted_walk(title_id, provider_id, policy_version, visited,
            {{fingerprint.Trim()}});
        $function$;
        """;

    // The baseline's facts function, whole or with only the body of its fingerprint CTE replaced.
    private static string RequirementFactsSql(string? fingerprints)
    {
        const string end = "$function$;";
        const string bodyStart = " SELECT t.\"Id\", CASE WHEN EXISTS(SELECT 1 FROM romd.\"TitleProviderMatchStates\" s";
        const string bodyEnd = " END AS fingerprint FROM title t";
        string baseline = MediaFactSchema.BaselineSupportSql;
        int start = baseline.IndexOf("CREATE OR REPLACE FUNCTION romd.enrichment_requirement_facts_set(", StringComparison.Ordinal);
        string definition = baseline[start..(baseline.IndexOf(end, start, StringComparison.Ordinal) + end.Length)];
        if (fingerprints is null)
        {
            return definition;
        }

        int from = definition.IndexOf(bodyStart, StringComparison.Ordinal);
        int to = definition.IndexOf(bodyEnd, from, StringComparison.Ordinal) + bodyEnd.Length;
        return string.Concat(definition.AsSpan(0, from), fingerprints.TrimEnd(), definition.AsSpan(to));
    }
}
