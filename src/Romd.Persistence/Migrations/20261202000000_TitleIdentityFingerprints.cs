using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

/// <summary>
///     Stored provider-identity fingerprints and the invalidations that make them stale. In any snapshot a row in
///     the fresh view equals the live facts. Every input change hides its affected rows in the writer's transaction.
/// </summary>
[DbContext(typeof(RomdDbContext))]
[Migration("20261202000000_TitleIdentityFingerprints")]
public sealed class TitleIdentityFingerprints : Migration
{
    // Reserve this two-int advisory lock family for fingerprint refresh. File publication uses family 147 and
    // can use any value in its second key. Writers share this guard and refresh tries it exclusively.
    private const string GuardKey = "151, 0";

    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            CREATE TABLE romd."TitleIdentityFingerprints" (
              "TitleId" integer NOT NULL,
              "PolicyVersion" text NULL,
              "Fingerprint" text NULL,
              "HasDatMatches" boolean NULL,
              CONSTRAINT "PK_TitleIdentityFingerprints" PRIMARY KEY ("TitleId"),
              CONSTRAINT "FK_TitleIdentityFingerprints_Titles_TitleId" FOREIGN KEY ("TitleId")
                REFERENCES romd."Titles" ("Id") ON DELETE CASCADE,
              CONSTRAINT "CK_TitleIdentityFingerprints_Fresh"
                CHECK (num_nulls("PolicyVersion", "Fingerprint", "HasDatMatches") IN (0, 3))
            );

            INSERT INTO romd."TitleIdentityFingerprints" ("TitleId") SELECT "Id" FROM romd."Titles";

            CREATE INDEX "IX_TitleIdentityFingerprints_Populated"
                ON romd."TitleIdentityFingerprints" ("TitleId") WHERE "Fingerprint" IS NOT NULL;

            -- A writer only inserts its own key. An invalidation never waits for another writer's cache row or
            -- locks the title through a foreign key. Refresh removes these markers under the exclusive guard.
            CREATE TABLE romd."TitleIdentityFingerprintInvalidations" (
              "TitleId" integer NOT NULL,
              "WriterXid" xid8 NOT NULL,
              CONSTRAINT "PK_TitleIdentityFingerprintInvalidations" PRIMARY KEY ("TitleId", "WriterXid")
            );

            CREATE VIEW romd."FreshTitleIdentityFingerprints" WITH (security_invoker = true) AS
              SELECT stored."TitleId", stored."PolicyVersion", stored."Fingerprint", stored."HasDatMatches"
              FROM romd."TitleIdentityFingerprints" stored
              WHERE stored."Fingerprint" IS NOT NULL
                AND NOT EXISTS (
                  SELECT FROM romd."TitleIdentityFingerprintInvalidations" invalidation
                  WHERE invalidation."TitleId" = stored."TitleId");
            """);

        // The only copy of the encoding. It is the set-based function's previous body plus the DAT match flag.
        migrationBuilder.Sql("""
            CREATE FUNCTION romd.provider_identity_fingerprints_live(title_ids integer[], policy_version text)
             RETURNS TABLE ("TitleId" integer, "Fingerprint" text, "HasDatMatches" boolean)
             LANGUAGE sql
             STABLE
            AS $function$
              SELECT t."Id", encode(sha256(convert_to((jsonb_build_object(
                'Encoding', 'identity-db-1', 'Policy', policy_version,
                'Name', t."Name", 'Platform', jsonb_build_array(p."Name", p."ShortName"),
                'Local', COALESCE((
                  SELECT jsonb_agg(jsonb_build_array(e.name, e.year) ORDER BY e.name COLLATE "C", e.year COLLATE "C")
                  FROM (
                    SELECT DISTINCT g."Name" AS name, g."Year" AS year
                    FROM romd."TitleSourceLinks" l
                    JOIN romd."SourceEntries" s ON s."Id" = l."SourceEntryId"
                    JOIN romd."CatalogSources" c ON c."Id" = s."CatalogSourceId" AND c."Status" = 'Active'
                    JOIN romd."DatGames" g ON g."SourceEntryId" = l."SourceEntryId"
                    JOIN romd."DatFiles" d ON d."Id" = g."DatFileId" AND d."Lifecycle" = 'Active'
                    WHERE l."TitleId" = t."Id" AND NOT g."IsBios"
                  ) e
                ), '[]'::jsonb),
                'Confirmed', COALESCE((
                  SELECT jsonb_agg(jsonb_build_array(e."Provider", e."ExternalId") ORDER BY e."Provider" COLLATE "C")
                  FROM romd."TitleExternalIds" e WHERE e."TitleId" = t."Id" AND e."IsConfirmed"
                ), '[]'::jsonb)
              ) || CASE WHEN dat.matches IS NULL THEN '{}'::jsonb
                        ELSE jsonb_build_object('DatMatches', dat.matches) END)::text, 'UTF8')), 'hex'),
                dat.matches IS NOT NULL
              FROM romd."Titles" t JOIN romd."Platforms" p ON p."Id" = t."PlatformId"
              CROSS JOIN LATERAL (
                SELECT jsonb_agg(jsonb_build_array(m."DatFileId", m."GameId", m."RomFileId")
                  ORDER BY m."DatFileId", m."GameId", m."RomFileId") AS matches
                FROM romd.provider_identity_dat_matches(t."Id") m
              ) dat
              WHERE t."Id" = ANY(title_ids);
            $function$;
            """);

        // Compute the remaining titles in one live batch, including when every row is stale at rollout.
        migrationBuilder.Sql("""
            CREATE OR REPLACE FUNCTION romd.provider_identity_fingerprints(title_ids integer[], policy_version text)
             RETURNS TABLE ("TitleId" integer, "Fingerprint" text)
             LANGUAGE sql
             STABLE
            AS $function$
              WITH candidates AS MATERIALIZED (
                SELECT t."Id", stored."Fingerprint"
                FROM romd."Titles" t
                LEFT JOIN romd."FreshTitleIdentityFingerprints" stored
                  ON stored."TitleId" = t."Id" AND stored."PolicyVersion" = policy_version
                WHERE t."Id" = ANY(title_ids)
              )
              SELECT "Id", "Fingerprint" FROM candidates WHERE "Fingerprint" IS NOT NULL
              UNION ALL
              SELECT live."TitleId", live."Fingerprint"
              FROM (
                SELECT array_agg("Id") AS ids FROM candidates WHERE "Fingerprint" IS NULL
                HAVING count(*) > 0
              ) missing
              CROSS JOIN LATERAL romd.provider_identity_fingerprints_live(missing.ids, policy_version) live;
            $function$;

            CREATE OR REPLACE FUNCTION romd.provider_identity_fingerprint(title_id integer, policy_version text)
             RETURNS text
             LANGUAGE sql
             STABLE
            AS $function$
              SELECT COALESCE(
                (SELECT stored."Fingerprint" FROM romd."FreshTitleIdentityFingerprints" stored
                  WHERE stored."TitleId" = title_id AND stored."PolicyVersion" = policy_version),
                (SELECT live."Fingerprint" FROM romd.provider_identity_fingerprints_live(ARRAY[title_id], policy_version) live));
            $function$;
            """);

        migrationBuilder.Sql($$"""
            CREATE FUNCTION romd.title_identity_try_lock_refresh()
             RETURNS boolean
             LANGUAGE plpgsql
            AS $function$
            BEGIN
              IF current_setting('transaction_isolation') <> 'read committed' THEN
                RAISE EXCEPTION 'Fingerprint refresh requires a read committed transaction';
              END IF;
              RETURN pg_try_advisory_xact_lock({{GuardKey}});
            END
            $function$;

            -- PL/pgSQL reads the graph after this shared lock is acquired. Read committed gives those reads a
            -- new snapshot when a refresh has just committed. A fixed snapshot could miss the value it published
            -- or links from an input to the title.
            CREATE FUNCTION romd.title_identity_input_guard()
             RETURNS boolean
             LANGUAGE plpgsql
            AS $function$
            BEGIN
              IF current_setting('transaction_isolation') <> 'read committed' THEN
                RAISE EXCEPTION 'Fingerprint inputs require a read committed transaction';
              END IF;
              PERFORM pg_advisory_xact_lock_shared({{GuardKey}});
              RETURN (SELECT "TitleId" FROM romd."TitleIdentityFingerprints"
                WHERE "Fingerprint" IS NOT NULL ORDER BY "TitleId" LIMIT 1) IS NOT NULL;
            END
            $function$;

            -- Take the shared guard before title deletion can lock a fingerprint row by cascade. The refresh
            -- owns only cache rows and can read title and input rows without locking them.
            CREATE FUNCTION romd.title_identity_title_deleting()
             RETURNS trigger
             LANGUAGE plpgsql
            AS $function$
            BEGIN
              PERFORM pg_advisory_xact_lock_shared({{GuardKey}});
              RETURN NULL;
            END
            $function$;

            CREATE FUNCTION romd.title_identity_fingerprints_mark_stale(title_ids integer[])
             RETURNS void
             LANGUAGE plpgsql
            AS $function$
            BEGIN
              INSERT INTO romd."TitleIdentityFingerprintInvalidations" ("TitleId", "WriterXid")
              SELECT fresh."TitleId", pg_current_xact_id()
              FROM romd."FreshTitleIdentityFingerprints" fresh
              WHERE fresh."TitleId" = ANY(title_ids)
              ON CONFLICT DO NOTHING;
            END
            $function$;

            -- Every title whose fingerprint can read these rows, by joins alone. It ignores the filters the
            -- fingerprint applies to other rows (status, lifecycle, platform, hash), because another transaction
            -- can change those without this one seeing it. A title reads a release through its source entry, and
            -- reads every release that declares a ROM one of its own releases declares.
            CREATE FUNCTION romd.title_identity_reachable_titles(
              source_ids integer[], entry_ids integer[], game_ids integer[], rom_ids integer[])
             RETURNS integer[]
             LANGUAGE sql
             STABLE
            AS $function$
              WITH changed_entries AS (
                SELECT unnest(entry_ids) AS "Id"
                UNION
                SELECT e."Id" FROM romd."SourceEntries" e WHERE e."CatalogSourceId" = ANY(source_ids)
              ), games AS (
                SELECT g."Id", g."SourceEntryId" FROM romd."DatGames" g WHERE g."Id" = ANY(game_ids)
                UNION
                SELECT g."Id", g."SourceEntryId"
                FROM changed_entries JOIN romd."DatGames" g ON g."SourceEntryId" = changed_entries."Id"
              ), roms AS (
                SELECT unnest(rom_ids) AS "Id"
                UNION
                SELECT declared."RomFileId" FROM games JOIN romd."DatRoms" declared ON declared."DatGameId" = games."Id"
                WHERE declared."RomFileId" IS NOT NULL
              ), entries AS (
                SELECT changed_entries."Id" FROM changed_entries
                UNION
                SELECT games."SourceEntryId" FROM games
                UNION
                SELECT owner."SourceEntryId"
                FROM roms
                JOIN romd."DatRoms" declared ON declared."RomFileId" = roms."Id"
                JOIN romd."DatGames" owner ON owner."Id" = declared."DatGameId"
              )
              SELECT COALESCE(array_agg(DISTINCT link."TitleId"), '{}')
              FROM entries JOIN romd."TitleSourceLinks" link ON link."SourceEntryId" = entries."Id";
            $function$;
            """);

        migrationBuilder.Sql("""
            CREATE FUNCTION romd.title_identity_title_added()
             RETURNS trigger
             LANGUAGE plpgsql
            AS $function$
            BEGIN
              INSERT INTO romd."TitleIdentityFingerprints" ("TitleId") SELECT added."Id" FROM new_rows added;
              RETURN NULL;
            END
            $function$;

            -- Row triggers. OLD and NEW are null for the event that has no such row.
            CREATE FUNCTION romd.title_identity_input_changed()
             RETURNS trigger
             LANGUAGE plpgsql
            AS $function$
            DECLARE
              titles integer[] := '{}';
              sources integer[] := '{}';
              entries integer[] := '{}';
              roms integer[] := '{}';
            BEGIN
              IF NOT romd.title_identity_input_guard() THEN RETURN NULL; END IF;
              CASE TG_TABLE_NAME
                WHEN 'Titles' THEN
                  titles := ARRAY[OLD."Id", NEW."Id"];
                WHEN 'Platforms' THEN
                  titles := ARRAY(SELECT t."Id" FROM romd."Titles" t WHERE t."PlatformId" IN (OLD."Id", NEW."Id"));
                WHEN 'TitleExternalIds' THEN
                  titles := ARRAY[OLD."TitleId", NEW."TitleId"];
                WHEN 'SourceEntries' THEN
                  entries := ARRAY[OLD."Id", NEW."Id"];
                WHEN 'CatalogSources' THEN
                  sources := ARRAY[OLD."Id", NEW."Id"];
                WHEN 'Roms' THEN
                  roms := ARRAY[OLD."Id", NEW."Id"];
              END CASE;
              IF cardinality(sources || entries || roms) > 0 THEN
                titles := titles || romd.title_identity_reachable_titles(sources, entries, '{}', roms);
              END IF;
              PERFORM romd.title_identity_fingerprints_mark_stale(titles);
              RETURN NULL;
            END
            $function$;

            -- Activation changes whole versions. Stream the affected links into the invalidation table instead
            -- of packing every title into an array and searching the fresh view again by that array.
            CREATE FUNCTION romd.title_identity_input_dat_file_changed()
             RETURNS trigger
             LANGUAGE plpgsql
            AS $function$
            BEGIN
              IF NOT romd.title_identity_input_guard() THEN RETURN NULL; END IF;
              WITH releases AS MATERIALIZED (
                SELECT g."Id", g."SourceEntryId" FROM romd."DatGames" g
                WHERE g."DatFileId" IN (OLD."Id", NEW."Id")
              ), changed_roms AS (
                SELECT DISTINCT own."RomFileId"
                FROM releases JOIN romd."DatRoms" own ON own."DatGameId" = releases."Id"
                WHERE own."RomFileId" IS NOT NULL
              ), entries AS (
                SELECT "SourceEntryId" FROM releases
                UNION
                SELECT competing."SourceEntryId"
                FROM changed_roms
                JOIN romd."DatRoms" other ON other."RomFileId" = changed_roms."RomFileId"
                JOIN romd."DatGames" competing ON competing."Id" = other."DatGameId"
              )
              INSERT INTO romd."TitleIdentityFingerprintInvalidations" ("TitleId", "WriterXid")
              SELECT DISTINCT fresh."TitleId", pg_current_xact_id()
              FROM entries JOIN romd."TitleSourceLinks" link ON link."SourceEntryId" = entries."SourceEntryId"
              JOIN romd."FreshTitleIdentityFingerprints" fresh ON fresh."TitleId" = link."TitleId"
              ON CONFLICT DO NOTHING;
              RETURN NULL;
            END
            $function$;

            -- Statement triggers for the writers that change many rows at once.
            CREATE FUNCTION romd.title_identity_input_rows_changed()
             RETURNS trigger
             LANGUAGE plpgsql
            AS $function$
            DECLARE
              titles integer[] := '{}';
            BEGIN
              IF NOT romd.title_identity_input_guard() THEN RETURN NULL; END IF;
              IF TG_OP <> 'INSERT' THEN
                titles := ARRAY(SELECT link."TitleId" FROM old_rows link);
              END IF;
              IF TG_OP <> 'DELETE' THEN
                titles := titles || ARRAY(SELECT link."TitleId" FROM new_rows link);
              END IF;
              PERFORM romd.title_identity_fingerprints_mark_stale(titles);
              RETURN NULL;
            END
            $function$;

            -- DAT parsing and cleanup write releases in batches. Compute affected titles once per batch.
            CREATE FUNCTION romd.title_identity_input_dat_games_changed()
             RETURNS trigger
             LANGUAGE plpgsql
            AS $function$
            DECLARE
              titles integer[];
              entries integer[] := '{}';
              games integer[] := '{}';
            BEGIN
              IF NOT romd.title_identity_input_guard() THEN RETURN NULL; END IF;
              IF TG_OP = 'INSERT' THEN
                -- A new release has no ROM declarations yet, so only its source entry's title reads it.
                titles := ARRAY(SELECT DISTINCT link."TitleId" FROM new_rows added
                  JOIN romd."TitleSourceLinks" link ON link."SourceEntryId" = added."SourceEntryId"
                  WHERE NOT added."IsBios");
              ELSIF TG_OP = 'DELETE' THEN
                entries := ARRAY(SELECT DISTINCT deleted."SourceEntryId" FROM old_rows deleted WHERE NOT deleted."IsBios");
              ELSE
                SELECT array_agg(DISTINCT changed.entry_id), array_agg(DISTINCT changed.game_id)
                INTO entries, games
                FROM old_rows prior FULL JOIN new_rows current_row USING ("Id")
                CROSS JOIN LATERAL (VALUES (prior."SourceEntryId", prior."Id"),
                  (current_row."SourceEntryId", current_row."Id")) changed(entry_id, game_id)
                WHERE changed.game_id IS NOT NULL
                  AND (prior."IsBios" = false OR current_row."IsBios" = false)
                  AND (prior."Id", prior."SourceEntryId", prior."DatFileId", prior."Name", prior."Year", prior."IsBios")
                    IS DISTINCT FROM (current_row."Id", current_row."SourceEntryId", current_row."DatFileId",
                      current_row."Name", current_row."Year", current_row."IsBios");
              END IF;
              PERFORM romd.title_identity_fingerprints_mark_stale(COALESCE(titles,
                romd.title_identity_reachable_titles('{}', entries, games, '{}')));
              RETURN NULL;
            END
            $function$;

            -- Ingest links all declarations for one ROM in one UPDATE. Reach that ROM's owners once, even when
            -- the statement links many declarations. An unlinked declaration cannot contribute any evidence.
            CREATE FUNCTION romd.title_identity_input_dat_roms_changed()
             RETURNS trigger
             LANGUAGE plpgsql
            AS $function$
            DECLARE
              games integer[];
              roms integer[];
            BEGIN
              IF TG_OP = 'UPDATE' THEN
                SELECT array_agg(DISTINCT changed.game_id), array_agg(DISTINCT changed.rom_id)
                INTO games, roms
                FROM old_rows prior FULL JOIN new_rows current_row USING ("Id")
                CROSS JOIN LATERAL (VALUES (prior."DatGameId", prior."RomFileId"),
                  (current_row."DatGameId", current_row."RomFileId")) changed(game_id, rom_id)
                WHERE changed.rom_id IS NOT NULL
                  AND (prior."DatGameId", prior."RomFileId", prior."Sha1") IS DISTINCT FROM
                      (current_row."DatGameId", current_row."RomFileId", current_row."Sha1");
              ELSIF TG_OP = 'INSERT' THEN
                SELECT array_agg(DISTINCT "DatGameId"), array_agg(DISTINCT "RomFileId") INTO games, roms
                FROM new_rows WHERE "RomFileId" IS NOT NULL;
              ELSE
                SELECT array_agg(DISTINCT "DatGameId"), array_agg(DISTINCT "RomFileId") INTO games, roms
                FROM old_rows WHERE "RomFileId" IS NOT NULL;
              END IF;
              IF games IS NULL OR NOT romd.title_identity_input_guard() THEN RETURN NULL; END IF;
              PERFORM romd.title_identity_fingerprints_mark_stale(ARRAY(
                SELECT link."TitleId"
                FROM romd."DatGames" release
                JOIN romd."TitleSourceLinks" link ON link."SourceEntryId" = release."SourceEntryId"
                WHERE release."Id" = ANY(games)
                UNION
                SELECT link."TitleId"
                FROM romd."DatRoms" declared
                JOIN romd."DatGames" release ON release."Id" = declared."DatGameId"
                JOIN romd."TitleSourceLinks" link ON link."SourceEntryId" = release."SourceEntryId"
                WHERE declared."RomFileId" = ANY(roms)));
              RETURN NULL;
            END
            $function$;
            """);

        migrationBuilder.Sql(string.Join('\n', Triggers.Select(trigger => trigger.Create)));

        migrationBuilder.Sql("""
            REVOKE ALL ON romd."TitleIdentityFingerprints", romd."TitleIdentityFingerprintInvalidations",
                romd."FreshTitleIdentityFingerprints" FROM PUBLIC;
            REVOKE EXECUTE ON FUNCTION romd.title_identity_try_lock_refresh() FROM PUBLIC;

            DO $grants$
            BEGIN
              IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_admin') THEN
                REVOKE ALL ON romd."TitleIdentityFingerprints", romd."TitleIdentityFingerprintInvalidations",
                  romd."FreshTitleIdentityFingerprints" FROM romd_admin;
                GRANT SELECT ON romd."TitleIdentityFingerprints", romd."TitleIdentityFingerprintInvalidations",
                  romd."FreshTitleIdentityFingerprints" TO romd_admin;
                GRANT INSERT ("TitleId") ON romd."TitleIdentityFingerprints" TO romd_admin;
                GRANT INSERT ON romd."TitleIdentityFingerprintInvalidations" TO romd_admin;
              END IF;
              IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_consumer') THEN
                REVOKE ALL ON romd."TitleIdentityFingerprints", romd."TitleIdentityFingerprintInvalidations",
                  romd."FreshTitleIdentityFingerprints" FROM romd_consumer;
                GRANT SELECT ON romd."TitleIdentityFingerprints", romd."TitleIdentityFingerprintInvalidations",
                  romd."FreshTitleIdentityFingerprints" TO romd_consumer;
              END IF;
              IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'romd_worker') THEN
                REVOKE ALL ON romd."TitleIdentityFingerprints", romd."TitleIdentityFingerprintInvalidations",
                  romd."FreshTitleIdentityFingerprints" FROM romd_worker;
                GRANT SELECT ON romd."TitleIdentityFingerprints", romd."TitleIdentityFingerprintInvalidations",
                  romd."FreshTitleIdentityFingerprints" TO romd_worker;
                GRANT INSERT ("TitleId"), UPDATE ("PolicyVersion", "Fingerprint", "HasDatMatches")
                  ON romd."TitleIdentityFingerprints" TO romd_worker;
                GRANT INSERT, DELETE ON romd."TitleIdentityFingerprintInvalidations" TO romd_worker;
                GRANT EXECUTE ON FUNCTION romd.title_identity_try_lock_refresh() TO romd_worker;
              END IF;
            END
            $grants$;
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql(string.Join('\n', Triggers.Select(trigger => trigger.Drop)));
        migrationBuilder.Sql("""
            DROP FUNCTION romd.title_identity_input_rows_changed();
            DROP FUNCTION romd.title_identity_input_changed();
            DROP FUNCTION romd.title_identity_input_dat_file_changed();
            DROP FUNCTION romd.title_identity_input_dat_games_changed();
            DROP FUNCTION romd.title_identity_input_dat_roms_changed();
            DROP FUNCTION romd.title_identity_input_guard();
            DROP FUNCTION romd.title_identity_title_added();
            DROP FUNCTION romd.title_identity_title_deleting();
            DROP FUNCTION romd.title_identity_try_lock_refresh();
            DROP FUNCTION romd.title_identity_reachable_titles(integer[], integer[], integer[], integer[]);
            DROP FUNCTION romd.title_identity_fingerprints_mark_stale(integer[]);
            DROP FUNCTION romd.provider_identity_fingerprints(integer[], text);
            """);
        migrationBuilder.Sql(HashBackedDatProviderIdentity.HashBackedFingerprintSql);
        migrationBuilder.Sql(SetBasedProviderIdentityFingerprints.FingerprintsSql);
        migrationBuilder.Sql("""
            DROP FUNCTION romd.provider_identity_fingerprints_live(integer[], text);
            DROP VIEW romd."FreshTitleIdentityFingerprints";
            DROP TABLE romd."TitleIdentityFingerprintInvalidations";
            DROP TABLE romd."TitleIdentityFingerprints";
            """);
    }

    // A row filter names only the changed row's own values. A BIOS release and an unconfirmed external ID never
    // reach a fingerprint, whatever any other row says.
    private static readonly (string Create, string Drop)[] Triggers =
    [
        Statement("Titles", "title_added", "INSERT", "NEW TABLE AS new_rows", "title_identity_title_added"),
        Trigger("Titles", "title_deleting",
            """BEFORE DELETE ON romd."Titles" FOR EACH STATEMENT EXECUTE FUNCTION romd.title_identity_title_deleting()"""),
        RowUpdate("Titles", ["Id", "Name", "PlatformId"]),
        RowUpdate("Platforms", ["Id", "Name", "ShortName"]),
        Statement("TitleSourceLinks", "input_insert", "INSERT", "NEW TABLE AS new_rows"),
        Statement("TitleSourceLinks", "input_update", "UPDATE", "OLD TABLE AS old_rows NEW TABLE AS new_rows"),
        Statement("TitleSourceLinks", "input_delete", "DELETE", "OLD TABLE AS old_rows"),
        Row("TitleExternalIds", "input_insert", "INSERT", """NEW."IsConfirmed" """),
        RowUpdate("TitleExternalIds", ["TitleId", "Provider", "ExternalId", "IsConfirmed"], """(OLD."IsConfirmed" OR NEW."IsConfirmed")"""),
        Row("TitleExternalIds", "input_delete", "DELETE", """OLD."IsConfirmed" """),
        Statement("DatGames", "input_insert", "INSERT", "NEW TABLE AS new_rows", "title_identity_input_dat_games_changed"),
        Statement("DatGames", "input_update", "UPDATE", "OLD TABLE AS old_rows NEW TABLE AS new_rows", "title_identity_input_dat_games_changed"),
        Statement("DatGames", "input_delete", "DELETE", "OLD TABLE AS old_rows", "title_identity_input_dat_games_changed"),
        Statement("DatRoms", "input_insert", "INSERT", "NEW TABLE AS new_rows", "title_identity_input_dat_roms_changed"),
        Statement("DatRoms", "input_update", "UPDATE", "OLD TABLE AS old_rows NEW TABLE AS new_rows", "title_identity_input_dat_roms_changed"),
        Statement("DatRoms", "input_delete", "DELETE", "OLD TABLE AS old_rows", "title_identity_input_dat_roms_changed"),
        RowUpdate("DatFiles", ["Id", "Lifecycle", "PlatformId"], """(OLD."Lifecycle" = 'Active' OR NEW."Lifecycle" = 'Active')""",
            function: "title_identity_input_dat_file_changed"),
        RowUpdate("SourceEntries", ["Id", "CatalogSourceId"]),
        RowUpdate("CatalogSources", ["Id", "Status"]),
        RowUpdate("Roms", ["Id", "Sha1"])
    ];

    private static (string, string) Statement(string table, string name, string @event, string rows,
        string function = "title_identity_input_rows_changed") => Trigger(table, name,
        $"AFTER {@event} ON romd.\"{table}\" REFERENCING {rows} FOR EACH STATEMENT EXECUTE FUNCTION romd.{function}()");

    private static (string, string) Row(string table, string name, string @event, string when,
        string function = "title_identity_input_changed") => Trigger(table, name,
        $"AFTER {@event} ON romd.\"{table}\" FOR EACH ROW WHEN ({when.Trim()}) EXECUTE FUNCTION romd.{function}()");

    private static (string, string) RowUpdate(string table, string[] columns, string? when = null,
        string function = "title_identity_input_changed")
    {
        string Values(string row) => string.Join(", ", columns.Select(column => $"{row}.\"{column}\""));
        var changed = $"({Values("OLD")}) IS DISTINCT FROM ({Values("NEW")})";
        return Row(table, "input_update", "UPDATE OF " + string.Join(", ", columns.Select(column => $"\"{column}\"")),
            when is null ? changed : $"{changed} AND {when}", function);
    }

    private static (string, string) Trigger(string table, string name, string definition) => (
        $"CREATE TRIGGER title_identity_{name} {definition};",
        $"DROP TRIGGER title_identity_{name} ON romd.\"{table}\";");
}
