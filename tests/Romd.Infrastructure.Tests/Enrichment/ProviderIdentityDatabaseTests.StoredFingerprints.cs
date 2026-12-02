using System.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Romd.Admin.Application.Source.Dat.Commands.DeleteDat;
using Romd.Domain.Catalog;
using Romd.Domain.Hashing;
using Romd.Infrastructure.Realtime;
using Romd.Infrastructure.Tests.Enrichment.Helpers;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
using Romd.Persistence.Catalog;
using Romd.Persistence.Entities;
using Romd.Persistence.MetadataProviders;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Enrichment;

public sealed partial class ProviderIdentityDatabaseTests
{
    private const string VersionBeforeStoredFingerprints = "20261201000000_SetBasedProviderIdentityFingerprints";
    private const string LiveFingerprints = "romd.provider_identity_fingerprints_live(integer[],text)";
    private const string DatMatches = "romd.provider_identity_dat_matches(integer)";

    // Every join between two input tables. A foreign key on the child column means a parent row cannot join
    // anything until a child row names it, so the parent needs no trigger on insert or delete.
    private static readonly (string Child, string Column, string Parent)[] InputJoins =
    [
        ("TitleSourceLinks", "TitleId", "Titles"), ("TitleExternalIds", "TitleId", "Titles"),
        ("Titles", "PlatformId", "Platforms"), ("DatFiles", "PlatformId", "Platforms"),
        ("TitleSourceLinks", "SourceEntryId", "SourceEntries"), ("DatGames", "SourceEntryId", "SourceEntries"),
        ("SourceEntries", "CatalogSourceId", "CatalogSources"), ("DatGames", "DatFileId", "DatFiles"),
        ("DatRoms", "DatGameId", "DatGames"), ("DatRoms", "RomFileId", "Roms")
    ];

    private static readonly string[] RowInputs = ["TitleSourceLinks", "TitleExternalIds", "DatGames", "DatRoms"];

    [Fact]
    public async Task StoredFingerprints_LiveFunctionInputs_EachHaveAnInvalidationTrigger()
    {
        await using var db = _database.CreateContext();
        await db.Database.OpenConnectionAsync();
        var connection = (NpgsqlConnection)db.Database.GetDbConnection();

        // A view over each live body makes PostgreSQL list the exact columns the body reads.
        var live = await FunctionBodyAsync(connection, LiveFingerprints);
        var matches = await FunctionBodyAsync(connection, DatMatches);
        System.Text.RegularExpressions.Regex.Matches(live + matches, @"romd\.([a-z_]+)\(").Select(call => call.Groups[1].Value)
            .ShouldBe(["provider_identity_dat_matches"]);
        await ExecuteAsync(connection, $"""
            CREATE TEMP VIEW identity_live_inputs AS
            SELECT count(*) FROM ({live.Replace("title_ids", "ARRAY[1]").Replace("policy_version", "'policy'")}) body;
            CREATE TEMP VIEW identity_match_inputs AS SELECT count(*) FROM ({matches.Replace("title_id", "1")}) body;
            """);
        var inputs = await ReadPairsAsync(connection, """
            SELECT DISTINCT input.relname::text, attribute.attname::text
            FROM pg_rewrite rule
            JOIN pg_depend dependency ON dependency.classid = 'pg_rewrite'::regclass AND dependency.objid = rule.oid
              AND dependency.refclassid = 'pg_class'::regclass AND dependency.refobjsubid > 0
            JOIN pg_class input ON input.oid = dependency.refobjid AND input.relnamespace = 'romd'::regnamespace
            JOIN pg_attribute attribute ON attribute.attrelid = input.oid AND attribute.attnum = dependency.refobjsubid
            WHERE rule.ev_class IN ('identity_live_inputs'::regclass, 'identity_match_inputs'::regclass)
            """);
        inputs.Select(input => input.First).Distinct().Order(StringComparer.Ordinal).ShouldBe(
            ["CatalogSources", "DatFiles", "DatGames", "DatRoms", "Platforms", "Roms", "SourceEntries", "TitleExternalIds", "TitleSourceLinks", "Titles"]);

        // tgtype bits: 4 insert, 8 delete, 16 update. An empty tgattr fires for every column.
        var triggers = await ReadPairsAsync(connection, """
            SELECT input.relname::text, concat_ws(',',
              CASE WHEN trigger.tgtype & 4 <> 0 THEN 'INSERT' END, CASE WHEN trigger.tgtype & 8 <> 0 THEN 'DELETE' END,
              CASE WHEN trigger.tgtype & 16 <> 0 THEN 'UPDATE:' || COALESCE((
                SELECT string_agg(attribute.attname, ':') FROM pg_attribute attribute
                WHERE attribute.attrelid = trigger.tgrelid AND attribute.attnum = ANY(trigger.tgattr::int2[])), '*') END)
            FROM pg_trigger trigger
            JOIN pg_class input ON input.oid = trigger.tgrelid
            JOIN pg_proc function ON function.oid = trigger.tgfoid
            WHERE NOT trigger.tgisinternal AND trigger.tgenabled = 'O' AND trigger.tgtype & 2 = 0
              AND function.pronamespace = 'romd'::regnamespace AND function.proname LIKE 'title\_identity\_input%'
            """);
        bool Fires(string table, string @event) => triggers.Any(trigger => trigger.First == table &&
            trigger.Second.Split(',').Any(fired => fired == @event || fired.StartsWith(@event + ":", StringComparison.Ordinal)));
        foreach (var (table, column) in inputs)
            triggers.Any(trigger => trigger.First == table && trigger.Second.Split(',').Any(fired =>
                    fired == "UPDATE:*" || fired.StartsWith("UPDATE:", StringComparison.Ordinal) && fired.Split(':').Contains(column)))
                .ShouldBeTrue($"no invalidation trigger fires when {table}.{column} is updated");
        foreach (var table in RowInputs)
        {
            Fires(table, "INSERT").ShouldBeTrue($"no invalidation trigger fires when a {table} row is inserted");
            Fires(table, "DELETE").ShouldBeTrue($"no invalidation trigger fires when a {table} row is deleted");
        }

        var foreignKeys = await ReadPairsAsync(connection, """
            SELECT concat(child.relname, '.', attribute.attname), parent.relname::text
            FROM pg_constraint key
            JOIN pg_class child ON child.oid = key.conrelid
            JOIN pg_class parent ON parent.oid = key.confrelid
            JOIN pg_attribute attribute ON attribute.attrelid = key.conrelid AND attribute.attnum = key.conkey[1]
            WHERE key.contype = 'f' AND cardinality(key.conkey) = 1 AND key.connamespace = 'romd'::regnamespace
            """);
        foreach (var (child, column, parent) in InputJoins)
            foreignKeys.ShouldContain(($"{child}.{column}", parent), "a parent row could join without a child row naming it");
        inputs.Select(input => input.First).Distinct().Except(RowInputs).Order(StringComparer.Ordinal)
            .ShouldBe(InputJoins.Select(join => join.Parent).Distinct().Except(RowInputs).Order(StringComparer.Ordinal));
    }

    public static TheoryData<string> InputChanges => new(InputChangeActions.Keys);

    [Theory]
    [MemberData(nameof(InputChanges))]
    public async Task StoredFingerprints_InputChange_LeavesEachStoredValueNullOrLive(string change)
    {
        await using var db = _database.CreateContext();
        await Seed(db);
        await SeedIdentityVariantsAsync(db);
        await RefreshStoredFingerprintsAsync(db);
        (await ReadStoredAsync(db)).ShouldAllBe(row => row.Fingerprint != null);
        var before = await ReadLiveAsync(db);

        await InputChangeActions[change](db);

        var after = await ReadLiveAsync(db);
        after.ShouldNotBe(before, "the change has to move some title's live fingerprint or DAT match flag");
        var stored = await ReadStoredAsync(db);
        stored.Select(row => row.TitleId).ShouldBe(after.Select(row => row.TitleId));
        foreach (var (row, live) in stored.Zip(after))
            if (row.Fingerprint is not null)
                row.ShouldBe(live);
        // What a reader sees: every title's fingerprint, stored or not, is the live one.
        (await db.Titles.OrderBy(title => title.Id)
            .Select(title => ProviderIdentityDatabaseFunctions.Fingerprint(title.Id, ProviderIdentityPolicy.Version)).ToListAsync())
            .ShouldBe(after.Select(row => row.Fingerprint));
    }

    [Fact]
    public async Task StoredFingerprints_ApplicationWriters_LeaveEachStoredValueNullOrLive()
    {
        await using var db = _database.CreateContext();
        await Seed(db);
        await SeedIdentityVariantsAsync(db);
        var dats = new DatRepository(db, TimeProvider.System);

        // Ingest links every declaration of a stored ROM in one statement.
        await db.DatRoms.ExecuteUpdateAsync(set => set.SetProperty(rom => rom.RomFileId, (int?)null));
        await RefreshStoredFingerprintsAsync(db);
        (await dats.LinkDatRomsToRomFileAsync(FamilyRomSha1, 50)).ShouldBe(4);
        await AssertStoredNullOrLiveAsync(db, staleTitles: [1]);
        (await ReadInvalidatedTitleIdsAsync(db)).ShouldBe([1]);

        // Confirming a provider match writes the title's external ID.
        await RefreshStoredFingerprintsAsync(db);
        await AddAutomatic(db, "igdb", "42");
        await AssertStoredNullOrLiveAsync(db, staleTitles: []);
        await db.TitleExternalIds.Where(link => link.TitleId == 1).ExecuteUpdateAsync(set => set.SetProperty(link => link.IsConfirmed, true));
        await AssertStoredNullOrLiveAsync(db, staleTitles: [1]);

        // Pausing a source changes every title it describes and every title whose ROM it also declares.
        await RefreshStoredFingerprintsAsync(db);
        await db.CatalogSources.Where(source => source.Id == 2).ExecuteUpdateAsync(set => set.SetProperty(source => source.Status, "Paused"));
        await AssertStoredNullOrLiveAsync(db, staleTitles: [1]);
    }

    [Fact]
    public async Task StoredFingerprints_DeleteDatVersion_CascadeInvalidatesTitleSharingItsDeclaredRom()
    {
        await using var db = _database.CreateContext();
        await Seed(db);
        await SeedIdentityVariantsAsync(db);
        await RefreshStoredFingerprintsAsync(db);
        var before = await ReadLiveAsync(db);
        (await ReadStoredAsync(db)).ShouldBe(before);
        (await ReadMatchedVersionsAsync()).ShouldBe([1, 2]);
        (await db.TitleSourceLinks.AnyAsync(link => link.SourceEntryId == 3)).ShouldBeFalse();

        var handler = new DeleteDatCommandHandler(
            new DatRepository(db, TimeProvider.System), new SourceLifecycleStore(db),
            new TitleOrphanRepository(db), CatalogProjectionTestFactory.Create(db),
            new LibraryRepository(db), new AdminRealtimeOutbox(db, TimeProvider.System),
            new EfUnitOfWork(db), NullLogger<DeleteDatCommandHandler>.Instance);

        (await handler.HandleAsync(DeleteDatCommand.Create(2).Value)).IsError.ShouldBeFalse();

        (await db.DatFiles.AnyAsync(file => file.Id == 2)).ShouldBeFalse();
        (await db.DatGames.AnyAsync(game => game.DatFileId == 2)).ShouldBeFalse();
        (await db.DatRoms.AnyAsync(rom => rom.DatGameId == 102)).ShouldBeFalse();
        (await db.RomFiles.AnyAsync(rom => rom.Id == 50)).ShouldBeTrue();
        (await ReadMatchedVersionsAsync()).ShouldBe([1]);
        await AssertStoredNullOrLiveAsync(db, staleTitles: [1]);
        var after = await ReadLiveAsync(db);
        after.Single(row => row.TitleId == 1).Fingerprint.ShouldNotBe(before.Single(row => row.TitleId == 1).Fingerprint);
        (await ReadAgreeingFingerprintsAsync(db)).ShouldBe(after.Select(row => row.Fingerprint));
        await RefreshStoredFingerprintsAsync(db);
        (await ReadStoredAsync(db)).ShouldBe(after);

        Task<List<int>> ReadMatchedVersionsAsync() => db.Database.SqlQueryRaw<int>("""
            SELECT DISTINCT "DatFileId" AS "Value" FROM romd.provider_identity_dat_matches(1) ORDER BY "Value"
            """).ToListAsync();
    }

    [Fact]
    public async Task StoredFingerprints_FreshRowForThePolicy_IsReadInsteadOfTheFacts()
    {
        await using var db = _database.CreateContext();
        await Seed(db);
        await SeedIdentityVariantsAsync(db);
        var live = await ReadAgreeingFingerprintsAsync(db);
        (await ReadStoredAsync(db)).ShouldAllBe(row => row.Fingerprint == null && row.HasDatMatches == null);

        // The tests write a marker no fact produces, so a marker read back can only be the stored value.
        await db.Database.ExecuteSqlAsync($"""
            UPDATE romd."TitleIdentityFingerprints" SET "PolicyVersion" = {ProviderIdentityPolicy.Version}, "Fingerprint" = 'stored', "HasDatMatches" = false
            WHERE "TitleId" IN (1, 2);
            UPDATE romd."TitleIdentityFingerprints" SET "PolicyVersion" = 'another-policy', "Fingerprint" = 'stored', "HasDatMatches" = false
            WHERE "TitleId" = 3;
            """);

        (await ReadAgreeingFingerprintsAsync(db)).ShouldBe(["stored", "stored", live[2], live[3]]);
        (await Should.ThrowAsync<PostgresException>(() => db.Database.ExecuteSqlAsync($"""
            UPDATE romd."TitleIdentityFingerprints" SET "Fingerprint" = NULL WHERE "TitleId" = 1
            """))).ConstraintName.ShouldBe("CK_TitleIdentityFingerprints_Fresh");
    }

    [Fact]
    public async Task StoredFingerprints_InputChangeInFlight_HoldsTheRefreshGuardUntilItCommits()
    {
        await using var writer = _database.CreateContext();
        await Seed(writer);
        await SeedIdentityVariantsAsync(writer);
        await using var refresher = _database.CreateContext();
        (await TryFingerprintRefreshAsync(refresher)).ShouldBeTrue();
        await using (var transaction = await writer.Database.BeginTransactionAsync())
        {
            await writer.DatFiles.Where(file => file.Id == 2).ExecuteUpdateAsync(set => set.SetProperty(file => file.Lifecycle, "Superseded"));
            (await TryFingerprintRefreshAsync(refresher)).ShouldBeFalse("a refresh could read facts this change is about to replace");
            await transaction.CommitAsync();
        }
        (await TryFingerprintRefreshAsync(refresher)).ShouldBeTrue();

        // A new title has no stored value to protect, so adding one does not hold the guard.
        await using (var transaction = await writer.Database.BeginTransactionAsync())
        {
            writer.Titles.Add(new TitleEntity { Id = 9, PlatformId = 1, Name = "New", NormalizedName = "new", EnrichmentStatus = "None" });
            await writer.SaveChangesAsync();
            (await TryFingerprintRefreshAsync(refresher)).ShouldBeTrue();
            await transaction.CommitAsync();
        }
        (await ReadStoredAsync(writer)).Single(row => row.TitleId == 9).Fingerprint.ShouldBeNull();
    }

    [Fact]
    public async Task StoredFingerprints_FileLockHeld_UsesIndependentGuard()
    {
        await using var db = _database.CreateContext();
        await Seed(db);
        await using var filePublisher = _database.CreateContext();
        await using var fileTransaction = await filePublisher.Database.BeginTransactionAsync();
        await Sql(filePublisher, "SELECT pg_advisory_xact_lock(147, 0)");

        await using var inputTransaction = await db.Database.BeginTransactionAsync();
        await Sql(db, "SET LOCAL lock_timeout = '1s'");
        await Sql(db, """UPDATE romd."Titles" SET "Name" = 'Renamed' WHERE "Id" = 1""");
        await inputTransaction.CommitAsync();
        (await TryFingerprintRefreshAsync(db)).ShouldBeTrue();
    }

    [Fact]
    public async Task StoredFingerprints_DeclarationIngestOverlapsDatDeletion_DoesNotWaitOnTheTitle()
    {
        await using var ingest = _database.CreateContext();
        await Seed(ingest);
        await SeedIdentityVariantsAsync(ingest);
        await ingest.DatRoms.ExecuteUpdateAsync(set => set.SetProperty(rom => rom.RomFileId, (int?)null));
        await RefreshStoredFingerprintsAsync(ingest);

        // Lifecycle deletion locks its affected titles before deleting versions and their declarations.
        await using var deletion = _database.CreateContext();
        await using var deletionTransaction = await deletion.Database.BeginTransactionAsync();
        await Sql(deletion, """SELECT "Id" FROM romd."Titles" WHERE "Id" = 1 FOR UPDATE""");

        await using (var ingestTransaction = await ingest.Database.BeginTransactionAsync())
        {
            await Sql(ingest, "SET LOCAL lock_timeout = '1s'");
            var dats = new DatRepository(ingest, TimeProvider.System);
            (await dats.LinkDatRomsToRomFileAsync(FamilyRomSha1, 50)).ShouldBe(4);
            await ingestTransaction.CommitAsync();
        }

        await deletion.DatFiles.Where(file => file.Id == 2).ExecuteDeleteAsync();
        await deletionTransaction.CommitAsync();

        await AssertStoredNullOrLiveAsync(ingest, staleTitles: [1]);
    }

    [Fact]
    public async Task StoredFingerprints_ConcurrentChangesForTheSameTitle_InvalidateIndependently()
    {
        await using var first = _database.CreateContext();
        await Seed(first);
        await SeedIdentityVariantsAsync(first);
        await RefreshStoredFingerprintsAsync(first);
        await using var second = _database.CreateContext();

        await using var firstTransaction = await first.Database.BeginTransactionAsync();
        await Sql(first, """UPDATE romd."Titles" SET "Name" = 'Renamed' WHERE "Id" = 1""");
        await using var secondTransaction = await second.Database.BeginTransactionAsync();
        await Sql(second, "SET LOCAL lock_timeout = '1s'");
        await Sql(second, """UPDATE romd."DatGames" SET "Year" = '1995' WHERE "Id" = 1""");
        await secondTransaction.CommitAsync();
        await firstTransaction.CommitAsync();

        (await ReadInvalidatedTitleIdsAsync(first)).ShouldBe([1, 1]);
        await AssertStoredNullOrLiveAsync(first, staleTitles: [1]);
        await RefreshStoredFingerprintsAsync(first);
        (await ReadInvalidatedTitleIdsAsync(first)).ShouldBeEmpty();
        await AssertStoredNullOrLiveAsync(first, staleTitles: []);
    }

    [Fact]
    public async Task StoredFingerprints_ConcurrentDeclarationAndSourceLinkMove_KeepEachCommittedGraphCurrent()
    {
        await using var declaration = _database.CreateContext();
        await Seed(declaration);
        await SeedIdentityVariantsAsync(declaration);
        await RefreshStoredFingerprintsAsync(declaration);
        await using var link = _database.CreateContext();
        await using var observer = _database.CreateContext();

        await using var declare = await declaration.Database.BeginTransactionAsync();
        declaration.DatRoms.Add(MatchedRom(21));
        await declaration.SaveChangesAsync();

        await using var move = await link.Database.BeginTransactionAsync();
        await Sql(link, "SET LOCAL lock_timeout = '1s'");
        (await link.TitleSourceLinks.Where(value => value.SourceEntryId == 21 && value.TitleId == 2)
            .ExecuteUpdateAsync(set => set.SetProperty(value => value.TitleId, 3))).ShouldBe(1);

        await AssertStoredNullOrLiveAsync(observer, staleTitles: []);
        await move.CommitAsync();
        await AssertStoredNullOrLiveAsync(observer, staleTitles: [2, 3]);
        (await ReadLiveAsync(observer)).Single(row => row.TitleId == 3).HasDatMatches.ShouldBe(false);

        await declare.CommitAsync();

        await AssertStoredNullOrLiveAsync(observer, staleTitles: [1, 2, 3]);
        var after = await ReadLiveAsync(observer);
        after.Single(row => row.TitleId == 3).HasDatMatches.ShouldBe(true);
        (await ReadAgreeingFingerprintsAsync(observer)).ShouldBe(after.Select(row => row.Fingerprint));
        await RefreshStoredFingerprintsAsync(observer);
        (await ReadStoredAsync(observer)).ShouldBe(after);
    }

    [Fact]
    public async Task StoredFingerprints_WriterChangesInputDuringRefresh_InvalidatesTheJustPublishedFingerprint()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        await using var refresher = _database.CreateContext();
        await Seed(refresher);
        await SeedIdentityVariantsAsync(refresher);
        await using var writer = _database.CreateContext();
        await using var observer = _database.CreateContext();
        await using var refreshTransaction = await refresher.Database.BeginTransactionAsync(timeout.Token);
        (await TryFingerprintRefreshAsync(refresher)).ShouldBeTrue();

        var before = await ReadLiveAsync(refresher);
        await writer.Database.OpenConnectionAsync(timeout.Token);
        int writerPid = ((NpgsqlConnection)writer.Database.GetDbConnection()).ProcessID;
        var write = writer.DatGames.Where(game => game.Id == 1)
            .ExecuteUpdateAsync(set => set.SetProperty(game => game.Year, "1995"), timeout.Token);
        while (!await observer.Database.SqlQuery<int>($"SELECT cardinality(pg_blocking_pids({writerPid})) AS \"Value\"")
                   .AnyAsync(count => count > 0, timeout.Token))
            await Task.Delay(TimeSpan.FromMilliseconds(20), timeout.Token);

        (await ReadLiveAsync(refresher)).ShouldBe(before);
        await WriteStoredFingerprintsAsync(refresher);
        await refreshTransaction.CommitAsync(timeout.Token);
        (await write).ShouldBe(1);

        (await ReadLiveAsync(observer)).ShouldNotBe(before);
        await AssertStoredNullOrLiveAsync(observer, staleTitles: [1]);
    }

    [Fact]
    public async Task StoredFingerprints_ReaderKeepsAnEarlierSnapshot_SeesTheEarlierLiveFingerprint()
    {
        await using var writer = _database.CreateContext();
        await Seed(writer);
        await SeedIdentityVariantsAsync(writer);
        await RefreshStoredFingerprintsAsync(writer);
        await using var reader = _database.CreateContext();
        await using var snapshot = await reader.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        var before = await ReadLiveAsync(reader);

        await Sql(writer, """UPDATE romd."DatGames" SET "Year" = '1995' WHERE "Id" = 1""");
        await AssertStoredNullOrLiveAsync(writer, staleTitles: [1]);
        (await ReadLiveAsync(writer)).ShouldNotBe(before);

        (await ReadStoredAsync(reader)).ShouldBe(before);
        (await ReadLiveAsync(reader)).ShouldBe(before);
    }

    [Theory]
    [InlineData(IsolationLevel.RepeatableRead)]
    [InlineData(IsolationLevel.Serializable)]
    public async Task StoredFingerprints_WriteWithFixedSnapshot_RejectsTheInputChange(IsolationLevel isolation)
    {
        await using var db = _database.CreateContext();
        await Seed(db);
        await using var tx = await db.Database.BeginTransactionAsync(isolation);

        var error = await Should.ThrowAsync<PostgresException>(() => Sql(db,
            """UPDATE romd."Titles" SET "Name" = 'Renamed' WHERE "Id" = 1"""));

        error.MessageText.ShouldBe("Fingerprint inputs require a read committed transaction");
    }

    [Fact]
    public async Task Downgrade_StoredFingerprintMigration_KeepsFingerprintsFactsAndTrust()
    {
        await using (var db = _database.CreateContext())
        {
            await Seed(db);
            await SeedIdentityVariantsAsync(db);
            await AddAutomatic(db, "igdb", "42");
            await RefreshStoredFingerprintsAsync(db);
        }
        var current = await ReadFactsAndTrustAsync();
        List<string> fingerprints;
        await using (var db = _database.CreateContext())
            fingerprints = await ReadAgreeingFingerprintsAsync(db);

        await EnrichmentFactsParity.MigrateAsync(_database, VersionBeforeStoredFingerprints);

        var previous = await ReadFactsAndTrustAsync();
        previous.Facts.ShouldBe(current.Facts);
        previous.Trusted.ShouldBe(current.Trusted);
        await using (var downgraded = _database.CreateContext())
        {
            (await ReadAgreeingFingerprintsAsync(downgraded)).ShouldBe(fingerprints);
            (await downgraded.Database.SqlQuery<int>($"""
                SELECT (SELECT count(*) FROM pg_class WHERE relnamespace = 'romd'::regnamespace AND relname IN
                    ('TitleIdentityFingerprints', 'TitleIdentityFingerprintInvalidations', 'FreshTitleIdentityFingerprints'))::int
                  + (SELECT count(*) FROM pg_proc WHERE pronamespace = 'romd'::regnamespace
                      AND (proname LIKE 'title\_identity\_%' OR proname = 'provider_identity_fingerprints_live'))::int
                  + (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'title\_identity\_%')::int AS "Value"
                """).SingleAsync()).ShouldBe(0);
            // A title added on the previous schema gets its row from the migration's backfill.
            downgraded.Titles.Add(new TitleEntity { Id = 9, PlatformId = 1, Name = "Added", NormalizedName = "added", EnrichmentStatus = "None" });
            await downgraded.SaveChangesAsync();
        }

        await EnrichmentFactsParity.MigrateAsync(_database, null);

        await using var upgraded = _database.CreateContext();
        (await ReadStoredAsync(upgraded)).ShouldBe(new[] { 1, 2, 3, 4, 9 }.Select(title => new StoredFingerprint(title, null, null)));
        (await upgraded.Titles.Where(title => title.Id <= 4).OrderBy(title => title.Id)
            .Select(title => ProviderIdentityDatabaseFunctions.Fingerprint(title.Id, ProviderIdentityPolicy.Version)).ToListAsync()).ShouldBe(fingerprints);
    }

    private sealed record StoredFingerprint(int TitleId, string? Fingerprint, bool? HasDatMatches);

    private static Task<bool> TryFingerprintRefreshAsync(RomdDbContext db) => db.Database.SqlQuery<bool>($"""
        SELECT romd.title_identity_try_lock_refresh() AS "Value"
        """).SingleAsync();

    private static async Task RefreshStoredFingerprintsAsync(RomdDbContext db,
        string policyVersion = ProviderIdentityPolicy.Version)
    {
        await using var transaction = await db.Database.BeginTransactionAsync();
        (await TryFingerprintRefreshAsync(db)).ShouldBeTrue();
        await WriteStoredFingerprintsAsync(db, policyVersion);
        await transaction.CommitAsync();
    }

    // Recompute all rows in the fixture. The worker will claim and recompute bounded batches.
    private static Task WriteStoredFingerprintsAsync(RomdDbContext db,
        string policyVersion = ProviderIdentityPolicy.Version) => db.Database.ExecuteSqlAsync($"""
        UPDATE romd."TitleIdentityFingerprints" stored
        SET "PolicyVersion" = {policyVersion}, "Fingerprint" = live."Fingerprint", "HasDatMatches" = live."HasDatMatches"
        FROM romd.provider_identity_fingerprints_live(ARRAY(SELECT "Id" FROM romd."Titles"), {policyVersion}) live
        WHERE live."TitleId" = stored."TitleId";
        DELETE FROM romd."TitleIdentityFingerprintInvalidations"
        """);

    private static Task<List<StoredFingerprint>> ReadStoredAsync(RomdDbContext db) => db.Database.SqlQuery<StoredFingerprint>($"""
        SELECT stored."TitleId", fresh."Fingerprint", fresh."HasDatMatches"
        FROM romd."TitleIdentityFingerprints" stored
        LEFT JOIN romd."FreshTitleIdentityFingerprints" fresh USING ("TitleId")
        ORDER BY stored."TitleId"
        """).ToListAsync();

    private static Task<List<int>> ReadInvalidatedTitleIdsAsync(RomdDbContext db) => db.Database.SqlQuery<int>($"""
        SELECT "TitleId" AS "Value" FROM romd."TitleIdentityFingerprintInvalidations" ORDER BY "TitleId"
        """).ToListAsync();

    private static Task<List<StoredFingerprint>> ReadLiveAsync(RomdDbContext db) => db.Database.SqlQuery<StoredFingerprint>($"""
        SELECT "TitleId", "Fingerprint", "HasDatMatches"
        FROM romd.provider_identity_fingerprints_live(ARRAY(SELECT "Id" FROM romd."Titles"), {ProviderIdentityPolicy.Version})
        ORDER BY "TitleId"
        """).ToListAsync();

    private static async Task AssertStoredNullOrLiveAsync(RomdDbContext db, int[] staleTitles)
    {
        var live = await ReadLiveAsync(db);
        var stored = await ReadStoredAsync(db);
        stored.Where(row => row.Fingerprint is not null).ShouldBeSubsetOf(live);
        stored.Where(row => row.Fingerprint is null).Select(row => row.TitleId).ShouldBe(staleTitles);
    }

    private static async Task<string> FunctionBodyAsync(NpgsqlConnection connection, string signature)
    {
        await using var read = new NpgsqlCommand($"SELECT prosrc FROM pg_proc WHERE oid = '{signature}'::regprocedure", connection);
        return ((string)(await read.ExecuteScalarAsync())!).Trim().TrimEnd(';');
    }

    private static async Task ExecuteAsync(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }

    private static async Task<List<(string First, string Second)>> ReadPairsAsync(NpgsqlConnection connection, string sql)
    {
        var pairs = new List<(string, string)>();
        await using var command = new NpgsqlCommand(sql, connection);
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
            pairs.Add((reader.GetString(0), reader.GetString(1)));
        return pairs;
    }

    private static Task Sql(RomdDbContext db, string sql) => db.Database.ExecuteSqlRawAsync(sql);

    // One change per event and input column, each chosen to move a title of the variants fixture. A stored ROM's
    // hash is not here: the schema refuses that change ("Verified logical identities are immutable").
    private static readonly Dictionary<string, Func<RomdDbContext, Task>> InputChangeActions = new()
    {
        ["title renamed"] = db => Sql(db, """UPDATE romd."Titles" SET "Name" = 'Renamed' WHERE "Id" = 3"""),
        ["title moved to another platform"] = db => Sql(db, """UPDATE romd."Titles" SET "PlatformId" = 2 WHERE "Id" = 1"""),
        ["title added"] = async db =>
        {
            db.Titles.Add(new TitleEntity { Id = 9, PlatformId = 2, Name = "New", NormalizedName = "new", EnrichmentStatus = "None" });
            await db.SaveChangesAsync();
        },
        ["title deleted"] = db => Sql(db, """DELETE FROM romd."Titles" WHERE "Id" = 3"""),
        ["platform renamed"] = db => Sql(db, """UPDATE romd."Platforms" SET "Name" = 'Renamed' WHERE "Id" = 1"""),
        ["platform short name changed"] = db => Sql(db, """UPDATE romd."Platforms" SET "ShortName" = 'renamed' WHERE "Id" = 1"""),
        ["source link added"] = async db =>
        {
            db.TitleSourceLinks.Add(new TitleSourceLinkEntity { SourceEntryId = 3, TitleId = 3 });
            await db.SaveChangesAsync();
        },
        ["source link deleted"] = db => Sql(db, """DELETE FROM romd."TitleSourceLinks" WHERE "SourceEntryId" = 21"""),
        ["source link moved to another title"] = db => Sql(db, """UPDATE romd."TitleSourceLinks" SET "TitleId" = 3 WHERE "SourceEntryId" = 1"""),
        ["source links deleted in bulk"] = db => Sql(db, """DELETE FROM romd."TitleSourceLinks" WHERE "SourceEntryId" IN (1, 21, 40)"""),
        ["confirmed external ID added"] = async db =>
        {
            db.TitleExternalIds.Add(TitleExternalIdEntity.FromDomain(TitleExternalId.CreateNew(3, "c", "c", 1, createdAt: DateTimeOffset.UnixEpoch)));
            await db.SaveChangesAsync();
            await db.TitleExternalIds.Where(link => link.TitleId == 3).ExecuteUpdateAsync(set => set.SetProperty(link => link.IsConfirmed, true));
        },
        ["external ID confirmed"] = db => Sql(db, """UPDATE romd."TitleExternalIds" SET "IsConfirmed" = true WHERE "Provider" = 'unconfirmed'"""),
        ["confirmed external ID changed"] = db => Sql(db, """UPDATE romd."TitleExternalIds" SET "ExternalId" = 'changed' WHERE "Provider" = 'a'"""),
        ["confirmed provider changed"] = db => Sql(db, """UPDATE romd."TitleExternalIds" SET "Provider" = 'z' WHERE "Provider" = 'a'"""),
        ["confirmed external ID moved to another title"] = db => Sql(db, """UPDATE romd."TitleExternalIds" SET "TitleId" = 4 WHERE "Provider" = 'a'"""),
        ["confirmed external ID deleted"] = db => Sql(db, """DELETE FROM romd."TitleExternalIds" WHERE "Provider" = 'b'"""),
        ["release renamed"] = db => Sql(db, """UPDATE romd."DatGames" SET "Name" = 'Renamed' WHERE "Id" = 20"""),
        ["release year changed"] = db => Sql(db, """UPDATE romd."DatGames" SET "Year" = '1992' WHERE "Id" = 21"""),
        ["releases updated in bulk"] = db => Sql(db, """UPDATE romd."DatGames" SET "Year" = '1992' WHERE "Id" IN (1, 20, 21)"""),
        ["BIOS release becomes a game"] = db => Sql(db, """UPDATE romd."DatGames" SET "IsBios" = false WHERE "Id" = 2"""),
        ["release moved to another source entry"] = db => Sql(db, """UPDATE romd."DatGames" SET "SourceEntryId" = 1 WHERE "Id" = 21"""),
        ["release moved to a superseded version"] = db => Sql(db, """UPDATE romd."DatGames" SET "DatFileId" = 5 WHERE "Id" = 21"""),
        ["release added"] = async db =>
        {
            db.DatGames.Add(new DatGameEntity { Id = 23, DatFileId = 1, SourceEntryId = 20, Name = "Other (Japan)" });
            await db.SaveChangesAsync();
        },
        ["release deleted"] = db => Sql(db, """DELETE FROM romd."DatGames" WHERE "Id" = 21"""),
        ["releases deleted with their ROM declarations"] = db => Sql(db, """
            DELETE FROM romd."DatRoms" WHERE "DatGameId" IN (1, 102);
            DELETE FROM romd."DatGames" WHERE "Id" IN (1, 102);
            """),
        ["ROM declaration linked"] = async db =>
        {
            db.DatRoms.Add(MatchedRom(20));
            await db.SaveChangesAsync();
        },
        ["competing ROM declaration unlinked"] = db => Sql(db, """UPDATE romd."DatRoms" SET "RomFileId" = NULL WHERE "DatGameId" = 102"""),
        ["own ROM declaration deleted"] = db => Sql(db, """DELETE FROM romd."DatRoms" WHERE "DatGameId" = 1"""),
        ["competing ROM declaration hash changed"] = db => Sql(db, """UPDATE romd."DatRoms" SET "Sha1" = decode(repeat('ab', 20), 'hex') WHERE "DatGameId" = 102"""),
        ["ROM declaration moved to another release"] = db => Sql(db, """UPDATE romd."DatRoms" SET "DatGameId" = 21 WHERE "DatGameId" = 102"""),
        ["DAT version superseded"] = db => Sql(db, """UPDATE romd."DatFiles" SET "Lifecycle" = 'Superseded', "SupersededAt" = 0 WHERE "Id" = 2"""),
        ["DAT version moved to the title's platform"] = db => Sql(db, """UPDATE romd."DatFiles" SET "PlatformId" = 1 WHERE "Id" = 6"""),
        ["source entry moved to an active source"] = db => Sql(db, """UPDATE romd."SourceEntries" SET "CatalogSourceId" = 1 WHERE "Id" = 40"""),
        ["source resumed"] = db => Sql(db, """UPDATE romd."CatalogSources" SET "Status" = 'Active' WHERE "Id" = 3"""),
        ["source paused"] = db => Sql(db, """UPDATE romd."CatalogSources" SET "Status" = 'Paused' WHERE "Id" = 2""")
    };
}
