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
        // All SQL fragments come from this persistence implementation; values are parameters.
        // A single statement is atomic both standalone and inside an ingestion/merge transaction.
        var changes = removal is null
            ? $"WITH changed AS ({mutation}),"
            : $"WITH inserted AS ({mutation}), removed AS ({removal}), " +
              "changed AS (SELECT * FROM inserted UNION ALL SELECT * FROM removed),";
        var sql = changes +
            """
            affected AS MATERIALIZED (
                SELECT library."Id", reason.linked
                FROM romd."Libraries" library
                CROSS JOIN LATERAL (
                    SELECT CASE WHEN pg_input_is_valid(library."ConfigurationJson", 'jsonb')
                        THEN library."ConfigurationJson"::jsonb END AS config
                ) policy
                CROSS JOIN LATERAL (
                    SELECT (
                        cardinality(@linkedPlatformIds) > 0 AND policy.config IS NOT NULL
                        AND (policy.config->'TitleSelectionMode' = '1'::jsonb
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
                           OR reason.tracking_config->'SourceMode' = '1'::jsonb)
                          AND EXISTS (
                              SELECT 1 FROM romd."Titles" title
                              WHERE title."Id" IN (SELECT "TitleId" FROM changed WHERE "MembershipChanged")
                                AND NOT COALESCE(reason.tracking_config->'ExcludeTitleIds', '[]'::jsonb) @> jsonb_build_array(title."Id")
                                AND CASE WHEN reason.tracking_config->'TitleSelectionMode' = '1'::jsonb
                                    THEN COALESCE(reason.tracking_config->'IncludeTitleIds', '[]'::jsonb) @> jsonb_build_array(title."Id")
                                    WHEN reason.tracking_config->'TitleSelectionMode' = '2'::jsonb
                                    THEN COALESCE(reason.tracking_config->'IncludeTitleIds', '[]'::jsonb) @> jsonb_build_array(title."Id")
                                        OR EXISTS (
                                            SELECT 1 FROM romd."LibraryCollectionSources" src
                                            JOIN romd."CollectionItems" item ON item."CollectionId" = src."CollectionId"
                                            WHERE src."LibraryId" = library."Id" AND item."TitleId" = title."Id"
                                        )
                                    ELSE COALESCE(reason.tracking_config->'AllowedPlatformIds', '[]'::jsonb) = '[]'::jsonb
                                        OR reason.tracking_config->'AllowedPlatformIds' @> jsonb_build_array(title."PlatformId")
                                    END
                          ))
                  )
                ORDER BY library."Id"
                FOR UPDATE OF library
            ), invalidated AS (
                UPDATE romd."Libraries" library
                SET "NeedsMaterialization" = library."NeedsMaterialization" OR @revokesMembership,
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
