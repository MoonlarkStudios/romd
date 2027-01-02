using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class CollectionBundles : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "Bundles",
                schema: "romd",
                columns: table => new
                {
                    Id = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    Name = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    Revision = table.Column<Guid>(type: "uuid", nullable: false, defaultValueSql: "gen_random_uuid()"),
                    CreatedAt = table.Column<long>(type: "bigint", nullable: false),
                    CreatedByUserId = table.Column<Guid>(type: "uuid", nullable: false),
                    UpdatedAt = table.Column<long>(type: "bigint", nullable: true),
                    UpdatedByUserId = table.Column<Guid>(type: "uuid", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Bundles", x => x.Id);
                    table.CheckConstraint("CK_Bundles_Name", "btrim(\"Name\") <> ''");
                });

            migrationBuilder.CreateTable(
                name: "BundleCollections",
                schema: "romd",
                columns: table => new
                {
                    BundleId = table.Column<int>(type: "integer", nullable: false),
                    CollectionId = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_BundleCollections", x => new { x.BundleId, x.CollectionId });
                    table.ForeignKey(
                        name: "FK_BundleCollections_Bundles_BundleId",
                        column: x => x.BundleId,
                        principalSchema: "romd",
                        principalTable: "Bundles",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_BundleCollections_Collection",
                        column: x => x.CollectionId,
                        principalSchema: "romd",
                        principalTable: "Collections",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "LibraryBundles",
                schema: "romd",
                columns: table => new
                {
                    LibraryId = table.Column<int>(type: "integer", nullable: false),
                    BundleId = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_LibraryBundles", x => new { x.LibraryId, x.BundleId });
                    table.ForeignKey(
                        name: "FK_LibraryBundles_Bundle",
                        column: x => x.BundleId,
                        principalSchema: "romd",
                        principalTable: "Bundles",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_LibraryBundles_Libraries_LibraryId",
                        column: x => x.LibraryId,
                        principalSchema: "romd",
                        principalTable: "Libraries",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_BundleCollections_CollectionId_BundleId",
                schema: "romd",
                table: "BundleCollections",
                columns: new[] { "CollectionId", "BundleId" });

            migrationBuilder.CreateIndex(
                name: "IX_Bundles_Name_Id",
                schema: "romd",
                table: "Bundles",
                columns: new[] { "Name", "Id" });

            migrationBuilder.CreateIndex(
                name: "IX_LibraryBundles_BundleId_LibraryId",
                schema: "romd",
                table: "LibraryBundles",
                columns: new[] { "BundleId", "LibraryId" });

            // Role 0 is Include. Deduplicate paths without merging distinct authored roles.
            migrationBuilder.Sql("""
                CREATE VIEW romd."EffectiveLibraryCollectionSources" AS
                SELECT "LibraryId", "CollectionId", "Role" FROM romd."LibraryCollectionSources"
                UNION
                SELECT l."LibraryId", m."CollectionId", 0 AS "Role"
                FROM romd."LibraryBundles" l
                JOIN romd."BundleCollections" m ON m."BundleId" = l."BundleId";
                """);
            migrationBuilder.Sql(SelectionChanged(useBundles: true));
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(SelectionChanged(useBundles: false));
            migrationBuilder.Sql("""DROP VIEW romd."EffectiveLibraryCollectionSources";""");

            migrationBuilder.DropTable(
                name: "BundleCollections",
                schema: "romd");

            migrationBuilder.DropTable(
                name: "LibraryBundles",
                schema: "romd");

            migrationBuilder.DropTable(
                name: "Bundles",
                schema: "romd");
        }

        // Frozen copy of the UnifiedLibraryInputs trigger. Only the reverse lookup changes.
        private static string SelectionChanged(bool useBundles)
        {
            string sources = useBundles ? "EffectiveLibraryCollectionSources" : "LibraryCollectionSources";
            return $$"""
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
                FROM romd."{{sources}}" WHERE "CollectionId" = ANY(changed);
                WHILE cardinality(affected) > 0 LOOP
                    PERFORM "Id" FROM romd."Libraries" WHERE "Id" = ANY(affected) ORDER BY "Id" FOR UPDATE;
                    UPDATE romd."Libraries"
                    SET "MaterializationRevision" = gen_random_uuid(),
                        "NeedsMaterialization" = "NeedsMaterialization" OR TG_OP <> 'INSERT'
                            OR EXISTS (SELECT 1 FROM romd."{{sources}}" s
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
            """;
        }
    }
}
