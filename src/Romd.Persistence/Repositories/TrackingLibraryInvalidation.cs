using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Romd.Persistence.Repositories;

/// <summary>
/// Marks tracking-dependent libraries and linked-ROM scopes for an explicit refresh.
/// Ingest locks the union of affected libraries in ID order, just as direct tracking does.
/// </summary>
internal static class TrackingLibraryInvalidation
{
    public static async Task<int> ApplyAsync(RomdDbContext context, string mutation, string? removal,
        NpgsqlParameter[] parameters, DateTimeOffset now, bool revokesMembership, int[] linkedPlatformIds, CancellationToken ct)
    {
        // A scope edit must not be reviewed against uncommitted tracking changes excluded by
        // the old scope. Take the shared graph guard before choosing affected rows in a fresh
        // statement snapshot. Join ingest and command transactions, including title merges.
        // Npgsql executes both commands in one implicit transaction when no caller
        // transaction exists. DO returns no rows, so the query still returns one count.
        // A merge may already hold library rows through a collection trigger. Never
        // wait in reverse order. Use the merge handler's existing CatalogBusy path.
        var guard = removal is null
            ? "DO $$ BEGIN PERFORM pg_advisory_xact_lock_shared(1380928836, 27); END $$; "
            : """
              DO $$ BEGIN
                  IF NOT pg_try_advisory_xact_lock_shared(1380928836, 27) THEN
                      RAISE lock_not_available USING MESSAGE = 'Library configuration is changing';
                  END IF;
              END $$;
              """;

        // All SQL fragments come from this persistence implementation; values are parameters.
        var changes = removal is null
            ? $"WITH changed AS ({mutation}),"
            : $"WITH inserted AS ({mutation}), removed AS ({removal}), " +
              "changed AS (SELECT * FROM inserted UNION ALL SELECT * FROM removed),";
        var sql = guard + changes +
            """
            affected AS MATERIALIZED (
                SELECT library."Id", reason.linked,
                    (COALESCE(reason.tracking_config->'SourceMode' = '1'::jsonb, false) OR EXISTS (
                        SELECT 1 FROM romd."LibraryDependencies" d WHERE d."LibraryId" = library."Id" AND d."Mode" = 1
                    )) AS live
                FROM romd."Libraries" library
                CROSS JOIN LATERAL (
                    SELECT CASE WHEN pg_input_is_valid(library."ConfigurationJson", 'jsonb')
                        THEN library."ConfigurationJson"::jsonb END AS config
                ) policy
                CROSS JOIN LATERAL (
                    SELECT (
                        cardinality(@linkedPlatformIds) > 0 AND policy.config IS NOT NULL
                        AND (policy.config->'TitleSelectionMode' = '1'::jsonb
                             OR policy.config->'TitleSelectionMode' = '2'::jsonb AND EXISTS (
                                 SELECT 1 FROM romd."Titles" t WHERE t."PlatformId" = ANY(@linkedPlatformIds)
                                 AND policy.config->'IncludeTitleIds' @> jsonb_build_array(t."Id"))
                             OR COALESCE(policy.config->'AllowedPlatformIds', '[]'::jsonb) = '[]'::jsonb
                             OR EXISTS (
                                 SELECT 1 FROM unnest(@linkedPlatformIds) AS scope(id)
                                 WHERE policy.config->'AllowedPlatformIds' @> jsonb_build_array(scope.id)
                             ))
                    ) IS TRUE AS linked,
                    COALESCE(policy.config, '{{}}'::jsonb) AS tracking_config
                ) reason
                WHERE library."ConfigurationState" = 'Valid'
                  AND (
                      (reason.linked AND NOT library."HasUnclaimedMaterializationUpdates")
                      -- A live ancestor can require tracking even if the child allows untracked titles.
                      OR ((NOT reason.tracking_config @> '{{"IncludeUntrackedTitles":true}}'::jsonb
                           OR reason.tracking_config->'IncludeAllTrackedGames' = 'true'::jsonb
                           OR reason.tracking_config->'SourceMode' = '1'::jsonb
                           OR EXISTS (SELECT 1 FROM romd."LibraryDependencies" d
                               WHERE d."LibraryId" = library."Id" AND d."Mode" = 1))
                          AND EXISTS (
                              SELECT 1 FROM romd."Titles" title
                              WHERE title."Id" IN (SELECT "TitleId" FROM changed WHERE "MembershipChanged")
                                AND NOT COALESCE(reason.tracking_config->'ExcludeTitleIds', '[]'::jsonb) @> jsonb_build_array(title."Id")
                                AND CASE WHEN jsonb_array_length(COALESCE(reason.tracking_config->'CatalogRules'->'Filters', '[]'::jsonb)) > 0
                                    THEN true
                                    WHEN reason.tracking_config->'TitleSelectionMode' = '1'::jsonb
                                    THEN COALESCE(reason.tracking_config->'IncludeTitleIds', '[]'::jsonb) @> jsonb_build_array(title."Id")
                                    WHEN reason.tracking_config->'TitleSelectionMode' = '2'::jsonb
                                        AND reason.tracking_config->'IncludeTitleIds' @> jsonb_build_array(title."Id")
                                    THEN true
                                    WHEN reason.tracking_config->'TitleSelectionMode' = '2'::jsonb
                                        AND NOT COALESCE(reason.tracking_config->'IncludeAllTitles' = 'true'::jsonb, false)
                                        AND NOT COALESCE(reason.tracking_config->'IncludeAllTrackedGames' = 'true'::jsonb, false)
                                        AND NOT COALESCE(reason.tracking_config->'IncludeMatchingGames' = 'true'::jsonb, false)
                                        AND NOT EXISTS (SELECT 1 FROM romd."LibraryDependencies" d WHERE d."LibraryId" = library."Id")
                                        -- A title may enter a collection concurrently. Only narrow
                                        -- to explicit picks if no collection can add a title.
                                        AND NOT EXISTS (SELECT 1 FROM romd."EffectiveLibraryCollectionSources" src
                                            WHERE src."LibraryId" = library."Id" AND src."Role" = 0)
                                    THEN COALESCE(reason.tracking_config->'IncludeTitleIds', '[]'::jsonb) @> jsonb_build_array(title."Id")
                                    ELSE COALESCE(reason.tracking_config->'AllowedPlatformIds', '[]'::jsonb) = '[]'::jsonb
                                        OR reason.tracking_config->'AllowedPlatformIds' @> jsonb_build_array(title."PlatformId")
                                    END
                          ))
                  )
                ORDER BY library."Id"
                FOR UPDATE OF library
            ), invalidated AS (
                UPDATE romd."Libraries" library
                SET "NeedsMaterialization" = library."NeedsMaterialization" OR @revokesMembership OR affected.live,
                    "MaterializationRevision" = gen_random_uuid(),
                    "HasUnclaimedMaterializationUpdates" = library."HasUnclaimedMaterializationUpdates" OR affected.linked,
                    "UpdatedAt" = GREATEST(@now, library."LastMaterializedAt" + 1)
                FROM affected WHERE library."Id" = affected."Id"
            )
            SELECT count(*)::integer AS "Value" FROM changed WHERE "MembershipChanged";
            """;
        var counts = await context.Database.SqlQueryRaw<int>(sql,
            [.. parameters.Cast<object>(), new NpgsqlParameter("now", now.ToUnixTimeMilliseconds()),
                new NpgsqlParameter("revokesMembership", revokesMembership),
                new NpgsqlParameter("linkedPlatformIds", linkedPlatformIds)]).ToListAsync(ct);
        return counts.Single();
    }
}
