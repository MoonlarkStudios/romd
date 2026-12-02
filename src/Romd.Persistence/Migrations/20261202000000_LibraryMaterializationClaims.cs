using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

public partial class LibraryMaterializationClaims : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<bool>(
            name: "HasUnclaimedMaterializationUpdates",
            schema: "romd",
            table: "Libraries",
            type: "boolean",
            nullable: false,
            defaultValue: false);

        // The same transaction advisory lock covers predicate-only invalidations and claims.
        // A volatile function takes a fresh Read Committed snapshot for the statement after the lock.
        migrationBuilder.Sql("""
            CREATE FUNCTION romd.mark_platform_library_materialization_changed(
                platform_id integer, revoke_access boolean, changed_at bigint)
            RETURNS void LANGUAGE plpgsql VOLATILE AS $function$
            BEGIN
                IF NOT revoke_access THEN
                    IF current_setting('transaction_isolation') <> 'read committed' THEN
                        RAISE EXCEPTION 'Additive library invalidation requires Read Committed';
                    END IF;
                    PERFORM pg_advisory_xact_lock_shared(152, 1);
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
            BEGIN
                IF current_setting('transaction_isolation') <> 'read committed' THEN
                    RAISE EXCEPTION 'Library materialization claims require Read Committed';
                END IF;
                SELECT library."MaterializationRevision", library."HasUnclaimedMaterializationUpdates"
                INTO revision, pending
                FROM romd."Libraries" library WHERE library."Id" = library_id;
                IF NOT FOUND OR NOT pending THEN
                    RETURN QUERY SELECT revision, false;
                    RETURN;
                END IF;

                -- Never queue an exclusive waiter ahead of other writers holding catalog or library locks.
                IF NOT pg_try_advisory_xact_lock(152, 1) THEN
                    RETURN QUERY SELECT NULL::uuid, true;
                    RETURN;
                END IF;

                -- Never wait for another library writer while holding the exclusive advisory lock.
                SELECT library."MaterializationRevision", library."HasUnclaimedMaterializationUpdates"
                INTO revision, pending
                FROM romd."Libraries" library WHERE library."Id" = library_id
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

            REVOKE ALL ON FUNCTION romd.mark_platform_library_materialization_changed(integer, boolean, bigint),
                romd.claim_library_materialization_revision(integer) FROM PUBLIC;
            DO $grants$
            DECLARE runtime text;
            BEGIN
                FOREACH runtime IN ARRAY ARRAY['romd_admin', 'romd_worker'] LOOP
                    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = runtime) THEN
                        EXECUTE format('GRANT EXECUTE ON FUNCTION
                            romd.mark_platform_library_materialization_changed(integer, boolean, bigint),
                            romd.claim_library_materialization_revision(integer) TO %I', runtime);
                    END IF;
                END LOOP;
            END
            $grants$;
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DROP FUNCTION romd.claim_library_materialization_revision(integer);
            DROP FUNCTION romd.mark_platform_library_materialization_changed(integer, boolean, bigint);
            """);
        migrationBuilder.DropColumn(name: "HasUnclaimedMaterializationUpdates", schema: "romd", table: "Libraries");
    }
}
