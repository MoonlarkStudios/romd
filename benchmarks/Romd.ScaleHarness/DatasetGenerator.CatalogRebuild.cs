using System.Buffers.Binary;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Titles.Matching;
using Romd.Domain.Hashing;
using Romd.Domain.Source.Rom;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.MediaFacts;
using Romd.Persistence.Search;

namespace Romd.ScaleHarness;

public sealed partial class DatasetGenerator
{
    private const int CdFrames = 64;
    private const int RawSectorBytes = 2352;
    private const int ChdUnitBytes = 2448;

    /// <summary>
    ///     Source side only: the platform has claims and no catalog projection, so the scenario's first rebuild is a
    ///     real first build. The CD graphs are published here; their bindings need the release files the build creates.
    /// </summary>
    public async Task<DatasetManifest> GenerateCatalogRebuildAsync(CancellationToken ct = default)
    {
        var stopwatch = Stopwatch.StartNew();
        if (File.Exists(_options.ManifestPath))
            File.Delete(_options.ManifestPath);
        await RecreateDatabaseAsync(ct);
        await MigrateAsync(ct);
        await InsertPreviewTaxonomyAsync(ct);

        await using var connection = new NpgsqlConnection(_options.ScaleConnectionString);
        await connection.OpenAsync(ct);
        long now = DeterministicDataset.BaseTime.ToUnixTimeMilliseconds();
        await using (var titles = new BulkInserter(connection, "Titles",
            ["Id", "Revision", "PlatformId", "Name", "NormalizedName", "SearchDocument", "EnrichmentStatus",
             "FieldProvenanceJson", "FieldSourceOverridesJson", "ScreenshotPrefsJson", "CreatedAt", "CreatedByUserId",
             "RetainWithoutCatalog", "HasLocalPayload"]))
        {
            for (int game = 1; game <= Scale.Titles; game++)
            {
                string name = CatalogRebuildDataset.GameName(game);
                await titles.AddAsync([game, new Guid(game, 0, 0, new byte[8]), CatalogRebuildDataset.PlatformId, name,
                    TitleNormalizer.Normalize(name), SearchDocuments.For(name, null), "None", "{}", "{}", "{}", now,
                    DeterministicDataset.SystemUserId, false, false], ct);
            }
        }

        int bound = CatalogRebuildDataset.BoundReleases(Scale);
        var layouts = await PublishCdGraphsAsync(bound, ct);
        await using (var command = new NpgsqlCommand("""
            INSERT INTO romd."CatalogSources" ("Id","Kind","Status","CreatedAt","CreatedByUserId") VALUES (1,'Dat','Active',@now,@actor);
            INSERT INTO romd."DatSources" ("Id","CatalogSourceId","CreatedAt","CreatedByUserId") VALUES (1,1,@now,@actor);
            INSERT INTO romd."DatFiles" ("Id","Name","Description","Type","OriginalFilename","FileId","PlatformId","DatSourceId","GameCount","RomCount","DiskCount","Lifecycle","CreatedAt","CreatedByUserId")
            VALUES (1,'Rebuild source','Synthetic disc platform','Redump','rebuild.dat',1,@platform,1,@games,@roms,0,'Active',@now,@actor);
            INSERT INTO romd."SourceEntries" ("Id","CatalogSourceId","EntryKey","Name","PlatformId","HasLocalPayload","CreatedAt","CreatedByUserId")
            SELECT "Id",1,'game-'||"Id","Name","PlatformId",false,@now,@actor FROM romd."Titles";
            INSERT INTO romd."DatGames" ("Id","DatFileId","SourceEntryId","Name","IsBios","CreatedAt","CreatedByUserId","SearchDocument")
            SELECT "Id",1,"Id","Name",false,@now,@actor,"SearchDocument" FROM romd."Titles";
            INSERT INTO romd."TitleSourceLinks" ("SourceEntryId","TitleId","CreatedAt","CreatedByUserId")
            SELECT "Id","Id",@now,@actor FROM romd."Titles";
            INSERT INTO romd."DatGameRegions" ("DatGameId","RegionId","CreatedAt","CreatedByUserId") SELECT "Id","Id"%10+1,@now,@actor FROM romd."DatGames";
            INSERT INTO romd."DatGameLanguages" ("DatGameId","GameLanguageId","CreatedAt","CreatedByUserId") SELECT "Id","Id"%10+1,@now,@actor FROM romd."DatGames";
            INSERT INTO romd."DatRoms" ("Id","DatGameId","Name","Size","Crc","Md5","Sha1","CreatedAt","CreatedByUserId")
            SELECT (g."Id"-1)*3+slot+1,g."Id",g."Name"||CASE WHEN slot=0 THEN '.cue' ELSE ' (Track '||slot||').bin' END,
                   CASE WHEN slot=0 THEN 120+g."Id"%400 ELSE 2352*(1000+(g."Id"*7+slot)%9000) END,
                   substring(digest.hash from 1 for 4),substring(digest.hash from 5 for 16),substring(digest.hash from 1 for 20),@now,@actor
            FROM romd."DatGames" g CROSS JOIN generate_series(0,2) slot
            CROSS JOIN LATERAL (SELECT sha256(('catalog-rebuild-rom-'||g."Id"||'-'||slot)::bytea) AS hash) digest
            WHERE g."Id">@bound;
            """, connection))
        {
            command.Parameters.AddWithValue("now", now);
            command.Parameters.AddWithValue("actor", DeterministicDataset.SystemUserId);
            command.Parameters.AddWithValue("platform", CatalogRebuildDataset.PlatformId);
            command.Parameters.AddWithValue("games", Scale.Titles);
            command.Parameters.AddWithValue("roms", (int)CatalogRebuildDataset.ReleaseFiles(Scale));
            command.Parameters.AddWithValue("bound", bound);
            await command.ExecuteNonQueryAsync(ct);
        }

        await using (var roms = new BulkInserter(connection, "DatRoms",
            ["Id", "DatGameId", "Name", "Size", "Crc", "Md5", "Sha1", "CreatedAt", "CreatedByUserId"]))
        {
            foreach (var layout in layouts)
            {
                int first = (layout.Game - 1) * CatalogRebuildDataset.FilesPerRelease + 1;
                foreach (var (offset, name, identity) in new[]
                {
                    (0, CatalogRebuildDataset.CueName(layout.Game), layout.DatCue),
                    (1, CatalogRebuildDataset.BinName(layout.Game, 1), layout.Bin)
                })
                    await roms.AddAsync([first + offset, layout.Game, name, identity.Size, identity.Crc32.ToArray(),
                        identity.Md5.ToArray(), identity.Sha1.ToArray(), now, DeterministicDataset.SystemUserId], ct);
            }
        }
        await ExecuteAsync(connection, "ANALYZE;", ct);

        foreach (string table in new[] { "Titles", "SourceEntries", "DatGames", "DatRoms", "TitleSourceLinks", "DatGameRegions",
            "DatGameLanguages", "Roms", "Representations", "CatalogReleases", "CatalogCdLayoutBindings" })
            _rowCounts[table] = await ScalarAsync(connection, $"SELECT count(*) FROM romd.\"{table}\"", ct);
        if (_rowCounts["DatGames"] != Scale.Titles || _rowCounts["DatRoms"] != CatalogRebuildDataset.ReleaseFiles(Scale) ||
            _rowCounts["Representations"] != bound || _rowCounts["CatalogReleases"] != 0)
            throw new InvalidOperationException("Catalog rebuild fixture row counts differ from the deterministic shape.");
        stopwatch.Stop();
        var manifest = new DatasetManifest(ScaleParameters.SpecVersion, Scale.Name, ScaleParameters.Seed,
            _options.DatabaseName, DateTimeOffset.UtcNow, stopwatch.Elapsed.TotalSeconds, _data.JobId(0),
            CatalogRebuildDataset.PlatformId, DeterministicDataset.SearchToken, 0, _rowCounts,
            ["Catalog rebuild fixture: one platform, one DAT source, one game and one title per release; a CUE and two BIN " +
             "requirements per game; one release in a hundred has a published CD graph with a CUE and one BIN; no catalog projection."],
            _options.DatasetKind);
        await manifest.WriteAsync(_options.ManifestPath, ct);
        return manifest;
    }

    private async Task<List<CdLayout>> PublishCdGraphsAsync(int count, CancellationToken ct)
    {
        await using var provider = HarnessServices.Build(_options.ScaleConnectionString);
        await using var scope = provider.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await CatalogTopologyFence.AcquireAsync(db, ct);
        db.Files.Add(SyntheticFile(1, Sha256.FromSpan(SHA256.HashData("catalog-rebuild-dat"u8)), 512));
        var decoder = new RomChdDecoderBuild("linux-x64", Sha1.Parse(new string('a', 40)), 2);
        var publisher = new MediaFactPublisher(db);
        var layouts = new List<CdLayout>(count);
        byte[] binBytes = new byte[CdFrames * RawSectorBytes];
        for (int game = 1; game <= count; game++)
        {
            BinaryPrimitives.WriteInt32LittleEndian(binBytes, game);
            var bin = Identity(binBytes);
            var cue = Identity(Encoding.UTF8.GetBytes($"generated cue {game}"));
            var artifact = Sha256.FromSpan(SHA256.HashData(Encoding.UTF8.GetBytes($"catalog-rebuild-chd-{game}")));
            int artifactFileId = game * 2;
            db.Files.AddRange(SyntheticFile(artifactFileId, artifact, 512), SyntheticFile(artifactFileId + 1, cue.Sha256, cue.Size));
            await db.SaveChangesAsync(ct);

            string binName = CatalogRebuildDataset.BinName(game, 1);
            int rom = await publisher.CreateLogicalAsync(binName, bin, DeterministicDataset.SystemUserId, DeterministicDataset.BaseTime, ct);
            var manifest = new RomReconstructionManifest.CdTracks(CdFrames, [new(1, 0, CdFrames, RomCdTrackKind.Mode2Raw)],
                [new RomCdBinMember(binName, Cd(bin), Cd(bin), [1]),
                 new RomCdStoredMember(CatalogRebuildDataset.CueName(game), Cd(cue), RomCdStoredRole.Cue)]);
            long logicalBytes = CdFrames * ChdUnitBytes;
            uint hunkBytes = 4 * ChdUnitBytes;
            var container = new RomContainerFacts.Chd(5, logicalBytes, hunkBytes, ChdUnitBytes,
                checked((uint)((logicalBytes + hunkBytes - 1) / hunkBytes)), [0, 0, 0, 0], false, bin.Sha1, cue.Sha1,
                [new(0x43485432, 1, "TRACK:1 TYPE:MODE2_RAW SUBTYPE:NONE FRAMES:64 PREGAP:0 PGTYPE:MODE2_RAW PGSUB:NONE POSTGAP:0"u8)]);
            var proof = new RomRepresentationVerification(Guid.NewGuid(), artifact, 512, new RomDecoderIdentity.Native(decoder),
                "scale-rebuild-inspection", "scale-rebuild-verifier", DeterministicDataset.BaseTime,
                [new(new RomOutputSelector.Member(0), bin)], container, container.StoredRawSha1, container.StoredOverallSha1);
            await publisher.PublishAsync(artifactFileId, container, manifest, proof,
                [new(new RomOutputSelector.Member(0), rom, true)], [new(1, artifactFileId + 1, cue.Sha256, cue.Size)], ct);
            // The DAT's CUE differs from the generated one, so the binding retains a derived descriptor.
            layouts.Add(new(game, bin, Identity(Encoding.UTF8.GetBytes($"dat cue {game}"))));
        }
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return layouts;
    }

    private static FileEntityPersistence SyntheticFile(int id, Sha256 sha256, long size) => new()
    {
        Id = id,
        Sha256 = sha256,
        Size = size,
        SizeOnDisk = size,
        CreatedAt = DeterministicDataset.BaseTime,
        CreatedByUserId = DeterministicDataset.SystemUserId
    };

    private static RomLogicalIdentity Identity(ReadOnlySpan<byte> bytes) => new(bytes.Length,
        Sha256.FromSpan(SHA256.HashData(bytes)), Sha1.FromSpan(SHA1.HashData(bytes)), Md5.FromSpan(MD5.HashData(bytes)),
        Crc32.FromUInt32(System.IO.Hashing.Crc32.HashToUInt32(bytes)));

    private static RomCdFileIdentity Cd(RomLogicalIdentity identity) =>
        new(identity.Size, identity.Sha256, identity.Sha1, identity.Md5, identity.Crc32);

    private sealed record CdLayout(int Game, RomLogicalIdentity Bin, RomLogicalIdentity DatCue);
}
