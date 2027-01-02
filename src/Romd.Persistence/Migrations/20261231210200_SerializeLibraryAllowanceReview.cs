using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

[DbContext(typeof(RomdDbContext))]
[Migration("20261231210200_SerializeLibraryAllowanceReview")]
public sealed class SerializeLibraryAllowanceReview : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE OR REPLACE FUNCTION romd.mark_platform_library_materialization_changed(
                platform_id integer, revoke_access boolean, changed_at bigint)
            RETURNS void LANGUAGE plpgsql VOLATILE AS $function$
            BEGIN
                -- A rating writer may find no libraries, then write a stricter rating after
                -- a curator adds the first allowance for this platform. Keep claims out until
                -- either kind of writer commits. Read affected libraries after taking the guard.
                PERFORM romd.lock_platform_library_materialization_inputs(ARRAY[platform_id]);

                WITH affected AS MATERIALIZED (
                    SELECT library."Id"
                    FROM romd."Libraries" library
                    CROSS JOIN LATERAL (
                        SELECT CASE WHEN pg_input_is_valid(library."ConfigurationJson", 'jsonb')
                            THEN library."ConfigurationJson"::jsonb END AS config
                    ) policy
                    WHERE library."ConfigurationState" = 'Valid'
                      AND (revoke_access OR NOT library."HasUnclaimedMaterializationUpdates")
                      AND policy.config IS NOT NULL
                      AND (policy.config->'TitleSelectionMode' = '1'::jsonb
                           OR COALESCE(policy.config->'AllowedPlatformIds', '[]'::jsonb) = '[]'::jsonb
                           OR policy.config->'AllowedPlatformIds' @> jsonb_build_array(platform_id)
                           OR (policy.config->'TitleSelectionMode' = '2'::jsonb AND EXISTS (
                               SELECT 1 FROM jsonb_array_elements_text(
                                   CASE WHEN jsonb_typeof(policy.config->'IncludeTitleIds') = 'array'
                                       THEN policy.config->'IncludeTitleIds' ELSE '[]'::jsonb END
                               ) AS allowed(id)
                               JOIN romd."Titles" t ON t."Id" = CASE WHEN pg_input_is_valid(allowed.id, 'integer')
                                   THEN allowed.id::integer END
                               WHERE t."PlatformId" = platform_id)))
                    ORDER BY library."Id"
                    FOR UPDATE OF library
                )
                UPDATE romd."Libraries" library
                SET "NeedsMaterialization" = library."NeedsMaterialization" OR revoke_access
                        OR EXISTS (SELECT 1 FROM romd."LibraryDependencies" d
                            WHERE d."LibraryId" = library."Id" AND d."Mode" = 1)
                        OR CASE WHEN pg_input_is_valid(library."ConfigurationJson", 'jsonb')
                            THEN COALESCE(library."ConfigurationJson"::jsonb->'SourceMode' = '1'::jsonb, false) ELSE false END,
                    "MaterializationRevision" = gen_random_uuid(),
                    "HasUnclaimedMaterializationUpdates" = library."HasUnclaimedMaterializationUpdates" OR NOT revoke_access,
                    "UpdatedAt" = GREATEST(changed_at, library."LastMaterializedAt" + 1)
                FROM affected
                WHERE library."Id" = affected."Id";
            END
            $function$;
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder) =>
        migrationBuilder.Sql(LibraryCompositionPlatformSql.Up);
}
