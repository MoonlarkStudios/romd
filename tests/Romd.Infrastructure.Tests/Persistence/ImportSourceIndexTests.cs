using System.Data.Common;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;
using Xunit.Abstractions;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed class ImportSourceIndexTests(ITestOutputHelper output) : IAsyncLifetime
{
    private static readonly Guid FirstJob = Guid.Parse("5b0f3c0e-3f0b-4d57-8a43-0f6a7d1f0001");
    private static readonly Guid SecondJob = Guid.Parse("5b0f3c0e-3f0b-4d57-8a43-0f6a7d1f0002");
    private static readonly ImportSourceFingerprint Recorded = new(
        4096, new DateTime(2026, 11, 30, 8, 15, 0, DateTimeKind.Utc).AddTicks(1234567), 9001, 1_796_026_500_123_456_789);
    private readonly PostgreSqlTestDatabase _database = PostgreSqlTestDatabase.Create();

    public Task InitializeAsync() => Task.CompletedTask;

    public async Task DisposeAsync() => await _database.DisposeAsync();

    [Fact]
    public async Task FindUnchangedAsync_RecordedSourceWithSameFingerprint_ReturnsItsRomsTrackingAndJob()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 3);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob,
        [
            new("/imports/loose.sfc", "imports/loose.sfc", Recorded, [2], TrackingApplied: true),
            new("/imports/pack.zip", "imports/pack.zip", Recorded with { Inode = 9002 }, [3, 1, 3], TrackingApplied: false)
        ], default);

        var unchanged = await index.FindUnchangedAsync(
        [
            new("/imports/pack.zip", Recorded with { Inode = 9002 }),
            new("/imports/loose.sfc", Recorded),
            new("/imports/never-imported.sfc", Recorded)
        ], default);

        unchanged.Keys.ShouldBe(["/imports/loose.sfc", "/imports/pack.zip"], ignoreOrder: true);
        ShouldBe(unchanged["/imports/loose.sfc"], [2], trackingApplied: true, FirstJob);
        // A ROM an archive produced twice is one ROM to keep alive.
        ShouldBe(unchanged["/imports/pack.zip"], [1, 3], trackingApplied: false, FirstJob);
        var pack = await db.Set<ImportSourceEntryEntity>().SingleAsync(entry => entry.RelativePath == "imports/pack.zip");
        pack.RomCount.ShouldBe(2);
        pack.PathKey.ShouldBe(ImportSourcePathKey.Of("/imports/pack.zip").Value);
    }

    [Theory]
    [InlineData("size")]
    [InlineData("mtime")]
    [InlineData("inode")]
    [InlineData("ctime")]
    public async Task FindUnchangedAsync_AnyFingerprintPartDiffers_SourceIsAbsent(string part)
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob, [new("/imports/loose.sfc", "imports/loose.sfc", Recorded, [1], true)], default);
        var now = part switch
        {
            "size" => Recorded with { SizeBytes = Recorded.SizeBytes + 1 },
            // The smallest step the index stores: one 100 ns tick, and one nanosecond.
            "mtime" => Recorded with { LastWriteTimeUtc = Recorded.LastWriteTimeUtc.AddTicks(1) },
            "inode" => Recorded with { Inode = Recorded.Inode + 1 },
            _ => Recorded with { ChangeTimeNanoseconds = Recorded.ChangeTimeNanoseconds + 1 }
        };

        (await index.FindUnchangedAsync([new("/imports/loose.sfc", now)], default)).ShouldBeEmpty();
        (await index.FindUnchangedAsync([new("/imports/loose.sfc", Recorded)], default)).Count.ShouldBe(1);
    }

    [Fact]
    public async Task FindUnchangedAsync_InodeAboveSignedRange_MatchesOnlyThatInode()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        var index = new ImportSourceIndex(db);
        var high = Recorded with { Inode = ulong.MaxValue };
        await index.RecordAsync(FirstJob, [new("/imports/loose.sfc", "imports/loose.sfc", high, [1], true)], default);

        (await index.FindUnchangedAsync([new("/imports/loose.sfc", high)], default)).Count.ShouldBe(1);
        (await index.FindUnchangedAsync([new("/imports/loose.sfc", high with { Inode = ulong.MaxValue - 1 })], default))
            .ShouldBeEmpty();
        (await index.FindUnchangedAsync([new("/imports/loose.sfc", high with { Inode = long.MaxValue })], default))
            .ShouldBeEmpty();
    }

    [Fact]
    public async Task FindUnchangedAsync_OneRecordedRomDeleted_EverySourceThatProducedItIsAbsent()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 3);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob,
        [
            new("/imports/pack.zip", "imports/pack.zip", Recorded, [1, 2], true),
            new("/imports/copy-of-2.sfc", "imports/copy-of-2.sfc", Recorded, [2], true),
            new("/imports/other.sfc", "imports/other.sfc", Recorded, [3], true)
        ], default);
        ImportSourceProbe[] probes =
        [
            new("/imports/pack.zip", Recorded), new("/imports/copy-of-2.sfc", Recorded), new("/imports/other.sfc", Recorded)
        ];
        (await index.FindUnchangedAsync(probes, default)).Count.ShouldBe(3);

        await db.RomFiles.Where(rom => rom.Id == 2).ExecuteDeleteAsync();

        (await index.FindUnchangedAsync(probes, default)).Keys.ShouldBe(["/imports/other.sfc"]);
        // The entries stay as stale cache rows; only the deleted ROM's rows cascade.
        (await db.Set<ImportSourceEntryEntity>().CountAsync()).ShouldBe(3);
        (await db.Set<ImportSourceEntryRomEntity>().Select(rom => rom.RomId).OrderBy(id => id).ToArrayAsync()).ShouldBe([1, 3]);
    }

    [Fact]
    public async Task RecordAsync_RomAlreadyDeleted_RecordsAnEntryThatNeverMatches()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        var index = new ImportSourceIndex(db);

        await index.RecordAsync(FirstJob, [new("/imports/pack.zip", "imports/pack.zip", Recorded, [1, 404], true)], default);

        (await index.FindUnchangedAsync([new("/imports/pack.zip", Recorded)], default)).ShouldBeEmpty();
        (await db.Set<ImportSourceEntryEntity>().SingleAsync()).RomCount.ShouldBe(2);
        (await db.Set<ImportSourceEntryRomEntity>().SingleAsync()).RomId.ShouldBe(1);
    }

    [Fact]
    public async Task RecordAsync_RomDeletedWhileRecording_WaitsAndLeavesItOutInsteadOfFailing()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 2);
        var index = new ImportSourceIndex(db);
        await using var deleter = _database.CreateContext();
        await using var deletion = await deleter.Database.BeginTransactionAsync();
        await deleter.RomFiles.Where(rom => rom.Id == 1).ExecuteDeleteAsync();

        var recording = index.RecordAsync(FirstJob, [new("/imports/pack.zip", "imports/pack.zip", Recorded, [1, 2], true)], default);
        await using (var observer = _database.CreateContext())
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            while (!await observer.Database.SqlQueryRaw<bool>("""
                       SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
                           AND wait_event_type = 'Lock' AND query LIKE 'WITH source AS%') AS "Value"
                       """).SingleAsync(timeout.Token))
                await Task.Delay(20, timeout.Token);
        }
        recording.IsCompleted.ShouldBeFalse();
        await deletion.CommitAsync();
        await recording;

        (await db.Set<ImportSourceEntryEntity>().SingleAsync()).RomCount.ShouldBe(2);
        (await db.Set<ImportSourceEntryRomEntity>().SingleAsync()).RomId.ShouldBe(2);
        (await index.FindUnchangedAsync([new("/imports/pack.zip", Recorded)], default)).ShouldBeEmpty();
    }

    [Fact]
    public async Task RecordAsync_SourceRecordedAgain_ReplacesFingerprintRomsTrackingAndJob()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 4);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob,
        [
            new("/imports/pack.zip", "imports/pack.zip", Recorded, [1, 2, 3], TrackingApplied: false),
            new("/imports/untouched.sfc", "imports/untouched.sfc", Recorded, [4], TrackingApplied: true)
        ], default);
        var rewritten = Recorded with { SizeBytes = 8192, ChangeTimeNanoseconds = Recorded.ChangeTimeNanoseconds + 5 };

        await index.RecordAsync(SecondJob, [new("/imports/pack.zip", "moved/pack.zip", rewritten, [2, 4], TrackingApplied: true)], default);

        var unchanged = await index.FindUnchangedAsync(
        [
            new("/imports/pack.zip", rewritten), new("/imports/untouched.sfc", Recorded)
        ], default);
        ShouldBe(unchanged["/imports/pack.zip"], [2, 4], trackingApplied: true, SecondJob);
        ShouldBe(unchanged["/imports/untouched.sfc"], [4], trackingApplied: true, FirstJob);
        (await index.FindUnchangedAsync([new("/imports/pack.zip", Recorded)], default)).ShouldBeEmpty();
        var pack = await db.Set<ImportSourceEntryEntity>().SingleAsync(entry => entry.JobId == SecondJob);
        pack.RelativePath.ShouldBe("moved/pack.zip");
        pack.RomCount.ShouldBe(2);
        (await db.Set<ImportSourceEntryEntity>().CountAsync()).ShouldBe(2);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(ImportSourceIndex.BatchSize - 1)]
    [InlineData(ImportSourceIndex.BatchSize)]
    [InlineData(ImportSourceIndex.BatchSize + 1)]
    [InlineData(2 * ImportSourceIndex.BatchSize + 1)]
    public async Task RecordAsyncAndFindUnchangedAsync_AroundBatchBoundaries_CoverEverySourceInWholeBatches(int sources)
    {
        var commands = new CommandLog();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(commands)));
        await SeedRomsAsync(db, 2);
        var index = new ImportSourceIndex(db);
        var records = Enumerable.Range(1, sources).Select(number => new ImportSourceRecord(
            $"/imports/game-{number}.sfc", $"imports/game-{number}.sfc", Recorded with { Inode = (ulong)number }, [1 + number % 2], true))
            .ToArray();
        int batches = (sources + ImportSourceIndex.BatchSize - 1) / ImportSourceIndex.BatchSize;

        await index.RecordAsync(FirstJob, records, default);
        var unchanged = await index.FindUnchangedAsync(
            records.Select(record => new ImportSourceProbe(record.AbsolutePath, record.Fingerprint)).ToArray(), default);

        commands.Upserts.ShouldBe(batches);
        commands.Lookups.Count.ShouldBe(batches);
        unchanged.Count.ShouldBe(sources);
        unchanged.ShouldAllBe(match => match.Value.RomIds.Count == 1 && match.Value.JobId == FirstJob);
        unchanged[$"/imports/game-{sources}.sfc"].RomIds.ShouldBe([1 + sources % 2]);
        (await db.Set<ImportSourceEntryEntity>().CountAsync()).ShouldBe(sources);
        (await db.Set<ImportSourceEntryRomEntity>().CountAsync()).ShouldBe(sources);
    }

    [Fact]
    public async Task FindUnchangedAsync_NoSources_ReadsNothing()
    {
        var commands = new CommandLog();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(commands)));
        var index = new ImportSourceIndex(db);

        (await index.FindUnchangedAsync([], default)).ShouldBeEmpty();
        await index.RecordAsync(FirstJob, [], default);

        commands.Lookups.ShouldBeEmpty();
        commands.Upserts.ShouldBe(0);
    }

    [Fact]
    public async Task RecordAsyncAndFindUnchangedAsync_OneSourceUnderTwoSpellings_AreRejectedBeforeAnyWrite()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        var index = new ImportSourceIndex(db);

        await Should.ThrowAsync<ArgumentException>(() => index.RecordAsync(FirstJob,
        [
            new("/imports/loose.sfc", "imports/loose.sfc", Recorded, [1], true),
            new("/imports/nested/../loose.sfc", "imports/loose.sfc", Recorded, [1], true)
        ], default));
        await Should.ThrowAsync<ArgumentException>(() => index.FindUnchangedAsync(
        [
            new("/imports/loose.sfc", Recorded), new("/imports/./loose.sfc", Recorded)
        ], default));

        (await db.Set<ImportSourceEntryEntity>().AnyAsync()).ShouldBeFalse();
    }

    [Fact]
    public async Task RecordAsync_SourceWithoutRoms_IsRejectedAndTheSchemaRefusesAnEmptyEntry()
    {
        await using var db = _database.CreateContext();
        var index = new ImportSourceIndex(db);

        // The empty source falls in the second batch; the first must not be written either.
        var sources = Enumerable.Range(1, ImportSourceIndex.BatchSize)
            .Select(number => new ImportSourceRecord($"/imports/game-{number}.sfc", $"imports/game-{number}.sfc", Recorded, [1], true))
            .Append(new("/imports/empty.zip", "imports/empty.zip", Recorded, [], true)).ToArray();
        await Should.ThrowAsync<ArgumentException>(() => index.RecordAsync(FirstJob, sources, default));

        (await db.Set<ImportSourceEntryEntity>().AnyAsync()).ShouldBeFalse();
        db.Set<ImportSourceEntryEntity>().Add(new ImportSourceEntryEntity
        {
            PathKey = ImportSourcePathKey.Of("/imports/empty.zip").Value,
            RelativePath = "imports/empty.zip",
            RomCount = 0,
            JobId = FirstJob
        });
        var rejected = await Should.ThrowAsync<DbUpdateException>(() => db.SaveChangesAsync());
        rejected.InnerException.ShouldBeOfType<PostgresException>().ConstraintName.ShouldBe("CK_ImportSourceEntries_RomCount");
    }

    [Fact]
    public async Task FindUnchangedAsync_HundredThousandEntries_ReadsEachBatchThroughThePathKeyIndex()
    {
        const int entries = 100_000;
        var commands = new CommandLog();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(commands)));
        await SeedRomsAsync(db, 3);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."ImportSourceEntries" ("PathKey", "RelativePath", "SizeBytes", "LastWriteTicks", "Inode",
                "ChangeTimeNanoseconds", "RomCount", "TrackingApplied", "JobId")
            SELECT sha256(convert_to('/imports/game-' || n || '.sfc', 'UTF8')), 'imports/game-' || n || '.sfc',
                {Recorded.SizeBytes}, {Recorded.LastWriteTimeUtc.Ticks}, n, {Recorded.ChangeTimeNanoseconds}, 1, TRUE, {FirstJob}
            FROM generate_series(1, {entries}) AS n;
            INSERT INTO romd."ImportSourceEntryRoms" ("PathKey", "RomId")
            SELECT sha256(convert_to('/imports/game-' || n || '.sfc', 'UTF8')), 1 + n % 3 FROM generate_series(1, {entries}) AS n;
            ANALYZE romd."ImportSourceEntries";
            ANALYZE romd."ImportSourceEntryRoms";
            """);
        // Probes spread across the whole key space, one full batch.
        var probes = Enumerable.Range(0, ImportSourceIndex.BatchSize).Select(step => 1 + step * (entries / ImportSourceIndex.BatchSize))
            .Select(number => new ImportSourceProbe($"/imports/game-{number}.sfc", Recorded with { Inode = (ulong)number })).ToArray();

        var unchanged = await new ImportSourceIndex(db).FindUnchangedAsync(probes, default);

        unchanged.Count.ShouldBe(ImportSourceIndex.BatchSize);
        var lookup = commands.Lookups.ShouldHaveSingleItem();
        await using var connection = new NpgsqlConnection(_database.ConnectionString);
        await connection.OpenAsync();
        await using var explain = new NpgsqlCommand("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + lookup.Sql, connection);
        explain.Parameters.AddRange(lookup.Parameters);
        string plan = (await explain.ExecuteScalarAsync()).ShouldBeOfType<string>();
        output.WriteLine("Import source lookup SQL:\n" + lookup.Sql + "\nImport source lookup plan:\n" + plan);
        using var document = JsonDocument.Parse(plan);
        var nodes = Plans(document.RootElement[0].GetProperty("Plan")).ToArray();
        nodes.ShouldNotContain(node => node.GetProperty("Node Type").GetString() == "Seq Scan");
        foreach (string index in new[] { "PK_ImportSourceEntries", "PK_ImportSourceEntryRoms" })
        {
            var keyRead = nodes.Where(node => node.TryGetProperty("Index Name", out var name) && name.GetString() == index)
                .ShouldHaveSingleItem();
            // Each index hands back the probed keys' rows and nothing else.
            (keyRead.GetProperty("Actual Rows").GetDouble() * keyRead.GetProperty("Actual Loops").GetDouble())
                .ShouldBe(ImportSourceIndex.BatchSize);
        }
    }

    [Fact]
    public async Task Migrate_DownAndUp_DropsAndRestoresBothTablesWithoutTouchingRoms()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        await new ImportSourceIndex(db).RecordAsync(FirstJob,
            [new("/imports/loose.sfc", "imports/loose.sfc", Recorded, [1], true)], default);
        var migrator = db.Database.GetService<IMigrator>();

        await migrator.MigrateAsync("20261201000000_SetBasedProviderIdentityFingerprints");

        (await TablesAsync(db)).ShouldBeEmpty();
        (await db.RomFiles.CountAsync()).ShouldBe(1);

        await migrator.MigrateAsync();

        (await TablesAsync(db)).ShouldBe(["ImportSourceEntries", "ImportSourceEntryRoms"]);
        (await db.Set<ImportSourceEntryEntity>().AnyAsync()).ShouldBeFalse();
    }

    private static void ShouldBe(ImportSourceMatch match, int[] romIds, bool trackingApplied, Guid jobId)
    {
        match.RomIds.ShouldBe(romIds);
        match.TrackingApplied.ShouldBe(trackingApplied);
        match.JobId.ShouldBe(jobId);
    }

    private static async Task<string[]> TablesAsync(RomdDbContext db) => await db.Database.SqlQueryRaw<string>("""
        SELECT c.relname AS "Value" FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'romd' AND c.relkind = 'r' AND c.relname LIKE 'ImportSource%' ORDER BY c.relname
        """).ToArrayAsync();

    // The index reads only a logical ROM's Id, so these rows skip the media fact graph that publication
    // requires. One command keeps the trigger bypass on a single session.
    private static Task SeedRomsAsync(RomdDbContext db, int roms) => db.Database.ExecuteSqlInterpolatedAsync($"""
        SET session_replication_role = replica;
        INSERT INTO romd."Roms" ("Id","OriginalFilename","ContentSha256","ContentSize","Sha1","Md5","Crc32","CreatedAt","CreatedByUserId")
        SELECT n,'game-'||n||'.rom',sha256(('content-'||n)::bytea),1,substring(sha256(('sha1-'||n)::bytea) for 20),decode(md5('md5-'||n),'hex'),int4send(n),0,'00000000-0000-0000-0000-000000000000'::uuid
        FROM generate_series(1,{roms}) n;
        SET session_replication_role = DEFAULT;
        """);

    private static IEnumerable<JsonElement> Plans(JsonElement node)
    {
        yield return node;
        if (node.TryGetProperty("Plans", out var children))
            foreach (var child in children.EnumerateArray())
                foreach (var descendant in Plans(child))
                    yield return descendant;
    }

    private sealed record CapturedQuery(string Sql, NpgsqlParameter[] Parameters);

    private sealed class CommandLog : DbCommandInterceptor
    {
        public List<CapturedQuery> Lookups { get; } = [];
        public int Upserts { get; private set; }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("FROM romd.\"ImportSourceEntries\"", StringComparison.Ordinal))
                Lookups.Add(new(command.CommandText, command.Parameters.Cast<NpgsqlParameter>()
                    .Select(parameter => parameter.Clone()).ToArray()));
            return ValueTask.FromResult(result);
        }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("INSERT INTO romd.\"ImportSourceEntries\"", StringComparison.Ordinal))
                Upserts++;
            return ValueTask.FromResult(result);
        }
    }
}
