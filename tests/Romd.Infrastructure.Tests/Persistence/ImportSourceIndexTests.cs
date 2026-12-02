using System.Data.Common;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Jobs;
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
    private static readonly DateTime LastWrite = new DateTime(2026, 11, 30, 8, 15, 0, DateTimeKind.Utc).AddTicks(1234567);
    private static readonly ImportSourceFingerprint Recorded = Fingerprint();
    private readonly PostgreSqlTestDatabase _database = PostgreSqlTestDatabase.Create();

    public Task InitializeAsync() => Task.CompletedTask;

    public async Task DisposeAsync() => await _database.DisposeAsync();

    [Fact]
    public async Task FindUnchangedAsync_RecordedSourceWithSameFingerprint_ReturnsItsMembersTrackingAndJob()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 3);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob,
        [
            Loose("loose.sfc", Recorded, 2),
            Archive("pack.zip", Fingerprint(inode: 9002), trackingApplied: false, ("pack/b.sfc", 3), ("pack/a.sfc", 1), ("pack/copy/b.sfc", 3))
        ], default);

        var unchanged = await index.FindUnchangedAsync(
        [
            new("/imports/pack.zip", Fingerprint(inode: 9002)),
            new("/imports/loose.sfc", Recorded),
            new("/imports/never-imported.sfc", Recorded)
        ], default);

        unchanged.Keys.ShouldBe(["/imports/loose.sfc", "/imports/pack.zip"], ignoreOrder: true);
        ShouldBe(unchanged["/imports/loose.sfc"], [new("", 2)], trackingApplied: true, FirstJob);
        // Two members with the same content are two members of one ROM.
        ShouldBe(unchanged["/imports/pack.zip"], [new("pack/a.sfc", 1), new("pack/b.sfc", 3), new("pack/copy/b.sfc", 3)],
            trackingApplied: false, FirstJob);
        var pack = await db.Set<ImportSourceEntryEntity>().SingleAsync(entry => entry.RelativePath == "imports/pack.zip");
        pack.MemberCount.ShouldBe(3);
        pack.PathKey.ShouldBe(ImportSourcePathKey.Of("/imports/pack.zip").Value);
    }

    [Fact]
    public async Task ReadArchiveOutcomeSizesStagedAsync_UsesUnambiguousPhysicalEvidenceAndLiteralMemberSuffixes()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        var job = UploadJob.Create("sizes.zip", DateTimeOffset.UtcNow);
        db.Add(UploadJobEntity.FromDomain(job));
        await db.SaveChangesAsync();

        JobItemEntity Outcome(string root, string member, int size, JobItemReason? reason = null) =>
            JobItemEntity.FromDomain(JobItem.ForRom(job.Id, Path.Combine(root, member.Replace('/', Path.DirectorySeparatorChar)),
                size, RomIngestOutcome.Deduplicated, 1, [], null, null, DateTimeOffset.UtcNow, reason: reason).WithUploadIdentity());
        db.JobItems.AddRange(
            Outcome("first", "sub/a%_.bin", 42),
            Outcome("second", "sub/a%_.bin", 42),
            Outcome("third", "sub/aZZ.bin", 77),
            Outcome("fourth", "notsub/a%_.bin", 88),
            Outcome("first", "ambiguous.bin", 42),
            Outcome("second", "ambiguous.bin", 43),
            Outcome("first", "cache-only.bin", 43, JobItemReason.UnchangedSource));
        await db.SaveChangesAsync();

        await using var transaction = await db.Database.BeginTransactionAsync();
        var expected = new ImportSourceArchiveOutcome(job.Id, 1, "sub/a%_.bin");
        var results = await new ImportSourceIndex(db).ReadArchiveOutcomeSizesStagedAsync(
            [expected, new(job.Id, 1, "ambiguous.bin"), new(job.Id, 1, "cache-only.bin"),
            new(job.Id, 1, "missing.bin"), new(SecondJob, 1, expected.MemberPath)], default);

        results.ShouldHaveSingleItem().ShouldBe(new KeyValuePair<ImportSourceArchiveOutcome, long>(expected, 42L));
        (await db.RomFiles.SingleAsync(rom => rom.Id == 1)).ContentSize.ShouldBe(1);
    }

    [Theory]
    [InlineData(5_000, false)]
    [InlineData(50_000, false)]
    [InlineData(50_000, true)]
    public async Task ReadArchiveOutcomeSizesStagedAsync_ArchivePathsFromSameJob_ReadsItsHistoryOnce(int memberCount, bool distinctRoms)
    {
        var commands = new CommandLog();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(commands)));
        int romCount = distinctRoms ? memberCount : 1;
        await SeedRomsAsync(db, romCount);
        var job = UploadJob.Create("repeated.zip", DateTimeOffset.UtcNow);
        db.Add(UploadJobEntity.FromDomain(job));
        await db.SaveChangesAsync();
        string root = Path.Combine("original", "sub") + Path.DirectorySeparatorChar;
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."JobItems"
                ("Id", "JobId", "Kind", "FileName", "SizeBytes", "Outcome", "RomFileId", "MatchedTitleIdsJson", "CreatedAt")
            SELECT gen_random_uuid(), {job.Id}, {(int)JobItemKind.Rom}, {root} || index || '.bin', index,
                {(int)JobItemOutcome.Ingested}, CASE WHEN {distinctRoms} THEN index ELSE 1 END,
                '[]', {DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}
            FROM generate_series(1, {memberCount}) AS index
            """);
        var members = Enumerable.Range(1, memberCount)
            .Select(index => new ImportSourceArchiveOutcome(job.Id, distinctRoms ? index : 1, $"sub/{index}.bin")).ToArray();
        await using var transaction = await db.Database.BeginTransactionAsync();
        var timer = System.Diagnostics.Stopwatch.StartNew();

        var sizes = await new ImportSourceIndex(db).ReadArchiveOutcomeSizesStagedAsync(members, default);

        output.WriteLine($"{memberCount} paths for {romCount} prior ROMs: {timer.Elapsed.TotalMilliseconds:F1} ms");
        sizes.Count.ShouldBe(memberCount);
        for (int index = 0; index < members.Length; index++)
            sizes[members[index]].ShouldBe(index + 1);
        var query = commands.HistoricalOutcomeReads.ShouldHaveSingleItem();
        var jobArrays = query.Parameters.Select(parameter => parameter.Value).OfType<Guid[]>().ToArray();
        jobArrays.Select(jobs => jobs.Length).Order().ShouldBe([1, romCount]);
        jobArrays.SelectMany(jobs => jobs).Distinct().ShouldBe([job.Id]);
        query.Parameters.Select(parameter => parameter.Value).OfType<int[]>().ShouldHaveSingleItem().Order()
            .ShouldBe(Enumerable.Range(1, romCount));
    }

    [Fact]
    public async Task ReadPriorTrackedTitlesStagedAsync_OnlyOrdinarySuccessfulOutcomesProveTheCoveredTitles()
    {
        var commands = new CommandLog();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(commands)));
        await SeedRomsAsync(db, 2);
        var job = UploadJob.Create("first import", DateTimeOffset.UtcNow);
        db.Add(UploadJobEntity.FromDomain(job));
        await db.SaveChangesAsync();

        JobItemEntity Outcome(string path, int romId, int[] titles, RomIngestOutcome result = RomIngestOutcome.Deduplicated,
            bool archiveOnly = false, JobItemReason? reason = null) =>
            JobItemEntity.FromDomain(JobItem.ForRom(job.Id, path, 10, result, romId, titles, null, null,
                DateTimeOffset.UtcNow, archiveOnly, reason).WithUploadIdentity());
        var badJson = Outcome("bad-json.rom", 1, [99]);
        badJson.MatchedTitleIdsJson = "{";
        db.JobItems.AddRange(
            Outcome("good.rom", 1, [4], RomIngestOutcome.Ingested),
            Outcome("second-good.rom", 1, [4, 5]),
            Outcome("unmatched.rom", 2, [], reason: JobItemReason.KeptWithoutMatch),
            Outcome("archived.rom", 1, [6], archiveOnly: true),
            Outcome("reused.rom", 1, [7], reason: JobItemReason.UnchangedSource),
            Outcome("failed.rom", 1, [8], RomIngestOutcome.Failed),
            badJson);
        await db.SaveChangesAsync();

        var proven = new ImportSourcePriorRom(job.Id, 1);
        await using var transaction = await db.Database.BeginTransactionAsync();
        var results = await new ImportSourceIndex(db).ReadPriorTrackedTitlesStagedAsync(
            [proven, new(job.Id, 2), new(SecondJob, 1), proven], default);

        var unmatched = new ImportSourcePriorRom(job.Id, 2);
        results.Keys.ShouldBe([proven, unmatched], ignoreOrder: true);
        results[proven].Order().ShouldBe([4, 5]);
        results[unmatched].ShouldBeEmpty();
        var query = commands.HistoricalOutcomeReads.ShouldHaveSingleItem();
        query.Parameters.Select(parameter => parameter.Value).OfType<int[]>().ShouldHaveSingleItem().Order().ShouldBe([1, 1, 2]);
    }

    [Theory]
    [InlineData("size")]
    [InlineData("mtime")]
    [InlineData("device")]
    [InlineData("inode")]
    [InlineData("ctime")]
    public async Task FindUnchangedAsync_AnyFingerprintPartDiffers_SourceIsAbsent(string part)
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob, [Loose("loose.sfc", Recorded, 1)], default);
        var now = part switch
        {
            "size" => Fingerprint(sizeBytes: Recorded.SizeBytes + 1),
            // The smallest step the index stores: one 100 ns tick, and one nanosecond.
            "mtime" => Fingerprint(lastWriteTicks: 1),
            "device" => Fingerprint(device: Recorded.Device + 1),
            "inode" => Fingerprint(inode: Recorded.Inode + 1),
            _ => Fingerprint(changeTime: Recorded.ChangeTimeNanoseconds + 1)
        };

        (await index.FindUnchangedAsync([new("/imports/loose.sfc", now)], default)).ShouldBeEmpty();
        (await index.FindUnchangedAsync([new("/imports/loose.sfc", Recorded)], default)).Count.ShouldBe(1);
    }

    [Fact]
    public async Task FindUnchangedAsync_DeviceAndInodeAboveSignedRange_MatchesOnlyExactIdentifiers()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        var index = new ImportSourceIndex(db);
        var recorded = Fingerprint(device: ulong.MaxValue - 1, inode: ulong.MaxValue);
        await index.RecordAsync(FirstJob, [Loose("loose.sfc", recorded, 1)], default);

        (await index.FindUnchangedAsync([new("/imports/loose.sfc", recorded)], default)).Count.ShouldBe(1);
        (await index.FindUnchangedAsync(
            [new("/imports/loose.sfc", Fingerprint(device: ulong.MaxValue, inode: ulong.MaxValue))], default)).ShouldBeEmpty();
        (await index.FindUnchangedAsync(
            [new("/imports/loose.sfc", Fingerprint(device: ulong.MaxValue - 1, inode: ulong.MaxValue - 1))], default))
            .ShouldBeEmpty();
        (await index.FindUnchangedAsync(
            [new("/imports/loose.sfc", Fingerprint(device: ulong.MaxValue - 1, inode: long.MaxValue))], default))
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
            Archive("pack.zip", Recorded, true, ("pack/a.sfc", 1), ("pack/b.sfc", 2), ("pack/copy/b.sfc", 2)),
            Loose("copy-of-2.sfc", Recorded, 2),
            Loose("other.sfc", Recorded, 3)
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
        (await db.Set<ImportSourceEntryRomEntity>().Select(member => member.RomId).OrderBy(id => id).ToArrayAsync()).ShouldBe([1, 3]);
    }

    [Fact]
    public async Task RecordAsync_RomAlreadyDeleted_RecordsAnEntryThatNeverMatches()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 2);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob, [Archive("pack.zip", Recorded, true, ("pack/a.sfc", 1), ("pack/b.sfc", 2))], default);

        // The first member's earlier row must not survive to make up the count.
        await index.RecordAsync(SecondJob, [Archive("pack.zip", Recorded, true, ("pack/a.sfc", 404), ("pack/b.sfc", 2))], default);

        (await index.FindUnchangedAsync([new("/imports/pack.zip", Recorded)], default)).ShouldBeEmpty();
        (await db.Set<ImportSourceEntryEntity>().SingleAsync()).MemberCount.ShouldBe(2);
        var row = await db.Set<ImportSourceEntryRomEntity>().SingleAsync();
        (row.MemberIndex, row.MemberPath, row.RomId).ShouldBe((1, "pack/b.sfc", 2));
    }

    [Fact]
    public async Task RecordAsync_OldMemberBeingDeleted_RollsBackOnlyTheContendedBatch()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 2);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob, [Archive("pack.zip", Recorded, true, ("pack/a.sfc", 1), ("pack/b.sfc", 2))], default);
        await using var deleter = _database.CreateContext();
        await using var deletion = await deleter.Database.BeginTransactionAsync();
        await deleter.RomFiles.Where(rom => rom.Id == 2).ExecuteDeleteAsync();

        var rewritten = Fingerprint(inode: 9002);
        // ROM 2 appears only in an old member. The first batch must still try to lock it before replacing members.
        var sameBatch = Enumerable.Range(1, ImportSourceIndex.BatchSize - 1)
            .Select(number => Loose($"game-{number}.sfc", Recorded, 1));
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        await index.RecordAsync(SecondJob,
            [Archive("pack.zip", rewritten, true, ("pack/a.sfc", 1)), .. sameBatch, Loose("later.sfc", Recorded, 1)], deadline.Token);

        var existing = await index.FindUnchangedAsync([new("/imports/pack.zip", Recorded), new("/imports/later.sfc", Recorded)], default);
        ShouldBe(existing["/imports/pack.zip"], [new("pack/a.sfc", 1), new("pack/b.sfc", 2)], true, FirstJob);
        ShouldBe(existing["/imports/later.sfc"], [ImportSourceMember.LooseFile(1)], true, SecondJob);
        (await db.Set<ImportSourceEntryEntity>().CountAsync()).ShouldBe(2);
        (await index.FindUnchangedAsync([new("/imports/pack.zip", rewritten)], default)).ShouldBeEmpty();

        await deletion.CommitAsync();

        (await index.FindUnchangedAsync([new("/imports/pack.zip", Recorded), new("/imports/later.sfc", Recorded)], default))
            .Keys.ShouldBe(["/imports/later.sfc"]);
    }

    [Fact]
    public async Task RecordAsync_TwoImportsRecordOnePathAtOnce_KeepOnlyTheLastImportsRoms()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 2);
        var rewritten = Fingerprint(inode: 9002);
        var pause = new PauseAfterEntryWrite();
        await using var firstDb = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(pause)));
        await using var secondDb = _database.CreateContext();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var first = new ImportSourceIndex(firstDb).RecordAsync(FirstJob, [Loose("loose.sfc", Recorded, 1)], deadline.Token);
        Task? second = null;
        try
        {
            // The first writer holds the source entry through its member writes.
            await pause.EntryWritten.WaitAsync(deadline.Token);
            second = new ImportSourceIndex(secondDb).RecordAsync(SecondJob, [Loose("loose.sfc", rewritten, 2)], deadline.Token);
            await WaitForBlockedSourceWriteAsync(second, deadline.Token);
            second.IsCompleted.ShouldBeFalse();
        }
        finally
        {
            pause.Release();
            await (second is null ? first : Task.WhenAll(first, second));
        }

        var entry = await db.Set<ImportSourceEntryEntity>().SingleAsync();
        var (kept, keptRom, replaced) = entry.JobId == FirstJob ? (Recorded, 1, rewritten) : (rewritten, 2, Recorded);
        int[] rows = await db.Set<ImportSourceEntryRomEntity>().Select(member => member.RomId).OrderBy(id => id).ToArrayAsync();
        var unchanged = await new ImportSourceIndex(db).FindUnchangedAsync([new("/imports/loose.sfc", kept)], default);
        await db.RomFiles.Where(rom => rom.Id == keptRom).ExecuteDeleteAsync();

        // The other import's ROM must not stand in for the deleted one.
        (await new ImportSourceIndex(db).FindUnchangedAsync([new("/imports/loose.sfc", kept)], default)).ShouldBeEmpty();
        (await new ImportSourceIndex(db).FindUnchangedAsync([new("/imports/loose.sfc", replaced)], default)).ShouldBeEmpty();
        rows.ShouldBe([keptRom]);
        unchanged["/imports/loose.sfc"].Members.ShouldBe([new("", keptRom)]);
        // The second import waited for the first one's entry, so its result is the one that stands.
        entry.JobId.ShouldBe(SecondJob);
    }

    [Fact]
    public async Task RecordAsync_SourceRecordedAgain_ReplacesFingerprintMembersTrackingAndJob()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 4);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob,
        [
            Archive("pack.zip", Recorded, false, ("pack/a.sfc", 1), ("pack/b.sfc", 2), ("pack/c.sfc", 3)),
            Loose("untouched.sfc", Recorded, 4)
        ], default);
        var rewritten = Fingerprint(sizeBytes: 8192, device: 18, changeTime: Recorded.ChangeTimeNanoseconds + 5);

        await index.RecordAsync(SecondJob,
            [new("/imports/pack.zip", "moved/pack.zip", rewritten, [new("pack/b.sfc", 4), new("pack/d.sfc", 2)], TrackingApplied: true)],
            default);

        var unchanged = await index.FindUnchangedAsync(
        [
            new("/imports/pack.zip", rewritten), new("/imports/untouched.sfc", Recorded)
        ], default);
        ShouldBe(unchanged["/imports/pack.zip"], [new("pack/b.sfc", 4), new("pack/d.sfc", 2)], trackingApplied: true, SecondJob);
        ShouldBe(unchanged["/imports/untouched.sfc"], [new("", 4)], trackingApplied: true, FirstJob);
        (await index.FindUnchangedAsync([new("/imports/pack.zip", Recorded)], default)).ShouldBeEmpty();
        var pack = await db.Set<ImportSourceEntryEntity>().SingleAsync(entry => entry.JobId == SecondJob);
        pack.RelativePath.ShouldBe("moved/pack.zip");
        pack.MemberCount.ShouldBe(2);
        (await db.Set<ImportSourceEntryEntity>().CountAsync()).ShouldBe(2);
        (await db.Set<ImportSourceEntryRomEntity>().CountAsync()).ShouldBe(3);
    }

    [Theory]
    [InlineData("same", true)]
    [InlineData("time", false)]
    [InlineData("rom", false)]
    [InlineData("path", false)]
    [InlineData("length", false)]
    [InlineData("deleted", false)]
    public async Task RecordAsync_RestrictedReplay_CarriesTrackingOnlyForTheExactCompleteLiveMap(string change, bool carried)
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 3);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob,
            [Archive("pack.zip", Recorded, true, ("b.sfc", 2), ("a.sfc", 1))], default);
        var fingerprint = change == "time" ? Fingerprint(changeTime: Recorded.ChangeTimeNanoseconds + 1) : Recorded;
        if (change == "deleted")
        {
            await db.RomFiles.Where(rom => rom.Id == 2).ExecuteDeleteAsync();
            await SeedRomsAsync(db, 1, firstId: 2);
        }
        (string Path, int RomId)[] members = change switch
        {
            "rom" => [("a.sfc", 1), ("b.sfc", 3)],
            "path" => [("a.sfc", 1), ("c.sfc", 2)],
            "length" => [("a.sfc", 1)],
            _ => [("a.sfc", 1), ("b.sfc", 2)]
        };

        await index.RecordAsync(SecondJob, [Archive("pack.zip", fingerprint, false, members)], default);

        var match = (await index.FindUnchangedAsync([new("/imports/pack.zip", fingerprint)], default))["/imports/pack.zip"];
        ShouldBe(match, members.Select(member => new ImportSourceMember(member.Path, member.RomId)).ToArray(), carried, SecondJob);
    }

    [Theory]
    [InlineData("same", true)]
    [InlineData("time", false)]
    [InlineData("rom", false)]
    public async Task RecordAsync_RestrictedLooseReplay_RetainsTheOrdinaryJobOnlyForAnExactMatch(string change, bool carried)
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 2);
        var index = new ImportSourceIndex(db);
        var original = Loose("loose.sfc", Recorded, 1);
        await index.RecordAsync(FirstJob, [original], default);
        var observed = change == "time" ? Fingerprint(changeTime: Recorded.ChangeTimeNanoseconds + 1) : Recorded;
        int currentRom = change == "rom" ? 2 : 1;

        await index.RecordAsync(SecondJob, [Loose("loose.sfc", observed, currentRom) with { TrackingApplied = false }], default);

        var match = (await index.FindUnchangedAsync([new(original.AbsolutePath, observed)], default))[original.AbsolutePath];
        ShouldBe(match, [ImportSourceMember.LooseFile(currentRom)], carried, carried ? FirstJob : SecondJob);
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
        var records = Enumerable.Range(1, sources)
            .Select(number => Loose($"game-{number}.sfc", Fingerprint(inode: (ulong)number), 1 + number % 2)).ToArray();
        int batches = (sources + ImportSourceIndex.BatchSize - 1) / ImportSourceIndex.BatchSize;

        await index.RecordAsync(FirstJob, records, default);
        var unchanged = await index.FindUnchangedAsync(
            records.Select(record => new ImportSourceProbe(record.AbsolutePath, record.Fingerprint)).ToArray(), default);

        commands.Writes.Count.ShouldBe(4 * batches);
        commands.Lookups.Count.ShouldBe(batches);
        unchanged.Count.ShouldBe(sources);
        unchanged.ShouldAllBe(match => match.Value.Members.Count == 1 && match.Value.JobId == FirstJob);
        unchanged[$"/imports/game-{sources}.sfc"].Members.ShouldBe([new("", 1 + sources % 2)]);
        (await db.Set<ImportSourceEntryEntity>().CountAsync()).ShouldBe(sources);
        (await db.Set<ImportSourceEntryRomEntity>().CountAsync()).ShouldBe(sources);
    }

    [Fact]
    public async Task RecordAsync_ArchivesWithManyMembers_ClosesABatchBeforeItsMemberRowsPassTheBound()
    {
        var commands = new CommandLog();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(commands)));
        await SeedRomsAsync(db, 2);
        var index = new ImportSourceIndex(db);
        // 3,000 and 2,000 members fill one batch exactly. The source with more members than the bound is written alone.
        int[] sizes = [3000, 2000, 1, ImportSourceIndex.MaxMembersPerBatch + 1, 1];
        var records = sizes.Select((members, number) => new ImportSourceRecord(
            $"/imports/pack-{number}.zip", $"imports/pack-{number}.zip", Fingerprint(inode: (ulong)number + 1),
            Enumerable.Range(0, members).Select(member => new ImportSourceMember($"pack-{number}/game-{member:D5}.sfc", 1 + member % 2)).ToArray(),
            TrackingApplied: true)).ToArray();

        await index.RecordAsync(FirstJob, records, default);

        commands.Writes.Count.ShouldBe(4 * 4);
        (await db.Set<ImportSourceEntryRomEntity>().CountAsync()).ShouldBe(sizes.Sum());
        var unchanged = await index.FindUnchangedAsync(
            records.Select(record => new ImportSourceProbe(record.AbsolutePath, record.Fingerprint)).ToArray(), default);
        unchanged.Count.ShouldBe(sizes.Length);
        unchanged["/imports/pack-3.zip"].Members.ShouldBe(records[3].Members);
    }

    [Fact]
    public async Task RecordAsync_ReplacingArchivesWithManyOldMembers_SplitsBeforeExpandingTheirMembership()
    {
        var commands = new CommandLog();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(commands)));
        await SeedRomsAsync(db, 2);
        var index = new ImportSourceIndex(db);
        var oldMembers = Enumerable.Range(0, ImportSourceIndex.MaxMembersPerBatch / 2)
            .Select(number => new ImportSourceMember($"sub/game-{number:D4}.sfc", 1)).ToArray();
        var archives = new[] { "left.zip", "right.zip" };
        await index.RecordAsync(FirstJob, archives.Select(name => new ImportSourceRecord(
            "/imports/" + name, "imports/" + name, Recorded, oldMembers, TrackingApplied: true)).ToArray(), default);
        commands.Writes.Clear();
        var rewritten = Fingerprint(inode: 9002);

        await index.RecordAsync(SecondJob, archives.Select(name => Archive(name, rewritten, true, ("new.sfc", 2))).ToArray(), default);

        commands.Writes.Count.ShouldBe(9); // One rolled-back upsert, then two individual four-statement batches.
        commands.Writes.Take(2).ShouldAllBe(command => command.StartsWith("INSERT INTO romd.\"ImportSourceEntries\"", StringComparison.Ordinal));
        (await db.Set<ImportSourceEntryRomEntity>().CountAsync()).ShouldBe(2);
        var unchanged = await index.FindUnchangedAsync(archives.Select(name => new ImportSourceProbe("/imports/" + name, rewritten))
            .ToArray(), default);
        unchanged.Count.ShouldBe(2);
        unchanged.Values.ShouldAllBe(match => match.JobId == SecondJob);
        foreach (var match in unchanged.Values)
            match.Members.ShouldBe([new("new.sfc", 2)]);
    }

    [Fact]
    public async Task RecordAsync_EachBatch_LocksEntriesByKeyThenRomsByIdBeforeItTouchesMemberRows()
    {
        var commands = new CommandLog();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(commands)));
        await SeedRomsAsync(db, 2);

        await new ImportSourceIndex(db).RecordAsync(FirstJob, [Loose("b.sfc", Recorded, 2), Loose("a.sfc", Recorded, 1)], default);

        commands.Writes.Count.ShouldBe(4);
        commands.Writes[0].ShouldContain("INSERT INTO romd.\"ImportSourceEntries\"");
        commands.Writes[0].ShouldContain("ORDER BY path_key");
        commands.Writes[1].ShouldStartWith("SELECT 1 FROM romd.\"Roms\"");
        // The ROMs of the rows being replaced are locked too, not only the new ones.
        commands.Writes[1].ShouldContain("SELECT \"RomId\" FROM romd.\"ImportSourceEntryRoms\"");
        commands.Writes[1].ShouldContain("ORDER BY \"Id\" FOR KEY SHARE NOWAIT");
        commands.Writes[2].ShouldStartWith("DELETE FROM romd.\"ImportSourceEntryRoms\"");
        commands.Writes[3].ShouldStartWith("INSERT INTO romd.\"ImportSourceEntryRoms\"");
    }

    [Fact]
    public async Task RecordAsync_InsideACallersTransaction_IsRejected()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        await using var transaction = await db.Database.BeginTransactionAsync();

        await Should.ThrowAsync<InvalidOperationException>(() =>
            new ImportSourceIndex(db).RecordAsync(FirstJob, [Loose("loose.sfc", Recorded, 1)], default));

        (await db.Set<ImportSourceEntryEntity>().AnyAsync()).ShouldBeFalse();
    }

    [Fact]
    public async Task RecordAsync_MemberPathAtTheJournalLimit_IsStoredAndReturnedExactly()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        var index = new ImportSourceIndex(db);
        // 1,000 three-byte characters that do not compress: more bytes than a b-tree entry holds.
        var random = new Random(152);
        string member = string.Concat(Enumerable.Range(0, Romd.Domain.Jobs.JobItem.MaxFileNameLength)
            .Select(_ => (char)random.Next(0x4E00, 0x9FA5)));

        await index.RecordAsync(FirstJob, [Archive("pack.zip", Recorded, true, (member, 1), ("pack/a.sfc", 1))], default);

        var unchanged = await index.FindUnchangedAsync([new("/imports/pack.zip", Recorded)], default);
        unchanged["/imports/pack.zip"].Members.ShouldBe([new("pack/a.sfc", 1), new(member, 1)]);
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
        commands.Writes.ShouldBeEmpty();
    }

    [Fact]
    public async Task RecordAsyncAndFindUnchangedAsync_OneSourceTwice_AreRejectedBeforeAnyWrite()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        var index = new ImportSourceIndex(db);

        await Should.ThrowAsync<ArgumentException>(() => index.RecordAsync(FirstJob,
            [Loose("loose.sfc", Recorded, 1), Loose("other.sfc", Recorded, 1), Loose("loose.sfc", Fingerprint(inode: 9002), 1)], default));
        await Should.ThrowAsync<ArgumentException>(() => index.FindUnchangedAsync(
            [new("/imports/loose.sfc", Recorded), new("/imports/loose.sfc", Recorded)], default));
        // A path that is not in its full form has no key at all.
        await Should.ThrowAsync<ArgumentException>(() => index.RecordAsync(FirstJob,
            [Loose("other.sfc", Recorded, 1), Loose("nested/../loose.sfc", Recorded, 1)], default));

        (await db.Set<ImportSourceEntryEntity>().AnyAsync()).ShouldBeFalse();
    }

    [Fact]
    public async Task RecordAsync_SourceWithoutMembersOrWithOneMemberTwice_IsRejectedAndTheSchemaRefusesAnEmptyEntry()
    {
        await using var db = _database.CreateContext();
        var index = new ImportSourceIndex(db);

        // The rejected source falls in the second batch; the first must not be written either.
        var sources = Enumerable.Range(1, ImportSourceIndex.BatchSize).Select(number => Loose($"game-{number}.sfc", Recorded, 1)).ToArray();
        await Should.ThrowAsync<ArgumentException>(() => index.RecordAsync(FirstJob,
            [.. sources, new("/imports/empty.zip", "imports/empty.zip", Recorded, [], true)], default));
        await Should.ThrowAsync<ArgumentException>(() => index.RecordAsync(FirstJob,
            [.. sources, Archive("twice.zip", Recorded, true, ("twice/a.sfc", 1), ("twice/b.sfc", 1), ("twice/a.sfc", 2))], default));

        (await db.Set<ImportSourceEntryEntity>().AnyAsync()).ShouldBeFalse();
        db.Set<ImportSourceEntryEntity>().Add(new ImportSourceEntryEntity
        {
            PathKey = ImportSourcePathKey.Of("/imports/empty.zip").Value,
            RelativePath = "imports/empty.zip",
            MemberCount = 0,
            JobId = FirstJob
        });
        var rejected = await Should.ThrowAsync<DbUpdateException>(() => db.SaveChangesAsync());
        rejected.InnerException.ShouldBeOfType<PostgresException>().ConstraintName.ShouldBe("CK_ImportSourceEntries_MemberCount");
    }

    [Fact]
    public async Task FindUnchangedAsync_HundredThousandEntries_ReadsEachBatchThroughThePathKeyIndex()
    {
        const int entries = 100_000;
        var commands = new CommandLog();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(commands)));
        await SeedRomsAsync(db, 3);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."ImportSourceEntries" ("PathKey", "RelativePath", "SizeBytes", "LastWriteTicks", "Device", "Inode",
                "ChangeTimeNanoseconds", "MemberCount", "TrackingApplied", "JobId")
            SELECT sha256(convert_to('/imports/game-' || n || '.sfc', 'UTF8')), 'imports/game-' || n || '.sfc',
                {Recorded.SizeBytes}, {Recorded.LastWriteTimeUtc.Ticks}, {checked((long)Recorded.Device)}, n,
                {Recorded.ChangeTimeNanoseconds}, 1, TRUE, {FirstJob}
            FROM generate_series(1, {entries}) AS n;
            INSERT INTO romd."ImportSourceEntryRoms" ("PathKey", "MemberIndex", "MemberPath", "RomId")
            SELECT sha256(convert_to('/imports/game-' || n || '.sfc', 'UTF8')), 0, '', 1 + n % 3 FROM generate_series(1, {entries}) AS n;
            ANALYZE romd."ImportSourceEntries";
            ANALYZE romd."ImportSourceEntryRoms";
            """);
        // Probes spread across the whole key space, one full batch.
        var probes = Enumerable.Range(0, ImportSourceIndex.BatchSize).Select(step => 1 + step * (entries / ImportSourceIndex.BatchSize))
            .Select(number => new ImportSourceProbe($"/imports/game-{number}.sfc", Fingerprint(inode: (ulong)number))).ToArray();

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

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FindUnchangedAsync_ChangedOrOversizedArchive_DoesNotScanItsMembership(bool exceedsBudget)
    {
        var commands = new CommandLog();
        await using var db = new RomdDbContext(_database.CreateOptions(options => options.AddInterceptors(commands)));
        await SeedRomsAsync(db, 1);
        var index = new ImportSourceIndex(db);
        int memberCount = exceedsBudget ? 100_001 : 20_000;
        var members = Enumerable.Range(1, memberCount).Select(number => new ImportSourceMember($"game-{number}.sfc", 1)).ToArray();
        await index.RecordAsync(FirstJob, [new("/imports/pack.zip", "pack.zip", Recorded, members, true)], default);

        var probe = exceedsBudget ? Recorded : Fingerprint(inode: 9002);
        (await index.FindUnchangedAsync([new("/imports/pack.zip", probe)], default)).ShouldBeEmpty();

        var lookup = commands.Lookups.ShouldHaveSingleItem();
        await using var connection = new NpgsqlConnection(_database.ConnectionString);
        await connection.OpenAsync();
        await using var explain = new NpgsqlCommand("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + lookup.Sql, connection);
        explain.Parameters.AddRange(lookup.Parameters);
        using var plan = JsonDocument.Parse((await explain.ExecuteScalarAsync()).ShouldBeOfType<string>());
        var scans = Plans(plan.RootElement[0].GetProperty("Plan"))
            .Where(node => node.TryGetProperty("Relation Name", out var name) && name.GetString() == "ImportSourceEntryRoms").ToArray();
        scans.ShouldNotBeEmpty();
        scans.ShouldAllBe(scan => scan.GetProperty("Actual Loops").GetInt32() == 0);
    }

    [Fact]
    public async Task LockLiveRomsStagedAsync_RomDeletedBetweenLookupAndJournal_OmitsItWithoutWaiting()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 2);
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(FirstJob, [Loose("game.sfc", Recorded, 1)], default);
        (await index.FindUnchangedAsync([new("/imports/game.sfc", Recorded)], default)).Count.ShouldBe(1);

        await using var deleter = _database.CreateContext();
        await using var deletion = await deleter.Database.BeginTransactionAsync();
        await deleter.RomFiles.Where(rom => rom.Id == 1).ExecuteDeleteAsync();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        await using (await db.Database.BeginTransactionAsync(deadline.Token))
        {
            var locked = await index.LockLiveRomsStagedAsync([1, 2], deadline.Token);
            locked.Select(rom => rom.Id).ShouldBe([2]);
        }
        await deletion.CommitAsync();
        (await index.FindUnchangedAsync([new("/imports/game.sfc", Recorded)], default)).ShouldBeEmpty();
    }

    [Fact]
    public async Task Schema_ImportSourceTables_HaveExpectedColumnsAndCascades()
    {
        await using var db = _database.CreateContext();

        (await db.Database.SqlQueryRaw<string>("""
            SELECT table_name || '.' || column_name AS "Value" FROM information_schema.columns
            WHERE table_schema = 'romd' AND table_name LIKE 'ImportSource%' AND is_nullable = 'NO' ORDER BY 1
            """).ToArrayAsync()).ShouldBe(
        [
            "ImportSourceCdReceipts.CdSource", "ImportSourceCdReceipts.JobItemId", "ImportSourceCdReceipts.SourceWitness",
            "ImportSourceCdRecoveries.ArchiveOnly", "ImportSourceCdRecoveries.CdSource", "ImportSourceCdRecoveries.CreatedAt",
            "ImportSourceCdRecoveries.JobId", "ImportSourceCdRecoveries.SourceWitness",
            "ImportSourceEntries.ChangeTimeNanoseconds", "ImportSourceEntries.Device", "ImportSourceEntries.Inode",
            "ImportSourceEntries.JobId", "ImportSourceEntries.LastWriteTicks", "ImportSourceEntries.MemberCount", "ImportSourceEntries.PathKey",
            "ImportSourceEntries.RelativePath", "ImportSourceEntries.SizeBytes", "ImportSourceEntries.TrackingApplied",
            "ImportSourceEntryRoms.MemberIndex", "ImportSourceEntryRoms.MemberPath", "ImportSourceEntryRoms.PathKey",
            "ImportSourceEntryRoms.RomId"
        ]);
        (await db.Database.SqlQueryRaw<string>("""
            SELECT table_name || '.' || column_name || ' ' || udt_name AS "Value" FROM information_schema.columns
            WHERE table_schema = 'romd' AND table_name LIKE 'ImportSource%' AND is_nullable <> 'NO' ORDER BY 1
            """).ToArrayAsync()).ShouldBe(["ImportSourceEntries.CdProof jsonb", "ImportSourceEntries.TrackingTitleIds _int4"]);
        (await db.Database.SqlQueryRaw<string>("""
            SELECT indexdef AS "Value" FROM pg_indexes WHERE schemaname = 'romd' AND tablename LIKE 'ImportSource%' ORDER BY indexname
            """).ToArrayAsync()).ShouldBe(
        [
            """CREATE INDEX "IX_ImportSourceEntryRoms_RomId" ON romd."ImportSourceEntryRoms" USING btree ("RomId")""",
            """CREATE UNIQUE INDEX "PK_ImportSourceCdReceipts" ON romd."ImportSourceCdReceipts" USING btree ("JobItemId")""",
            """CREATE UNIQUE INDEX "PK_ImportSourceCdRecoveries" ON romd."ImportSourceCdRecoveries" USING btree ("SourceWitness", "ArchiveOnly")""",
            """CREATE UNIQUE INDEX "PK_ImportSourceEntries" ON romd."ImportSourceEntries" USING btree ("PathKey")""",
            """CREATE UNIQUE INDEX "PK_ImportSourceEntryRoms" ON romd."ImportSourceEntryRoms" USING btree ("PathKey", "MemberIndex")"""
        ]);
        // Job receipts cascade. Pending proofs have no job or file foreign key.
        (await db.Database.SqlQueryRaw<string>("""
            SELECT source.relname || ' -> ' || target.relname || ' ' || c.confdeltype::text AS "Value"
            FROM pg_constraint c
            JOIN pg_class source ON source.oid = c.conrelid
            JOIN pg_class target ON target.oid = c.confrelid
            WHERE c.contype = 'f' AND (source.relname LIKE 'ImportSource%' OR target.relname LIKE 'ImportSource%')
            ORDER BY 1
            """).ToArrayAsync()).ShouldBe(
            ["ImportSourceCdReceipts -> JobItems c", "ImportSourceEntryRoms -> ImportSourceEntries c", "ImportSourceEntryRoms -> Roms c"]);
    }

    [Fact]
    public async Task MigrateAndRecord_LegacyLooseCoverageCarriesOnlyAcrossTheExactRetainedSource()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 2);
        var job = UploadJob.Create("legacy", DateTimeOffset.UtcNow);
        db.Add(UploadJobEntity.FromDomain(job));
        await db.SaveChangesAsync();
        db.JobItems.Add(JobItemEntity.FromDomain(JobItem.ForRom(job.Id, "loose.sfc", 10,
            RomIngestOutcome.Ingested, 1, [10], null, null, DateTimeOffset.UtcNow).WithUploadIdentity()));
        await db.SaveChangesAsync();
        var source = Loose("loose.sfc", Recorded, 1) with { TrackingTitleIds = [999] };
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(job.Id, [source], default);
        var migrator = db.Database.GetService<IMigrator>();
        await migrator.MigrateAsync("20261202030000_LibraryMaterializationClaims");
        await migrator.MigrateAsync();

        (await CoverageOfAsync(source.AbsolutePath, Recorded, 1)).ShouldBeEmpty();

        // Recover A's legacy receipt while recording the now-active B receipt for the same retained ROM.
        await index.RecordAsync(SecondJob, [source with { TrackingTitleIds = [20] }], default);
        (await CoverageOfAsync(source.AbsolutePath, Recorded, 1))[source.AbsolutePath].Order().ShouldBe([10, 20]);
        (await CoverageOfAsync(source.AbsolutePath, Recorded, 2)).ShouldBeEmpty();
        (await CoverageOfAsync(source.AbsolutePath, Fingerprint(inode: 9002), 1)).ShouldBeEmpty();

        var rewritten = Loose("loose.sfc", Fingerprint(inode: 9002), 2) with { TrackingTitleIds = [] };
        await index.RecordAsync(SecondJob, [rewritten], default);

        (await CoverageOfAsync(source.AbsolutePath, Recorded, 1)).ShouldBeEmpty();
        (await CoverageOfAsync(rewritten.AbsolutePath, rewritten.Fingerprint, 2))[rewritten.AbsolutePath].ShouldBeEmpty();

        async Task<IReadOnlyDictionary<string, IReadOnlySet<int>>> CoverageOfAsync(string path, ImportSourceFingerprint version, int romId)
        {
            await using var transaction = await db.Database.BeginTransactionAsync();
            return await index.ReadLooseTrackingCoverageStagedAsync([new(new(path, version), romId, [10, 20, 999])], default);
        }
    }

    [Fact]
    public async Task Migrate_DownAndUp_RestoresAllImportSourceTablesWithoutTouchingRoms()
    {
        await using var db = _database.CreateContext();
        await SeedRomsAsync(db, 1);
        await new ImportSourceIndex(db).RecordAsync(FirstJob, [Loose("loose.sfc", Recorded, 1)], default);
        var migrator = db.Database.GetService<IMigrator>();

        await migrator.MigrateAsync("20261201000000_SetBasedProviderIdentityFingerprints");

        (await TablesAsync(db)).ShouldBeEmpty();
        (await db.RomFiles.CountAsync()).ShouldBe(1);

        await migrator.MigrateAsync();

        (await TablesAsync(db)).ShouldBe(["ImportSourceCdReceipts", "ImportSourceCdRecoveries", "ImportSourceEntries", "ImportSourceEntryRoms"]);
        (await db.Set<ImportSourceEntryEntity>().AnyAsync()).ShouldBeFalse();
        (await db.Set<ImportSourceCdReceiptEntity>().AnyAsync()).ShouldBeFalse();
    }

    private static ImportSourceFingerprint Fingerprint(
        long sizeBytes = 4096, long lastWriteTicks = 0, ulong device = 17, ulong inode = 9001, long changeTime = 1_796_026_500_123_456_789) =>
        ImportSourceFingerprint.From(sizeBytes, LastWrite.AddTicks(lastWriteTicks), device, inode, changeTime, inodesAreStable: true)
            .ShouldNotBeNull();

    private static ImportSourceRecord Loose(string name, ImportSourceFingerprint fingerprint, int romId) =>
        new($"/imports/{name}", $"imports/{name}", fingerprint, [ImportSourceMember.LooseFile(romId)], TrackingApplied: true);

    private static ImportSourceRecord Archive(
        string name, ImportSourceFingerprint fingerprint, bool trackingApplied, params (string Path, int RomId)[] members) =>
        new($"/imports/{name}", $"imports/{name}", fingerprint,
            members.Select(member => new ImportSourceMember(member.Path, member.RomId)).ToArray(), trackingApplied);

    private static void ShouldBe(ImportSourceMatch match, ImportSourceMember[] members, bool trackingApplied, Guid jobId)
    {
        match.Members.ShouldBe(members);
        match.TrackingApplied.ShouldBe(trackingApplied);
        match.JobId.ShouldBe(jobId);
    }

    private async Task WaitForBlockedSourceWriteAsync(Task writer, CancellationToken ct)
    {
        await using var observer = _database.CreateContext();
        while (!writer.IsCompleted && !await observer.Database.SqlQueryRaw<bool>("""
                   SELECT EXISTS (
                       SELECT FROM pg_stat_activity
                       WHERE datname = current_database() AND wait_event_type = 'Lock'
                           AND query LIKE 'INSERT INTO romd."ImportSourceEntries"%'
                   ) AS "Value"
                   """).SingleAsync(ct))
            await Task.Delay(20, ct);
    }

    private static async Task<string[]> TablesAsync(RomdDbContext db) => await db.Database.SqlQueryRaw<string>("""
        SELECT c.relname AS "Value" FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'romd' AND c.relkind = 'r' AND c.relname LIKE 'ImportSource%' ORDER BY c.relname
        """).ToArrayAsync();

    // The index reads only a logical ROM's Id, so these rows skip the media fact graph that publication
    // requires. One command keeps the trigger bypass on a single session.
    private static Task SeedRomsAsync(RomdDbContext db, int roms, int firstId = 1) => db.Database.ExecuteSqlInterpolatedAsync($"""
        SET session_replication_role = replica;
        INSERT INTO romd."Roms" ("Id","OriginalFilename","ContentSha256","ContentSize","Sha1","Md5","Crc32","CreatedAt","CreatedByUserId")
        SELECT n,'game-'||n||'.rom',sha256(('content-'||n)::bytea),1,substring(sha256(('sha1-'||n)::bytea) for 20),decode(md5('md5-'||n),'hex'),int4send(n),0,'00000000-0000-0000-0000-000000000000'::uuid
        FROM generate_series({firstId},{firstId + roms - 1}) n;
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

    private sealed class PauseAfterEntryWrite : DbCommandInterceptor
    {
        private readonly TaskCompletionSource _entryWritten = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public Task EntryWritten => _entryWritten.Task;
        public void Release() => _release.TrySetResult();

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(DbCommand command, CommandExecutedEventData eventData,
            DbDataReader result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.StartsWith("INSERT INTO romd.\"ImportSourceEntries\"", StringComparison.Ordinal))
            {
                _entryWritten.TrySetResult();
                await _release.Task.WaitAsync(cancellationToken);
            }
            return result;
        }
    }

    private sealed class CommandLog : DbCommandInterceptor
    {
        public List<CapturedQuery> Lookups { get; } = [];
        public List<CapturedQuery> HistoricalOutcomeReads { get; } = [];
        public List<string> Writes { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("FROM romd.\"ImportSourceEntries\"", StringComparison.Ordinal))
                Lookups.Add(new(command.CommandText, command.Parameters.Cast<NpgsqlParameter>()
                    .Select(parameter => parameter.Clone()).ToArray()));
            if (command.CommandText.Contains("JOIN romd.\"JobItems\" item", StringComparison.Ordinal))
                HistoricalOutcomeReads.Add(new(command.CommandText, command.Parameters.Cast<NpgsqlParameter>()
                    .Select(parameter => parameter.Clone()).ToArray()));
            if (command.CommandText.StartsWith("INSERT INTO romd.\"ImportSourceEntries\"", StringComparison.Ordinal))
                Writes.Add(command.CommandText);
            return ValueTask.FromResult(result);
        }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("romd.\"ImportSourceEntr", StringComparison.Ordinal)
                || command.CommandText.Contains("FOR KEY SHARE", StringComparison.Ordinal))
                Writes.Add(command.CommandText);
            return ValueTask.FromResult(result);
        }
    }
}
