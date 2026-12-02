using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Romd.Admin.Application.Titles.Matching;
using Romd.Domain.Hashing;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Search;

namespace Romd.ScaleHarness;

public sealed partial class DatasetGenerator
{
    private async Task<DatasetManifest> GenerateMaterializationAsync(Stopwatch stopwatch, CancellationToken ct)
    {
        int sets = MaterializationDataset.DiscSets(Scale);
        await SeedPublicationDefinitionsAsync(sets, ct);
        await using var connection = new NpgsqlConnection(_options.ScaleConnectionString);
        await connection.OpenAsync(ct);
        long now = DeterministicDataset.BaseTime.ToUnixTimeMilliseconds();
        await using (var titles = new BulkInserter(connection, "Titles",
            ["Id", "Revision", "PlatformId", "Name", "NormalizedName", "Genre", "SearchDocument", "EnrichmentStatus",
             "FieldProvenanceJson", "FieldSourceOverridesJson", "ScreenshotPrefsJson", "CreatedAt", "CreatedByUserId",
             "RetainWithoutCatalog", "HasLocalPayload"]))
        {
            for (int id = 1; id <= Scale.Titles; id++)
            {
                int platformId = id <= sets ? MaterializationDataset.DiscPlatform : MaterializationDataset.OrdinaryPlatform;
                string name = MaterializationDataset.TitleName(id);
                await titles.AddAsync([id, new Guid(id, 0, 0, new byte[8]), platformId, name,
                    TitleNormalizer.Normalize(name), "Adventure", SearchDocuments.For(name, null), "None", "{}", "{}", "{}",
                    now, DeterministicDataset.SystemUserId, false, false], ct);
            }
        }

        await using var command = new NpgsqlCommand("""
            INSERT INTO romd."CatalogSources" ("Id","Kind","Status","CreatedAt","CreatedByUserId")
            SELECT source,'Dat','Active',@now,@actor FROM generate_series(1,2) source;
            INSERT INTO romd."DatSources" ("Id","CatalogSourceId","CreatedAt","CreatedByUserId")
            SELECT source,source,@now,@actor FROM generate_series(1,2) source;
            INSERT INTO romd."DatFiles" ("Id","Name","Description","Type","OriginalFilename","FileId","PlatformId","DatSourceId",
                "GameCount","RomCount","DiskCount","Lifecycle","CreatedAt","CreatedByUserId")
            VALUES (1,'Publication source','Ordinary titles','NoIntro','publication.dat',1,1,1,@titles-@sets,0,0,'Active',@now,@actor),
                   (2,'Publication disc source','Two releases per set','Redump','publication-disc.dat',1,2,2,2*@sets,0,0,'Active',@now,@actor);
            INSERT INTO romd."CatalogReleases" ("Id","PlatformId","CatalogTitleId","Fingerprint","Name","SourceCount",
                "HasTitleConflict","SizeBytes","FileCount","CreatedAt","CreatedByUserId","UpdatedAt")
            SELECT t."Id" + CASE WHEN member=2 THEN @titles ELSE 0 END, t."PlatformId", t."Id",
                   'publication-release-'||(t."Id"+CASE WHEN member=2 THEN @titles ELSE 0 END),t."Name",1,
                   false,0,0,@now,@actor,@now
            FROM romd."Titles" t CROSS JOIN generate_series(1,2) member WHERE member=1 OR t."Id"<=@sets;
            INSERT INTO romd."SourceEntries" ("Id","CatalogSourceId","EntryKey","Name","PlatformId","HasLocalPayload","CreatedAt","CreatedByUserId")
            SELECT "Id","PlatformId",'game-'||"Id","Name","PlatformId",false,@now,@actor FROM romd."CatalogReleases";
            INSERT INTO romd."DatGames" ("Id","DatFileId","SourceEntryId","Name","IsBios","CreatedAt","CreatedByUserId","SearchDocument")
            SELECT r."Id",r."PlatformId",r."Id",r."Name",false,@now,@actor,t."SearchDocument"
            FROM romd."CatalogReleases" r JOIN romd."Titles" t ON t."Id"=r."CatalogTitleId";
            INSERT INTO romd."TitleSourceLinks" ("SourceEntryId","TitleId","CreatedAt","CreatedByUserId")
            SELECT "Id","CatalogTitleId",@now,@actor FROM romd."CatalogReleases";
            INSERT INTO romd."CatalogReleaseSources" ("CatalogReleaseId","SourceEntryId","ProviderClaimKey","AssertedTitleId")
            SELECT "Id","Id","Id"::text,"CatalogTitleId" FROM romd."CatalogReleases";
            ANALYZE;
            """, connection);
        command.Parameters.AddWithValue("now", now);
        command.Parameters.AddWithValue("actor", DeterministicDataset.SystemUserId);
        command.Parameters.AddWithValue("titles", Scale.Titles);
        command.Parameters.AddWithValue("sets", sets);
        await command.ExecuteNonQueryAsync(ct);

        foreach (string table in new[] { "Titles", "CatalogReleases", "CatalogReleaseSources", "DatGames", "DiscSets",
            "MaterializedLibraryTitles", "MaterializedLibraryReleases", "MaterializedLibraryDiscSets" })
            _rowCounts[table] = await ScalarAsync(connection, $"SELECT count(*) FROM romd.\"{table}\"", ct);
        if (_rowCounts["Titles"] != Scale.Titles || _rowCounts["CatalogReleases"] != Scale.Titles + sets ||
            _rowCounts["DatGames"] != Scale.Titles + sets || _rowCounts["DiscSets"] != sets ||
            _rowCounts["MaterializedLibraryTitles"] != 0 || _rowCounts["MaterializedLibraryReleases"] != 0 ||
            _rowCounts["MaterializedLibraryDiscSets"] != 0)
            throw new InvalidOperationException("Publication fixture row counts differ from the deterministic shape.");

        await ReseedIdentitySequencesAsync(connection, ct);
        stopwatch.Stop();
        var manifest = new DatasetManifest(ScaleParameters.SpecVersion, Scale.Name, ScaleParameters.Seed,
            _options.DatabaseName, DateTimeOffset.UtcNow, stopwatch.Elapsed.TotalSeconds, _data.JobId(0),
            MaterializationDataset.OrdinaryPlatform, DeterministicDataset.SearchToken, 0, _rowCounts,
            ["Publication fixture: empty library, one ordinary release per title or two for each accepted disc set; " +
             "all disc claims belong to one platform/source."], _options.DatasetKind);
        await manifest.WriteAsync(_options.ManifestPath, ct);
        return manifest;
    }

    private async Task SeedPublicationDefinitionsAsync(int sets, CancellationToken ct)
    {
        await using var services = HarnessServices.Build(_options.ScaleConnectionString);
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        await db.Database.OpenConnectionAsync(ct);
        db.Platforms.AddRange(
            new PlatformEntity
            {
                Id = MaterializationDataset.OrdinaryPlatform,
                Name = "Publication platform",
                ShortName = "pub",
                CreatedAt = DeterministicDataset.BaseTime
            },
            new PlatformEntity
            {
                Id = MaterializationDataset.DiscPlatform,
                Name = "Publication disc platform",
                ShortName = "pubdisc",
                CreatedAt = DeterministicDataset.BaseTime
            });
        db.Files.Add(SyntheticFile(1, Sha256.FromSpan(SHA256.HashData("publication-dat"u8)), 512));
        db.Libraries.Add(new LibraryEntity
        {
            Id = MaterializationDataset.LibraryId,
            Name = "Publication baseline",
            ConfigurationJson = JsonSerializer.Serialize(MaterializationDataset.Configuration(0)),
            NeedsMaterialization = true,
            CreatedAt = DeterministicDataset.BaseTime
        });

        for (int id = 1; id <= sets; id++)
        {
            string definition = JsonSerializer.Serialize(MaterializationDataset.DiscSet(id, Scale.Titles));
            db.DiscSets.Add(new DiscSetEntity
            {
                Id = id,
                PlatformId = MaterializationDataset.DiscPlatform,
                CatalogSourceId = MaterializationDataset.DiscSource,
                TitleIds = [id],
                ProposalKey = $"publication-{id}",
                ProposalJson = definition,
                CorrectionJson = definition,
                Decision = "accepted",
                DecidedAt = DeterministicDataset.BaseTime,
                DecidedBy = DeterministicDataset.SystemUserId
            });
        }
        await db.SaveChangesAsync(ct);
        // Setup counters must be visible before the first case takes its baseline.
        await db.Database.ExecuteSqlRawAsync("SELECT pg_stat_force_next_flush()", ct);
    }
}
