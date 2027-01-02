using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

[DbContext(typeof(RomdDbContext))]
[Migration("20261231205900_InitializePublishedLibraries")]
public sealed class InitializePublishedLibraries : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            -- The system-created starter is the built-in All titles collection.
            UPDATE romd."Libraries"
            SET "ConfigurationJson" = ("ConfigurationJson"::jsonb || '{"TitleSelectionMode":2,"IncludeAllTitles":true}'::jsonb)::text,
                "MaterializationRevision" = gen_random_uuid()
            WHERE "CreatedByUserId" = '00000000-0000-0000-0000-000000000001' AND "Name" = 'All Titles'
              AND "ConfigurationState" = 'Valid' AND "SourceLibraryId" IS NULL
              AND COALESCE("ConfigurationJson"::jsonb->>'TitleSelectionMode', '0') = '0'
              AND COALESCE("ConfigurationJson"::jsonb->'IncludeTitleIds', '[]'::jsonb) = '[]'::jsonb;

            -- A review made before individual games could bypass limits cannot authorize a grant.
            UPDATE romd."Libraries"
            SET "MaterializationRevision" = gen_random_uuid(),
                "UpdatedAt" = greatest("UpdatedAt", "LastMaterializedAt" + 1)
            WHERE "ConfigurationState" = 'Valid' AND "PublishedExceptionsJson" IS NULL
              AND CASE WHEN pg_input_is_valid("ConfigurationJson", 'jsonb')
                       THEN "ConfigurationJson"::jsonb->>'TitleSelectionMode' = '2'
                       AND "ConfigurationJson"::jsonb->'IncludeTitleIds' <> '[]'::jsonb ELSE false END;

            -- Freeze the existing visible layout. An unpublished library must remain empty.
            WITH initialized AS (
                INSERT INTO romd."PublishedLibraryShelves"
                    ("LibraryId", "CollectionId", "Name", "Description", "CoverMediaId", "PlatformId",
                     "SortOrder", "IsFeatured", "TotalCount")
                SELECT p."LibraryId", p."CollectionId", c."Name", c."Description", c."CoverMediaId", c."PlatformId",
                       p."SortOrder", p."IsFeatured",
                       (SELECT COUNT(*) FROM romd."CollectionItems" i WHERE i."CollectionId" = p."CollectionId")
                FROM romd."LibraryCollections" p
                JOIN romd."Libraries" l ON l."Id" = p."LibraryId"
                JOIN romd."Collections" c ON c."Id" = p."CollectionId"
                WHERE l."LastMaterializedAt" IS NOT NULL AND l."ConfigurationState" = 'Valid'
                  AND NOT EXISTS (SELECT FROM romd."PublishedLibraryShelves" s WHERE s."LibraryId" = l."Id")
                RETURNING "LibraryId", "CollectionId"
            )
            INSERT INTO romd."PublishedLibraryShelfItems" ("LibraryId", "CollectionId", "TitleId", "SortOrder")
            SELECT s."LibraryId", s."CollectionId", i."TitleId", i."SortOrder"
            FROM initialized s
            JOIN romd."CollectionItems" i ON i."CollectionId" = s."CollectionId"
            JOIN romd."MaterializedLibraryTitles" t
              ON t."LibraryId" = s."LibraryId" AND t."TitleId" = i."TitleId" AND t."IsOwned";
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        // Published data and revoked approvals must survive a rollback of the initialization.
    }
}
