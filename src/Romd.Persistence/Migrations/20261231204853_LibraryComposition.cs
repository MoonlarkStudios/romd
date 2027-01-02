using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Romd.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class LibraryComposition : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int[]>(
                name: "SkippedCollectionIds",
                schema: "romd",
                table: "LibraryBundles",
                type: "integer[]",
                nullable: false,
                defaultValueSql: "ARRAY[]::integer[]");

            migrationBuilder.AddColumn<string>(
                name: "PublishedExceptionsJson",
                schema: "romd",
                table: "Libraries",
                type: "jsonb",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "PublishedLibraryShelves",
                schema: "romd",
                columns: table => new
                {
                    LibraryId = table.Column<int>(type: "integer", nullable: false),
                    CollectionId = table.Column<int>(type: "integer", nullable: false),
                    Name = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    Description = table.Column<string>(type: "character varying(2000)", maxLength: 2000, nullable: true),
                    CoverMediaId = table.Column<int>(type: "integer", nullable: true),
                    PlatformId = table.Column<int>(type: "integer", nullable: true),
                    SortOrder = table.Column<int>(type: "integer", nullable: false),
                    IsFeatured = table.Column<bool>(type: "boolean", nullable: false),
                    TotalCount = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PublishedLibraryShelves", x => new { x.LibraryId, x.CollectionId });
                    table.ForeignKey(
                        name: "FK_PublishedLibraryShelves_Libraries_LibraryId",
                        column: x => x.LibraryId,
                        principalSchema: "romd",
                        principalTable: "Libraries",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_PublishedLibraryShelves_Platforms_PlatformId",
                        column: x => x.PlatformId,
                        principalSchema: "romd",
                        principalTable: "Platforms",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.SetNull);
                    table.ForeignKey(
                        name: "FK_PublishedLibraryShelves_TitleMedia_CoverMediaId",
                        column: x => x.CoverMediaId,
                        principalSchema: "romd",
                        principalTable: "TitleMedia",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.SetNull);
                });

            migrationBuilder.CreateTable(
                name: "PublishedLibraryShelfItems",
                schema: "romd",
                columns: table => new
                {
                    LibraryId = table.Column<int>(type: "integer", nullable: false),
                    CollectionId = table.Column<int>(type: "integer", nullable: false),
                    TitleId = table.Column<int>(type: "integer", nullable: false),
                    SortOrder = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PublishedLibraryShelfItems", x => new { x.LibraryId, x.CollectionId, x.TitleId });
                    table.ForeignKey(
                        name: "FK_PublishedLibraryShelfItems_PublishedLibraryShelves_LibraryI~",
                        columns: x => new { x.LibraryId, x.CollectionId },
                        principalSchema: "romd",
                        principalTable: "PublishedLibraryShelves",
                        principalColumns: new[] { "LibraryId", "CollectionId" },
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_PublishedLibraryShelfItems_Titles_TitleId",
                        column: x => x.TitleId,
                        principalSchema: "romd",
                        principalTable: "Titles",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_PublishedLibraryShelfItems_LibraryId_CollectionId_SortOrder~",
                schema: "romd",
                table: "PublishedLibraryShelfItems",
                columns: new[] { "LibraryId", "CollectionId", "SortOrder", "TitleId" });

            migrationBuilder.CreateIndex(
                name: "IX_PublishedLibraryShelfItems_TitleId_LibraryId",
                schema: "romd",
                table: "PublishedLibraryShelfItems",
                columns: new[] { "TitleId", "LibraryId" });

            migrationBuilder.CreateIndex(
                name: "IX_PublishedLibraryShelves_CoverMediaId",
                schema: "romd",
                table: "PublishedLibraryShelves",
                column: "CoverMediaId");

            migrationBuilder.CreateIndex(
                name: "IX_PublishedLibraryShelves_PlatformId",
                schema: "romd",
                table: "PublishedLibraryShelves",
                column: "PlatformId");

            migrationBuilder.Sql(LibraryCompositionPlatformSql.Up);
            migrationBuilder.Sql("""
                CREATE OR REPLACE VIEW romd."EffectiveLibraryCollectionSources" AS
                SELECT "LibraryId", "CollectionId", "Role" FROM romd."LibraryCollectionSources"
                UNION
                SELECT l."LibraryId", m."CollectionId", 0 AS "Role"
                FROM romd."LibraryBundles" l
                JOIN romd."BundleCollections" m ON m."BundleId" = l."BundleId"
                WHERE NOT (m."CollectionId" = ANY(l."SkippedCollectionIds"));

                -- Shelf-only edits invalidate an open review without withdrawing published access.
                CREATE FUNCTION romd.mark_draft_shelves() RETURNS trigger
                LANGUAGE plpgsql AS $body$
                DECLARE
                    affected integer[];
                    changed integer[];
                BEGIN
                    IF TG_TABLE_NAME = 'LibraryCollections' THEN
                        affected := CASE TG_OP
                            WHEN 'INSERT' THEN ARRAY[NEW."LibraryId"]
                            WHEN 'DELETE' THEN ARRAY[OLD."LibraryId"]
                            ELSE ARRAY[OLD."LibraryId", NEW."LibraryId"] END;
                    ELSE
                        IF TG_TABLE_NAME = 'Collections' THEN
                            changed := ARRAY[NEW."Id"];
                        ELSIF TG_OP = 'UPDATE' THEN
                            -- Ignore private notes and rule flags. Large rearrangements should touch each library only once.
                            SELECT array_agg(DISTINCT id) INTO changed FROM (
                                SELECT unnest(ARRAY[o."CollectionId", n."CollectionId"]) AS id
                                FROM old_rows o FULL JOIN new_rows n ON n."Id" = o."Id"
                                WHERE (o."CollectionId", o."TitleId", o."SortOrder")
                                    IS DISTINCT FROM (n."CollectionId", n."TitleId", n."SortOrder")
                            ) delta;
                        ELSE
                            SELECT array_agg(DISTINCT "CollectionId") INTO changed FROM changed_rows;
                        END IF;
                        SELECT array_agg(DISTINCT "LibraryId") INTO affected
                        FROM romd."LibraryCollections" WHERE "CollectionId" = ANY(changed);
                    END IF;
                    IF cardinality(affected) > 0 THEN
                        PERFORM "Id" FROM romd."Libraries" WHERE "Id" = ANY(affected) ORDER BY "Id" FOR UPDATE;
                        UPDATE romd."Libraries"
                        SET "MaterializationRevision" = gen_random_uuid(),
                            "UpdatedAt" = greatest(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint,
                                                   "UpdatedAt", "LastMaterializedAt" + 1)
                        WHERE "Id" = ANY(affected);
                    END IF;
                    RETURN NULL;
                END
                $body$;
                CREATE TRIGGER draft_shelf_layout AFTER INSERT OR DELETE OR UPDATE OF "LibraryId","CollectionId","SortOrder","IsFeatured"
                    ON romd."LibraryCollections" FOR EACH ROW EXECUTE FUNCTION romd.mark_draft_shelves();
                CREATE TRIGGER draft_shelf_details AFTER UPDATE OF "Name","Description","CoverMediaId","PlatformId"
                    ON romd."Collections" FOR EACH ROW
                    WHEN ((OLD."Name", OLD."Description", OLD."CoverMediaId", OLD."PlatformId")
                        IS DISTINCT FROM (NEW."Name", NEW."Description", NEW."CoverMediaId", NEW."PlatformId"))
                    EXECUTE FUNCTION romd.mark_draft_shelves();
                CREATE TRIGGER draft_shelf_add AFTER INSERT ON romd."CollectionItems"
                    REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_draft_shelves();
                CREATE TRIGGER draft_shelf_remove AFTER DELETE ON romd."CollectionItems"
                    REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_draft_shelves();
                CREATE TRIGGER draft_shelf_edit AFTER UPDATE ON romd."CollectionItems"
                    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_draft_shelves();
                """);
            foreach (string table in new[] { "LibraryCollections", "CollectionItems" })
                foreach (string operation in new[] { "insert", "update", "delete", "truncate" })
                    migrationBuilder.Sql($"DROP TRIGGER library_browse_{operation} ON romd.\"{table}\";");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(LibraryCompositionPlatformSql.Down);
            migrationBuilder.Sql("""
                DROP TRIGGER draft_shelf_layout ON romd."LibraryCollections";
                DROP TRIGGER draft_shelf_details ON romd."Collections";
                DROP TRIGGER draft_shelf_add ON romd."CollectionItems";
                DROP TRIGGER draft_shelf_remove ON romd."CollectionItems";
                DROP TRIGGER draft_shelf_edit ON romd."CollectionItems";
                DROP FUNCTION romd.mark_draft_shelves();

                CREATE OR REPLACE VIEW romd."EffectiveLibraryCollectionSources" AS
                SELECT "LibraryId", "CollectionId", "Role" FROM romd."LibraryCollectionSources"
                UNION
                SELECT l."LibraryId", m."CollectionId", 0 AS "Role"
                FROM romd."LibraryBundles" l
                JOIN romd."BundleCollections" m ON m."BundleId" = l."BundleId";
                """);
            foreach (string table in new[] { "LibraryCollections", "CollectionItems" })
            {
                migrationBuilder.Sql($"""
                    CREATE TRIGGER library_browse_insert AFTER INSERT ON romd."{table}"
                    REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_library_browse_change();
                    CREATE TRIGGER library_browse_update AFTER UPDATE ON romd."{table}"
                    REFERENCING NEW TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_library_browse_change();
                    CREATE TRIGGER library_browse_delete AFTER DELETE ON romd."{table}"
                    REFERENCING OLD TABLE AS changed_rows FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_library_browse_change();
                    CREATE TRIGGER library_browse_truncate AFTER TRUNCATE ON romd."{table}"
                    FOR EACH STATEMENT EXECUTE FUNCTION romd.mark_library_browse_change();
                    """);
            }

            migrationBuilder.DropTable(
                name: "PublishedLibraryShelfItems",
                schema: "romd");

            migrationBuilder.DropTable(
                name: "PublishedLibraryShelves",
                schema: "romd");

            migrationBuilder.DropColumn(
                name: "SkippedCollectionIds",
                schema: "romd",
                table: "LibraryBundles");

            migrationBuilder.DropColumn(
                name: "PublishedExceptionsJson",
                schema: "romd",
                table: "Libraries");
        }
    }
}
