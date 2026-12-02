using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using Romd.Domain.Libraries;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryRepository
{
    private async Task CopyPublicationToTemporaryTablesAsync(
        int libraryId, MaterializedLibraryProjection projection, CancellationToken ct)
    {
        // These names are connection-local. Truncation allows another publication in the same caller transaction.
        await context.Database.ExecuteSqlRawAsync("""
            CREATE TEMP TABLE IF NOT EXISTS romd_publication_titles (
                "TitleId" integer PRIMARY KEY,
                "PlatformId" integer NOT NULL,
                "Genre" varchar(200),
                "IsVisible" boolean NOT NULL,
                "IsOwned" boolean NOT NULL,
                "IsPlayable" boolean NOT NULL,
                "EligibleReleaseCount" integer NOT NULL,
                "PlayableReleaseCount" integer NOT NULL,
                "ExposedReleaseCount" integer NOT NULL,
                "Availability" varchar(50) NOT NULL
            ) ON COMMIT DROP;
            CREATE TEMP TABLE IF NOT EXISTS romd_publication_releases (
                "DatGameId" integer PRIMARY KEY,
                "TitleId" integer NOT NULL,
                "CatalogReleaseId" integer,
                "DatFileId" integer NOT NULL,
                "PlatformId" integer NOT NULL,
                "IsEligible" boolean NOT NULL,
                "IsComplete" boolean NOT NULL,
                "IsOwned" boolean NOT NULL,
                "IsPlayable" boolean NOT NULL,
                "IsBlocked" boolean NOT NULL,
                "BlockReason" varchar(100),
                "IsExposed" boolean NOT NULL,
                "ExposureReason" varchar(100)
            ) ON COMMIT DROP;
            TRUNCATE pg_temp.romd_publication_titles, pg_temp.romd_publication_releases;
            """, ct);

        // The EF transaction already owns this open connection. COPY participates in that transaction.
        var connection = (NpgsqlConnection)context.Database.GetDbConnection();
        await CopyMaterializedTitlesAsync(connection, libraryId, projection.Titles, ct);
        await CopyMaterializedReleasesAsync(connection, libraryId, projection.Releases, ct);
        await context.Database.ExecuteSqlRawAsync("""
            ANALYZE pg_temp.romd_publication_titles;
            ANALYZE pg_temp.romd_publication_releases;
            """, ct);
    }

    private static async Task CopyMaterializedTitlesAsync(NpgsqlConnection connection, int libraryId,
        IReadOnlyList<MaterializedLibraryTitle> titles, CancellationToken ct)
    {
        await using var copy = await connection.BeginBinaryImportAsync("""
            COPY pg_temp.romd_publication_titles
                ("TitleId", "PlatformId", "Genre", "IsVisible", "IsOwned", "IsPlayable", "EligibleReleaseCount",
                 "PlayableReleaseCount", "ExposedReleaseCount", "Availability") FROM STDIN (FORMAT BINARY)
            """, ct);
        foreach (var title in titles)
        {
            if (title.LibraryId != libraryId)
                throw new ArgumentException("The title projection contains a row for another library.", nameof(titles));
            await copy.StartRowAsync(ct);
            await copy.WriteAsync(title.TitleId, NpgsqlDbType.Integer, ct);
            await copy.WriteAsync(title.PlatformId, NpgsqlDbType.Integer, ct);
            await copy.WriteAsync(title.Genre, NpgsqlDbType.Varchar, ct);
            await copy.WriteAsync(title.IsVisible, NpgsqlDbType.Boolean, ct);
            await copy.WriteAsync(title.IsOwned, NpgsqlDbType.Boolean, ct);
            await copy.WriteAsync(title.IsPlayable, NpgsqlDbType.Boolean, ct);
            await copy.WriteAsync(title.EligibleReleaseCount, NpgsqlDbType.Integer, ct);
            await copy.WriteAsync(title.PlayableReleaseCount, NpgsqlDbType.Integer, ct);
            await copy.WriteAsync(title.ExposedReleaseCount, NpgsqlDbType.Integer, ct);
            await copy.WriteAsync(title.Availability.ToString(), NpgsqlDbType.Varchar, ct);
        }
        await copy.CompleteAsync(ct);
    }

    private static async Task CopyMaterializedReleasesAsync(NpgsqlConnection connection, int libraryId,
        IReadOnlyList<MaterializedLibraryRelease> releases, CancellationToken ct)
    {
        await using var copy = await connection.BeginBinaryImportAsync("""
            COPY pg_temp.romd_publication_releases
                ("DatGameId", "TitleId", "CatalogReleaseId", "DatFileId", "PlatformId", "IsEligible", "IsComplete",
                 "IsOwned", "IsPlayable", "IsBlocked", "BlockReason", "IsExposed", "ExposureReason") FROM STDIN (FORMAT BINARY)
            """, ct);
        foreach (var release in releases)
        {
            if (release.LibraryId != libraryId)
                throw new ArgumentException("The release projection contains a row for another library.", nameof(releases));
            await copy.StartRowAsync(ct);
            await copy.WriteAsync(release.DatGameId, NpgsqlDbType.Integer, ct);
            await copy.WriteAsync(release.TitleId, NpgsqlDbType.Integer, ct);
            await copy.WriteAsync(release.CatalogReleaseId, NpgsqlDbType.Integer, ct);
            await copy.WriteAsync(release.DatFileId, NpgsqlDbType.Integer, ct);
            await copy.WriteAsync(release.PlatformId, NpgsqlDbType.Integer, ct);
            await copy.WriteAsync(release.IsEligible, NpgsqlDbType.Boolean, ct);
            await copy.WriteAsync(release.IsComplete, NpgsqlDbType.Boolean, ct);
            await copy.WriteAsync(release.IsOwned, NpgsqlDbType.Boolean, ct);
            await copy.WriteAsync(release.IsPlayable, NpgsqlDbType.Boolean, ct);
            await copy.WriteAsync(release.IsBlocked, NpgsqlDbType.Boolean, ct);
            await copy.WriteAsync(release.BlockReason, NpgsqlDbType.Varchar, ct);
            await copy.WriteAsync(release.IsExposed, NpgsqlDbType.Boolean, ct);
            await copy.WriteAsync(release.ExposureReason, NpgsqlDbType.Varchar, ct);
        }
        await copy.CompleteAsync(ct);
    }

    private async Task MergeMaterializedTitlesAsync(int libraryId, CancellationToken ct)
    {
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            DELETE FROM romd."MaterializedLibraryTitles" AS stored
            WHERE stored."LibraryId" = {libraryId}
                AND NOT EXISTS (SELECT 1 FROM pg_temp.romd_publication_titles AS desired WHERE desired."TitleId" = stored."TitleId")
            """, ct);
        // Platform is set on insert, as in the projection diff. Filter equal rows before ON CONFLICT
        // to avoid tuple locks and identity allocation for unchanged titles.
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."MaterializedLibraryTitles" AS stored
                ("LibraryId", "TitleId", "PlatformId", "Genre", "IsVisible", "IsOwned", "IsPlayable",
                 "EligibleReleaseCount", "PlayableReleaseCount", "ExposedReleaseCount", "Availability")
            SELECT {libraryId}, desired."TitleId", desired."PlatformId", desired."Genre", desired."IsVisible", desired."IsOwned",
                desired."IsPlayable", desired."EligibleReleaseCount", desired."PlayableReleaseCount",
                desired."ExposedReleaseCount", desired."Availability"
            FROM pg_temp.romd_publication_titles AS desired
            LEFT JOIN romd."MaterializedLibraryTitles" AS existing
                ON existing."LibraryId" = {libraryId} AND existing."TitleId" = desired."TitleId"
            WHERE (existing."Genre", existing."IsVisible", existing."IsOwned", existing."IsPlayable", existing."EligibleReleaseCount",
                   existing."PlayableReleaseCount", existing."ExposedReleaseCount", existing."Availability")
                IS DISTINCT FROM (desired."Genre", desired."IsVisible", desired."IsOwned", desired."IsPlayable", desired."EligibleReleaseCount",
                                  desired."PlayableReleaseCount", desired."ExposedReleaseCount", desired."Availability")
            ON CONFLICT ("LibraryId", "TitleId") DO UPDATE
            SET ("Genre", "IsVisible", "IsOwned", "IsPlayable", "EligibleReleaseCount", "PlayableReleaseCount", "ExposedReleaseCount", "Availability")
                = (excluded."Genre", excluded."IsVisible", excluded."IsOwned", excluded."IsPlayable", excluded."EligibleReleaseCount",
                   excluded."PlayableReleaseCount", excluded."ExposedReleaseCount", excluded."Availability")
            WHERE (stored."Genre", stored."IsVisible", stored."IsOwned", stored."IsPlayable", stored."EligibleReleaseCount",
                   stored."PlayableReleaseCount", stored."ExposedReleaseCount", stored."Availability")
                IS DISTINCT FROM (excluded."Genre", excluded."IsVisible", excluded."IsOwned", excluded."IsPlayable", excluded."EligibleReleaseCount",
                                  excluded."PlayableReleaseCount", excluded."ExposedReleaseCount", excluded."Availability")
            """, ct);
    }

    private async Task MergeMaterializedReleasesAsync(int libraryId, CancellationToken ct)
    {
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            DELETE FROM romd."MaterializedLibraryReleases" AS stored
            WHERE stored."LibraryId" = {libraryId}
                AND NOT EXISTS (SELECT 1 FROM pg_temp.romd_publication_releases AS desired WHERE desired."DatGameId" = stored."DatGameId")
            """, ct);
        // Existing representatives keep their association fields. A new representative gets the full candidate.
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."MaterializedLibraryReleases" AS stored
                ("LibraryId", "DatGameId", "TitleId", "CatalogReleaseId", "DatFileId", "PlatformId", "IsEligible", "IsComplete",
                 "IsOwned", "IsPlayable", "IsBlocked", "BlockReason", "IsExposed", "ExposureReason")
            SELECT {libraryId}, desired."DatGameId", desired."TitleId", desired."CatalogReleaseId", desired."DatFileId", desired."PlatformId",
                desired."IsEligible", desired."IsComplete", desired."IsOwned", desired."IsPlayable", desired."IsBlocked",
                desired."BlockReason", desired."IsExposed", desired."ExposureReason"
            FROM pg_temp.romd_publication_releases AS desired
            LEFT JOIN romd."MaterializedLibraryReleases" AS existing
                ON existing."LibraryId" = {libraryId} AND existing."DatGameId" = desired."DatGameId"
            WHERE (existing."CatalogReleaseId", existing."IsEligible", existing."IsComplete", existing."IsOwned", existing."IsPlayable",
                   existing."IsBlocked", existing."BlockReason", existing."IsExposed", existing."ExposureReason")
                IS DISTINCT FROM (desired."CatalogReleaseId", desired."IsEligible", desired."IsComplete", desired."IsOwned", desired."IsPlayable",
                                  desired."IsBlocked", desired."BlockReason", desired."IsExposed", desired."ExposureReason")
            ON CONFLICT ("LibraryId", "DatGameId") DO UPDATE
            SET ("CatalogReleaseId", "IsEligible", "IsComplete", "IsOwned", "IsPlayable", "IsBlocked", "BlockReason", "IsExposed", "ExposureReason")
                = (excluded."CatalogReleaseId", excluded."IsEligible", excluded."IsComplete", excluded."IsOwned", excluded."IsPlayable",
                   excluded."IsBlocked", excluded."BlockReason", excluded."IsExposed", excluded."ExposureReason")
            WHERE (stored."CatalogReleaseId", stored."IsEligible", stored."IsComplete", stored."IsOwned", stored."IsPlayable",
                   stored."IsBlocked", stored."BlockReason", stored."IsExposed", stored."ExposureReason")
                IS DISTINCT FROM (excluded."CatalogReleaseId", excluded."IsEligible", excluded."IsComplete", excluded."IsOwned", excluded."IsPlayable",
                                  excluded."IsBlocked", excluded."BlockReason", excluded."IsExposed", excluded."ExposureReason")
            """, ct);
    }
}
