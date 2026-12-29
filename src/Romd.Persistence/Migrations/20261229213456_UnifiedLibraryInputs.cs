using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class UnifiedLibraryInputs : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "Role",
                schema: "romd",
                table: "LibraryCollectionSources",
                type: "integer",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.CreateTable(
                name: "LibraryDependencies",
                schema: "romd",
                columns: table => new
                {
                    LibraryId = table.Column<int>(type: "integer", nullable: false),
                    SourceId = table.Column<int>(type: "integer", nullable: false),
                    Mode = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_LibraryDependencies", x => new { x.LibraryId, x.SourceId, x.Mode });
                    table.CheckConstraint("CK_LibraryDependencies_Distinct", "\"LibraryId\" <> \"SourceId\"");
                    table.ForeignKey(
                        name: "FK_LibraryDependencies_Libraries_LibraryId",
                        column: x => x.LibraryId,
                        principalSchema: "romd",
                        principalTable: "Libraries",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_LibraryDependencies_Libraries_SourceId",
                        column: x => x.SourceId,
                        principalSchema: "romd",
                        principalTable: "Libraries",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_LibraryDependencies_SourceId_Mode_LibraryId",
                schema: "romd",
                table: "LibraryDependencies",
                columns: new[] { "SourceId", "Mode", "LibraryId" });

            migrationBuilder.Sql("""
                CREATE OR REPLACE FUNCTION romd.collection_selection_changed() RETURNS trigger
                LANGUAGE plpgsql AS $$
                DECLARE
                    changed integer[];
                    affected integer[];
                    visited integer[] := '{}';
                    observed bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
                BEGIN
                    IF TG_OP = 'UPDATE' AND NEW."TitleId" = OLD."TitleId" AND NEW."CollectionId" = OLD."CollectionId" THEN
                        RETURN NULL;
                    END IF;
                    changed := CASE TG_OP
                        WHEN 'INSERT' THEN ARRAY[NEW."CollectionId"]
                        WHEN 'DELETE' THEN ARRAY[OLD."CollectionId"]
                        ELSE ARRAY[OLD."CollectionId", NEW."CollectionId"] END;
                    UPDATE romd."Collections" SET "MembershipRevision" = gen_random_uuid()
                    WHERE "Id" = ANY(changed);

                    SELECT array_agg(DISTINCT "LibraryId") INTO affected
                    FROM romd."LibraryCollectionSources" WHERE "CollectionId" = ANY(changed);
                    WHILE cardinality(affected) > 0 LOOP
                        PERFORM "Id" FROM romd."Libraries" WHERE "Id" = ANY(affected) ORDER BY "Id" FOR UPDATE;
                        UPDATE romd."Libraries"
                        SET "MaterializationRevision" = gen_random_uuid(),
                            "NeedsMaterialization" = "NeedsMaterialization" OR TG_OP <> 'INSERT'
                                OR EXISTS (SELECT 1 FROM romd."LibraryCollectionSources" s
                                    WHERE s."LibraryId" = "Libraries"."Id" AND s."CollectionId" = ANY(changed) AND s."Role" = 2)
                                OR EXISTS (SELECT 1 FROM romd."LibraryDependencies" d
                                    WHERE d."LibraryId" = "Libraries"."Id" AND d."Mode" = 1)
                                OR CASE WHEN pg_input_is_valid("ConfigurationJson", 'jsonb')
                                    THEN COALESCE("ConfigurationJson"::jsonb->'SourceMode' = '1'::jsonb, false) ELSE false END,
                            "UpdatedAt" = greatest(observed, "UpdatedAt", "LastMaterializedAt" + 1)
                        WHERE "Id" = ANY(affected);
                        visited := visited || affected;
                        -- New Live rules edges lock the parent FOR SHARE. Read the next
                        -- level after locking this one so racing edges cannot miss the edit.
                        SELECT array_agg("Id") INTO affected FROM romd."Libraries"
                        WHERE NOT ("Id" = ANY(visited)) AND (("SourceLibraryId" = ANY(affected)
                            AND CASE WHEN pg_input_is_valid("ConfigurationJson", 'jsonb')
                                THEN "ConfigurationJson"::jsonb->'SourceMode' = '1'::jsonb ELSE false END)
                            OR EXISTS (SELECT 1 FROM romd."LibraryDependencies" d
                                WHERE d."LibraryId" = "Libraries"."Id" AND d."Mode" = 1 AND d."SourceId" = ANY(affected)));
                    END LOOP;
                    RETURN NULL;
                END;
                $$;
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
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE OR REPLACE FUNCTION romd.collection_selection_changed() RETURNS trigger
                LANGUAGE plpgsql AS $$
                DECLARE
                    changed integer[];
                    affected integer[];
                    visited integer[] := '{}';
                    observed bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
                BEGIN
                    IF TG_OP = 'UPDATE' AND NEW."TitleId" = OLD."TitleId" AND NEW."CollectionId" = OLD."CollectionId" THEN
                        RETURN NULL;
                    END IF;
                    changed := CASE TG_OP
                        WHEN 'INSERT' THEN ARRAY[NEW."CollectionId"]
                        WHEN 'DELETE' THEN ARRAY[OLD."CollectionId"]
                        ELSE ARRAY[OLD."CollectionId", NEW."CollectionId"] END;
                    UPDATE romd."Collections" SET "MembershipRevision" = gen_random_uuid()
                    WHERE "Id" = ANY(changed);

                    SELECT array_agg(DISTINCT "LibraryId") INTO affected
                    FROM romd."LibraryCollectionSources" WHERE "CollectionId" = ANY(changed);
                    WHILE cardinality(affected) > 0 LOOP
                        PERFORM "Id" FROM romd."Libraries" WHERE "Id" = ANY(affected) ORDER BY "Id" FOR UPDATE;
                        UPDATE romd."Libraries"
                        SET "MaterializationRevision" = gen_random_uuid(),
                            "NeedsMaterialization" = "NeedsMaterialization" OR TG_OP <> 'INSERT',
                            "UpdatedAt" = greatest(observed, "UpdatedAt", "LastMaterializedAt" + 1)
                        WHERE "Id" = ANY(affected);
                        visited := visited || affected;
                        -- New Live rules edges lock the parent FOR SHARE. Read the next
                        -- level after locking this one so racing edges cannot miss the edit.
                        SELECT array_agg("Id") INTO affected FROM romd."Libraries"
                        WHERE "SourceLibraryId" = ANY(affected) AND NOT ("Id" = ANY(visited))
                            AND CASE WHEN pg_input_is_valid("ConfigurationJson", 'jsonb')
                                THEN "ConfigurationJson"::jsonb->'SourceMode' = '1'::jsonb ELSE false END;
                    END LOOP;
                    RETURN NULL;
                END;
                $$;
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
                """);
            migrationBuilder.DropTable(
                name: "LibraryDependencies",
                schema: "romd");

            migrationBuilder.DropColumn(
                name: "Role",
                schema: "romd",
                table: "LibraryCollectionSources");
        }
    }
}
