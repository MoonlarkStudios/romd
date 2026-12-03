using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

public partial class LibraryMaterializationClaims : Migration
{
    // In the two-integer advisory namespace, 153 uses platform IDs and reserves 0 for unfiltered policies.
    private const int PlatformClaimLockFamily = 153;

    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<bool>(
            name: "HasUnclaimedMaterializationUpdates",
            schema: "romd",
            table: "Libraries",
            type: "boolean",
            nullable: false,
            defaultValue: false);

        // A volatile function takes a fresh Read Committed snapshot for statements after taking a guard.
        migrationBuilder.Sql($$"""
            CREATE FUNCTION romd.lock_platform_library_materialization_inputs(platform_ids integer[])
            RETURNS void LANGUAGE plpgsql VOLATILE AS $function$
            DECLARE
                platform_id integer;
            BEGIN
                IF current_setting('transaction_isolation') <> 'read committed' THEN
                    RAISE EXCEPTION 'Additive library invalidation requires Read Committed';
                END IF;

                -- Guard scope before checking for eligible libraries. A concurrent configuration edit
                -- may make this writer relevant to a claim even if it finds no rows to invalidate.
                PERFORM pg_advisory_xact_lock_shared({{PlatformClaimLockFamily}}, 0);
                FOR platform_id IN
                    SELECT DISTINCT scope.id FROM unnest(platform_ids) AS scope(id) ORDER BY scope.id
                LOOP
                    PERFORM pg_advisory_xact_lock_shared({{PlatformClaimLockFamily}}, platform_id);
                END LOOP;
            END
            $function$;

            CREATE FUNCTION romd.mark_platform_library_materialization_changed(
                platform_id integer, revoke_access boolean, changed_at bigint)
            RETURNS void LANGUAGE plpgsql VOLATILE AS $function$
            BEGIN
                IF NOT revoke_access THEN
                    PERFORM romd.lock_platform_library_materialization_inputs(ARRAY[platform_id]);
                END IF;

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
                           OR policy.config->'AllowedPlatformIds' @> jsonb_build_array(platform_id))
                    ORDER BY library."Id"
                    FOR UPDATE OF library
                )
                UPDATE romd."Libraries" library
                SET "NeedsMaterialization" = library."NeedsMaterialization" OR revoke_access,
                    "MaterializationRevision" = gen_random_uuid(),
                    "HasUnclaimedMaterializationUpdates" = library."HasUnclaimedMaterializationUpdates" OR NOT revoke_access,
                    "UpdatedAt" = GREATEST(changed_at, library."LastMaterializedAt" + 1)
                FROM affected
                WHERE library."Id" = affected."Id";
            END
            $function$;

            CREATE FUNCTION romd.claim_library_materialization_revision(library_id integer)
            RETURNS TABLE ("Revision" uuid, "Busy" boolean) LANGUAGE plpgsql VOLATILE AS $function$
            DECLARE
                revision uuid;
                pending boolean;
                policy jsonb;
                allowed_platforms jsonb;
                scope_platform_id integer;
                guarded boolean := true;
            BEGIN
                IF current_setting('transaction_isolation') <> 'read committed' THEN
                    RAISE EXCEPTION 'Library materialization claims require Read Committed';
                END IF;
                SELECT library."MaterializationRevision", library."HasUnclaimedMaterializationUpdates",
                    CASE WHEN library."ConfigurationState" = 'Valid'
                        AND pg_input_is_valid(library."ConfigurationJson", 'jsonb')
                        THEN library."ConfigurationJson"::jsonb END
                INTO revision, pending, policy
                FROM romd."Libraries" library WHERE library."Id" = library_id;
                IF NOT FOUND THEN
                    RETURN QUERY SELECT revision, false;
                    RETURN;
                END IF;

                -- Use the same conservative scope as invalidation. Include-only ignores the platform
                -- list. Never queue an exclusive waiter ahead of catalog or library writers.
                IF policy IS NOT NULL THEN
                    allowed_platforms := COALESCE(policy->'AllowedPlatformIds', '[]'::jsonb);
                    IF policy->'TitleSelectionMode' = '1'::jsonb OR allowed_platforms = '[]'::jsonb THEN
                        guarded := pg_try_advisory_xact_lock({{PlatformClaimLockFamily}}, 0);
                    ELSIF jsonb_typeof(allowed_platforms) = 'array' THEN
                        FOR scope_platform_id IN
                            SELECT DISTINCT scope.id::integer AS platform_key
                            FROM (
                                SELECT CASE WHEN jsonb_typeof(element) = 'number' THEN element::numeric END AS id
                                FROM jsonb_array_elements(allowed_platforms) AS item(element)
                            ) scope
                            WHERE scope.id BETWEEN -2147483648 AND 2147483647 AND trunc(scope.id) = scope.id
                            ORDER BY platform_key
                        LOOP
                            guarded := pg_try_advisory_xact_lock({{PlatformClaimLockFamily}}, scope_platform_id);
                            EXIT WHEN NOT guarded;
                        END LOOP;
                    END IF;
                END IF;
                IF NOT guarded THEN
                    RETURN QUERY SELECT NULL::uuid, true;
                    RETURN;
                END IF;

                -- Confirm the revision used to select the scope. The clean path needs no row lock or write.
                IF NOT pending AND EXISTS (
                    SELECT 1 FROM romd."Libraries" library WHERE library."Id" = library_id
                        AND library."MaterializationRevision" = revision
                        AND NOT library."HasUnclaimedMaterializationUpdates"
                ) THEN
                    RETURN QUERY SELECT revision, false;
                    RETURN;
                END IF;

                -- Never wait for another library writer while holding the exclusive advisory lock.
                SELECT library."HasUnclaimedMaterializationUpdates" INTO pending
                FROM romd."Libraries" library WHERE library."Id" = library_id
                    AND library."MaterializationRevision" = revision
                FOR NO KEY UPDATE OF library SKIP LOCKED;
                IF NOT FOUND THEN
                    RETURN QUERY SELECT NULL::uuid, true;
                    RETURN;
                END IF;

                IF pending THEN
                    UPDATE romd."Libraries" SET "HasUnclaimedMaterializationUpdates" = false WHERE "Id" = library_id;
                END IF;
                RETURN QUERY SELECT revision, false;
            END
            $function$;
            """);

        migrationBuilder.Sql(ShippedGrantsSql);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DROP FUNCTION romd.claim_library_materialization_revision(integer);
            DROP FUNCTION romd.mark_platform_library_materialization_changed(integer, boolean, bigint);
            DROP FUNCTION romd.lock_platform_library_materialization_inputs(integer[]);
            """);
        migrationBuilder.DropColumn(name: "HasUnclaimedMaterializationUpdates", schema: "romd", table: "Libraries");
    }

    // A frozen copy of the grants this migration applies. Worker startup applies the current
    // LibraryMaterializationPrivileges policy after migrating, so that policy can change without this migration.
    private const string ShippedGrantsSql = """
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
                IF runtime IN ('romd_admin', 'romd_worker') THEN
                    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', functions, runtime);
                END IF;
            END LOOP;
        END
        $library_materialization_grants$;
        """;
}
