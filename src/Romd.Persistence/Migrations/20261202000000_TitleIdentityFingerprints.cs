using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Romd.Persistence.Migrations;

/// <summary>
///     A stored provider-identity fingerprint per title. A row is fresh when its three values are set and stale
///     when they are null; in any snapshot a fresh value equals the live one. Every change to a fingerprint input
///     marks the titles it can reach stale in the writer's transaction. Nothing writes a fresh value yet, so every
///     read still computes from live facts.
/// </summary>
[DbContext(typeof(RomdDbContext))]
[Migration("20261202000000_TitleIdentityFingerprints")]
public sealed class TitleIdentityFingerprints : Migration
{
    // Advisory lock (147, 0). A writer of a fingerprint input holds it shared from its trigger to its commit. A
    // refresh must hold it exclusively, by try-lock, from before it reads facts until it commits. A refresh then
    // sees every committed input, and no input changes under it. A counter on the row could not give that: a
    // writer whose trigger ran before another writer's link committed never learns which title to mark.
    private const string Guard = "PERFORM pg_advisory_xact_lock_shared(147, 0);";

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
              ) || COALESCE((
                SELECT jsonb_build_object('DatMatches', jsonb_agg(
                  jsonb_build_array(m."DatFileId", m."GameId", m."RomFileId")
                  ORDER BY m."DatFileId", m."GameId", m."RomFileId"))
                FROM romd.provider_identity_dat_matches(t."Id") m
                HAVING count(*) > 0
              ), '{}'::jsonb))::text, 'UTF8')), 'hex'),
                EXISTS (SELECT FROM romd.provider_identity_dat_matches(t."Id"))
              FROM romd."Titles" t JOIN romd."Platforms" p ON p."Id" = t."PlatformId"
              WHERE t."Id" = ANY(title_ids);
            $function$;
            """);

        // Stored when the row is fresh for this policy, live otherwise. The live call is inlined, so a stale title
        // costs what it did before plus one lookup of its row.
        migrationBuilder.Sql("""
            CREATE OR REPLACE FUNCTION romd.provider_identity_fingerprints(title_ids integer[], policy_version text)
             RETURNS TABLE ("TitleId" integer, "Fingerprint" text)
             LANGUAGE sql
             STABLE
            AS $function$
              SELECT t."Id", COALESCE(stored."Fingerprint", (
                SELECT live."Fingerprint"
                FROM romd.provider_identity_fingerprints_live(ARRAY[t."Id"], policy_version) live))
              FROM romd."Titles" t
              LEFT JOIN romd."TitleIdentityFingerprints" stored
                ON stored."TitleId" = t."Id" AND stored."PolicyVersion" = policy_version
              WHERE t."Id" = ANY(title_ids);
            $function$;

            CREATE OR REPLACE FUNCTION romd.provider_identity_fingerprint(title_id integer, policy_version text)
             RETURNS text
             LANGUAGE sql
             STABLE
            AS $function$
              SELECT stored_or_live."Fingerprint"
              FROM romd.provider_identity_fingerprints(ARRAY[title_id], policy_version) stored_or_live;
            $function$;
            """);

        // Fresh rows only, locked in title order. A stale row needs no write: the guard keeps a refresh from
        // running while this transaction is open. Deleting a title locks its row and then, by cascade, its
        // fingerprint row, so this takes the title's row first as well.
        migrationBuilder.Sql("""
            CREATE FUNCTION romd.title_identity_fingerprints_mark_stale(title_ids integer[])
             RETURNS void
             LANGUAGE plpgsql
            AS $function$
            DECLARE
              fresh integer[] := ARRAY(
                SELECT stored."TitleId" FROM romd."TitleIdentityFingerprints" stored
                WHERE stored."TitleId" = ANY(title_ids) AND stored."Fingerprint" IS NOT NULL);
            BEGIN
              IF cardinality(fresh) = 0 THEN
                RETURN;
              END IF;
              PERFORM FROM romd."Titles" title WHERE title."Id" = ANY(fresh) ORDER BY title."Id" FOR KEY SHARE;
              UPDATE romd."TitleIdentityFingerprints" stored
              SET "PolicyVersion" = NULL, "Fingerprint" = NULL, "HasDatMatches" = NULL
              FROM (
                SELECT fresh_row."TitleId" FROM romd."TitleIdentityFingerprints" fresh_row
                WHERE fresh_row."TitleId" = ANY(fresh) AND fresh_row."Fingerprint" IS NOT NULL
                ORDER BY fresh_row."TitleId"
                FOR NO KEY UPDATE
              ) locked
              WHERE stored."TitleId" = locked."TitleId";
            END
            $function$;

            -- Every title whose fingerprint can read these rows, by joins alone. It ignores the filters the
            -- fingerprint applies to other rows (status, lifecycle, platform, hash), because another transaction
            -- can change those without this one seeing it. A title reads a release through its source entry, and
            -- reads every release that declares a ROM one of its own releases declares.
            CREATE FUNCTION romd.title_identity_reachable_titles(
              source_ids integer[], file_ids integer[], entry_ids integer[], game_ids integer[], rom_ids integer[])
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
                SELECT g."Id", g."SourceEntryId" FROM romd."DatGames" g WHERE g."DatFileId" = ANY(file_ids)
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

        migrationBuilder.Sql($$"""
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
              files integer[] := '{}';
              entries integer[] := '{}';
              games integer[] := '{}';
              roms integer[] := '{}';
            BEGIN
              {{Guard}}
              CASE TG_TABLE_NAME
                WHEN 'Titles' THEN
                  titles := ARRAY[OLD."Id", NEW."Id"];
                WHEN 'Platforms' THEN
                  titles := ARRAY(SELECT t."Id" FROM romd."Titles" t WHERE t."PlatformId" IN (OLD."Id", NEW."Id"));
                WHEN 'TitleExternalIds' THEN
                  titles := ARRAY[OLD."TitleId", NEW."TitleId"];
                WHEN 'DatGames' THEN
                  -- A new release has no ROM declarations yet, so only its source entry's title reads it.
                  IF TG_OP = 'INSERT' THEN
                    titles := ARRAY(SELECT l."TitleId" FROM romd."TitleSourceLinks" l WHERE l."SourceEntryId" = NEW."SourceEntryId");
                  ELSE
                    entries := ARRAY[OLD."SourceEntryId", NEW."SourceEntryId"];
                    games := ARRAY[OLD."Id", NEW."Id"];
                  END IF;
                WHEN 'DatRoms' THEN
                  -- The release's own title, and every title that owns the ROM through another declaration.
                  titles := ARRAY(
                    SELECT link."TitleId"
                    FROM romd."DatGames" release
                    JOIN romd."TitleSourceLinks" link ON link."SourceEntryId" = release."SourceEntryId"
                    WHERE release."Id" IN (OLD."DatGameId", NEW."DatGameId")
                    UNION
                    SELECT link."TitleId"
                    FROM romd."DatRoms" declared
                    JOIN romd."DatGames" release ON release."Id" = declared."DatGameId"
                    JOIN romd."TitleSourceLinks" link ON link."SourceEntryId" = release."SourceEntryId"
                    WHERE declared."RomFileId" IN (OLD."RomFileId", NEW."RomFileId"));
                WHEN 'DatFiles' THEN
                  files := ARRAY[OLD."Id", NEW."Id"];
                WHEN 'SourceEntries' THEN
                  entries := ARRAY[OLD."Id", NEW."Id"];
                WHEN 'CatalogSources' THEN
                  sources := ARRAY[OLD."Id", NEW."Id"];
                WHEN 'Roms' THEN
                  roms := ARRAY[OLD."Id", NEW."Id"];
              END CASE;
              IF cardinality(sources || files || entries || games || roms) > 0 THEN
                titles := titles || romd.title_identity_reachable_titles(sources, files, entries, games, roms);
              END IF;
              PERFORM romd.title_identity_fingerprints_mark_stale(titles);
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
              {{Guard}}
              IF TG_TABLE_NAME = 'DatGames' THEN
                titles := romd.title_identity_reachable_titles('{}', '{}',
                  ARRAY(SELECT deleted."SourceEntryId" FROM old_rows deleted WHERE NOT deleted."IsBios"), '{}', '{}');
              ELSE
                IF TG_OP <> 'INSERT' THEN
                  titles := ARRAY(SELECT link."TitleId" FROM old_rows link);
                END IF;
                IF TG_OP <> 'DELETE' THEN
                  titles := titles || ARRAY(SELECT link."TitleId" FROM new_rows link);
                END IF;
              END IF;
              PERFORM romd.title_identity_fingerprints_mark_stale(titles);
              RETURN NULL;
            END
            $function$;
            """);

        migrationBuilder.Sql(string.Join('\n', Triggers.Select(trigger => trigger.Create)));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql(string.Join('\n', Triggers.Select(trigger => trigger.Drop)));
        migrationBuilder.Sql("""
            DROP FUNCTION romd.title_identity_input_rows_changed();
            DROP FUNCTION romd.title_identity_input_changed();
            DROP FUNCTION romd.title_identity_title_added();
            DROP FUNCTION romd.title_identity_reachable_titles(integer[], integer[], integer[], integer[], integer[]);
            DROP FUNCTION romd.title_identity_fingerprints_mark_stale(integer[]);
            DROP FUNCTION romd.provider_identity_fingerprints(integer[], text);
            """);
        migrationBuilder.Sql(HashBackedDatProviderIdentity.HashBackedFingerprintSql);
        migrationBuilder.Sql(SetBasedProviderIdentityFingerprints.FingerprintsSql);
        migrationBuilder.Sql("""
            DROP FUNCTION romd.provider_identity_fingerprints_live(integer[], text);
            DROP TABLE romd."TitleIdentityFingerprints";
            """);
    }

    // A row filter names only the changed row's own values. A release that is a BIOS, a ROM declaration with no
    // stored ROM and an unconfirmed external ID never reach a fingerprint, whatever any other row says.
    private static readonly (string Create, string Drop)[] Triggers =
    [
        Statement("Titles", "title_added", "INSERT", "NEW TABLE AS new_rows", "title_identity_title_added"),
        RowUpdate("Titles", ["Id", "Name", "PlatformId"]),
        RowUpdate("Platforms", ["Id", "Name", "ShortName"]),
        Statement("TitleSourceLinks", "input_insert", "INSERT", "NEW TABLE AS new_rows"),
        Statement("TitleSourceLinks", "input_update", "UPDATE", "OLD TABLE AS old_rows NEW TABLE AS new_rows"),
        Statement("TitleSourceLinks", "input_delete", "DELETE", "OLD TABLE AS old_rows"),
        Row("TitleExternalIds", "input_insert", "INSERT", """NEW."IsConfirmed" """),
        RowUpdate("TitleExternalIds", ["TitleId", "Provider", "ExternalId", "IsConfirmed"], """(OLD."IsConfirmed" OR NEW."IsConfirmed")"""),
        Row("TitleExternalIds", "input_delete", "DELETE", """OLD."IsConfirmed" """),
        Row("DatGames", "input_insert", "INSERT", """NOT NEW."IsBios" """),
        RowUpdate("DatGames", ["Id", "SourceEntryId", "DatFileId", "Name", "Year", "IsBios"], """NOT (OLD."IsBios" AND NEW."IsBios")"""),
        Statement("DatGames", "input_delete", "DELETE", "OLD TABLE AS old_rows"),
        Row("DatRoms", "input_insert", "INSERT", """NEW."RomFileId" IS NOT NULL"""),
        RowUpdate("DatRoms", ["DatGameId", "RomFileId", "Sha1"], """(OLD."RomFileId" IS NOT NULL OR NEW."RomFileId" IS NOT NULL)"""),
        Row("DatRoms", "input_delete", "DELETE", """OLD."RomFileId" IS NOT NULL"""),
        RowUpdate("DatFiles", ["Id", "Lifecycle", "PlatformId"]),
        RowUpdate("SourceEntries", ["Id", "CatalogSourceId"]),
        RowUpdate("CatalogSources", ["Id", "Status"]),
        RowUpdate("Roms", ["Id", "Sha1"])
    ];

    private static (string, string) Statement(string table, string name, string @event, string rows,
        string function = "title_identity_input_rows_changed") => Trigger(table, name,
        $"AFTER {@event} ON romd.\"{table}\" REFERENCING {rows} FOR EACH STATEMENT EXECUTE FUNCTION romd.{function}()");

    private static (string, string) Row(string table, string name, string @event, string when) => Trigger(table, name,
        $"AFTER {@event} ON romd.\"{table}\" FOR EACH ROW WHEN ({when.Trim()}) EXECUTE FUNCTION romd.title_identity_input_changed()");

    private static (string, string) RowUpdate(string table, string[] columns, string? when = null)
    {
        string Values(string row) => string.Join(", ", columns.Select(column => $"{row}.\"{column}\""));
        var changed = $"({Values("OLD")}) IS DISTINCT FROM ({Values("NEW")})";
        return Row(table, "input_update", "UPDATE OF " + string.Join(", ", columns.Select(column => $"\"{column}\"")),
            when is null ? changed : $"{changed} AND {when}");
    }

    private static (string, string) Trigger(string table, string name, string definition) => (
        $"CREATE TRIGGER title_identity_{name} {definition};",
        $"DROP TRIGGER title_identity_{name} ON romd.\"{table}\";");
}
