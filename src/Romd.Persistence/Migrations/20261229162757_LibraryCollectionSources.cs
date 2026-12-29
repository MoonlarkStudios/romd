using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class LibraryCollectionSources : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "MembershipRevision",
                schema: "romd",
                table: "Collections",
                type: "uuid",
                nullable: false,
                defaultValueSql: "gen_random_uuid()");

            migrationBuilder.CreateTable(
                name: "LibraryCollectionSources",
                schema: "romd",
                columns: table => new
                {
                    LibraryId = table.Column<int>(type: "integer", nullable: false),
                    CollectionId = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_LibraryCollectionSources", x => new { x.LibraryId, x.CollectionId });
                    table.ForeignKey(
                        name: "FK_LibraryCollectionSources_Collection",
                        column: x => x.CollectionId,
                        principalSchema: "romd",
                        principalTable: "Collections",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_LibraryCollectionSources_Libraries_LibraryId",
                        column: x => x.LibraryId,
                        principalSchema: "romd",
                        principalTable: "Libraries",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_LibraryCollectionSources_CollectionId_LibraryId",
                schema: "romd",
                table: "LibraryCollectionSources",
                columns: new[] { "CollectionId", "LibraryId" });

            // Item rewrites also occur during title merges and cascades. Invalidate saved
            // selections in the writer's transaction, without touching published access.
            migrationBuilder.Sql("""
                CREATE FUNCTION romd.collection_selection_changed() RETURNS trigger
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
                CREATE TRIGGER collection_selection_changed
                AFTER INSERT OR DELETE OR UPDATE OF "CollectionId", "TitleId" ON romd."CollectionItems"
                FOR EACH ROW EXECUTE FUNCTION romd.collection_selection_changed();
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DROP TRIGGER collection_selection_changed ON romd."CollectionItems";
                DROP FUNCTION romd.collection_selection_changed();
                """);
            migrationBuilder.DropTable(
                name: "LibraryCollectionSources",
                schema: "romd");

            migrationBuilder.DropColumn(
                name: "MembershipRevision",
                schema: "romd",
                table: "Collections");
        }
    }
}
