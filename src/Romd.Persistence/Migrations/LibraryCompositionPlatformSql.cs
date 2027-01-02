namespace Romd.Persistence.Migrations;

/// <summary>Extend the platform invalidation and claim functions together for named library allowances.</summary>
internal static class LibraryCompositionPlatformSql
{
    internal const string Up = BeforeScope + AllowancePlatforms + ScopeAndClaim + GuardAllowances + AfterGuard;
    internal const string Down = BeforeScope + " " + ScopeAndClaim + " " + AfterGuard;

    // Scope by the actual titles. A broad library with no explicit allowances keeps its normal platform scope.
    private const string AllowancePlatforms = " " + """
        OR (policy.config->'TitleSelectionMode' = '2'::jsonb AND EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(policy.config->'IncludeTitleIds') = 'array'
                THEN policy.config->'IncludeTitleIds' ELSE '[]'::jsonb END) AS allowed(id)
            JOIN romd."Titles" t ON t."Id" = CASE WHEN pg_input_is_valid(allowed.id, 'integer') THEN allowed.id::integer END
            WHERE t."PlatformId" = platform_id))
        """ + " ";

    // Like IncludeOnly, a list of named titles can span any platform. Take the all-platform
    // claim guard while checking the captured revision, including when a title is being reassigned.
    private const string GuardAllowances =
        " OR (policy->'TitleSelectionMode' = '2'::jsonb AND COALESCE(policy->'IncludeTitleIds', '[]'::jsonb) <> '[]'::jsonb) ";

    private const string BeforeScope = """
        CREATE OR REPLACE FUNCTION romd.mark_platform_library_materialization_changed(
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
        """;

    private const string ScopeAndClaim = """
        OR COALESCE(policy.config->'AllowedPlatformIds', '[]'::jsonb) = '[]'::jsonb
                       OR policy.config->'AllowedPlatformIds' @> jsonb_build_array(platform_id))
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

        CREATE OR REPLACE FUNCTION romd.claim_library_materialization_revision(library_id integer)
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
                IF policy->'TitleSelectionMode' = '1'::jsonb
        """;

    private const string AfterGuard = """
        OR allowed_platforms = '[]'::jsonb THEN
                    guarded := pg_try_advisory_xact_lock(153, 0);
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
                        guarded := pg_try_advisory_xact_lock(153, scope_platform_id);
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
        """;
}
