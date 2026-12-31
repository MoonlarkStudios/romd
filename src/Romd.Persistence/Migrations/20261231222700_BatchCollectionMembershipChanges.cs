using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

[DbContext(typeof(RomdDbContext))]
[Migration("20261231222700_BatchCollectionMembershipChanges")]
public sealed class BatchCollectionMembershipChanges : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql(SelectionChanged(batch: true));
        migrationBuilder.Sql("""
            DROP TRIGGER collection_selection_changed ON romd."CollectionItems";
            CREATE TRIGGER collection_selection_insert AFTER INSERT ON romd."CollectionItems"
                REFERENCING NEW TABLE AS changed_rows
                FOR EACH STATEMENT EXECUTE FUNCTION romd.collection_selection_changed();
            CREATE TRIGGER collection_selection_delete AFTER DELETE ON romd."CollectionItems"
                REFERENCING OLD TABLE AS changed_rows
                FOR EACH STATEMENT EXECUTE FUNCTION romd.collection_selection_changed();
            CREATE TRIGGER collection_selection_changed AFTER UPDATE OF "CollectionId", "TitleId" ON romd."CollectionItems"
                FOR EACH ROW EXECUTE FUNCTION romd.collection_selection_changed();
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DROP TRIGGER collection_selection_insert ON romd."CollectionItems";
            DROP TRIGGER collection_selection_delete ON romd."CollectionItems";
            DROP TRIGGER collection_selection_changed ON romd."CollectionItems";
            CREATE TRIGGER collection_selection_changed
                AFTER INSERT OR DELETE OR UPDATE OF "CollectionId", "TitleId" ON romd."CollectionItems"
                FOR EACH ROW EXECUTE FUNCTION romd.collection_selection_changed();
            """);
        migrationBuilder.Sql(SelectionChanged(batch: false));
    }

    // Frozen CollectionBundles propagation. Transition tables cover inserts and deletes,
    // while a title move still needs both row images and must ignore no-op updates.
    private static string SelectionChanged(bool batch)
    {
        string collect = batch ? """
                IF TG_OP = 'UPDATE' THEN
                    IF NEW."TitleId" = OLD."TitleId" AND NEW."CollectionId" = OLD."CollectionId" THEN
                        RETURN NULL;
                    END IF;
                    changed := ARRAY[OLD."CollectionId", NEW."CollectionId"];
                ELSE
                    SELECT array_agg(DISTINCT "CollectionId") INTO changed FROM changed_rows;
                    IF changed IS NULL THEN RETURN NULL; END IF;
                END IF;
                -- Keep the FK's key-share locks compatible while locking parents in a stable order.
                PERFORM "Id" FROM romd."Collections" WHERE "Id" = ANY(changed) ORDER BY "Id" FOR NO KEY UPDATE;
            """ : """
                IF TG_OP = 'UPDATE' AND NEW."TitleId" = OLD."TitleId" AND NEW."CollectionId" = OLD."CollectionId" THEN
                    RETURN NULL;
                END IF;
                changed := CASE TG_OP
                    WHEN 'INSERT' THEN ARRAY[NEW."CollectionId"]
                    WHEN 'DELETE' THEN ARRAY[OLD."CollectionId"]
                    ELSE ARRAY[OLD."CollectionId", NEW."CollectionId"] END;
            """;
        return $$"""
            CREATE OR REPLACE FUNCTION romd.collection_selection_changed() RETURNS trigger
            LANGUAGE plpgsql AS $$
            DECLARE
                changed integer[];
                affected integer[];
                visited integer[] := '{}';
                observed bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
            BEGIN
            {{collect}}
                UPDATE romd."Collections" SET "MembershipRevision" = gen_random_uuid()
                WHERE "Id" = ANY(changed);

                SELECT array_agg(DISTINCT "LibraryId") INTO affected
                FROM romd."EffectiveLibraryCollectionSources" WHERE "CollectionId" = ANY(changed);
                WHILE cardinality(affected) > 0 LOOP
                    PERFORM "Id" FROM romd."Libraries" WHERE "Id" = ANY(affected) ORDER BY "Id" FOR UPDATE;
                    UPDATE romd."Libraries"
                    SET "MaterializationRevision" = gen_random_uuid(),
                        "NeedsMaterialization" = "NeedsMaterialization" OR TG_OP <> 'INSERT'
                            OR EXISTS (SELECT 1 FROM romd."EffectiveLibraryCollectionSources" s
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
