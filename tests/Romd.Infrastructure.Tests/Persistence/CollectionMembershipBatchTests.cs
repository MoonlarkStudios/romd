using System.Diagnostics;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Romd.Consumer.Application.Browse;
using Romd.Domain.Catalog;
using Romd.Domain.Libraries;
using Romd.Infrastructure.Libraries;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;
using Xunit.Abstractions;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed class CollectionMembershipBatchTests(ITestOutputHelper output)
{
    private const int Size = 30_000;
    private const int CollectionId = 30;
    private static readonly DateTimeOffset Now = new(2026, 12, 31, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task ReviewedSelection_ThirtyThousandAddsAndRemovals_InvalidateEachSourceOncePerStatement()
    {
        await using var database = PostgreSqlTestDatabase.Create();
        await using var db = database.CreateContext();
        await SeedAsync(db, Size);
        var store = new CollectionRepository(db, Substitute.For<IConsumerReleaseSelector>());
        var ids = Enumerable.Range(1, Size).ToArray();
        var rules = new CatalogRuleSet([new(10, null, false)], []);
        await WriteAsync("Add", new(ids, [], ids, [], rules, [], [], []));
        (await db.CollectionItems.CountAsync()).ShouldBe(Size);
        (await db.Libraries.SingleAsync()).NeedsMaterialization.ShouldBeFalse();

        await WriteAsync("Remove", new([], ids, [], [], CatalogRuleSet.Empty, [], [], []));
        (await db.CollectionItems.AnyAsync()).ShouldBeFalse();
        (await db.Libraries.AsNoTracking().SingleAsync()).NeedsMaterialization.ShouldBeTrue();

        async Task WriteAsync(string label, SelectionWrite write)
        {
            await using var tx = await db.Database.BeginTransactionAsync();
            var baseline = await WritesAsync(db);
            var watch = Stopwatch.StartNew();
            (await store.LockForAppendStagedAsync(CollectionId, default)).ShouldBeTrue();
            var revision = await store.AppendStagedAsync(CollectionId, write, Guid.Empty, Now, default);
            watch.Stop();
            // One trigger update plus the explicit reviewed rules and receipt.
            await AssertWritesAsync(db, baseline, collections: 2, libraries: 1);
            await tx.CommitAsync();
            output.WriteLine($"{label} {Size} games took {watch.ElapsedMilliseconds} ms before commit");
            (await db.Collections.Select(c => c.MembershipRevision).SingleAsync()).ShouldBe(revision);
        }
    }

    [Fact]
    public async Task DynamicRefresh_FullBatchBlockedByRebuild_StillRefreshesHealthyCollectionAndRetriesBlockedOnes()
    {
        await using var database = PostgreSqlTestDatabase.Create();
        await using var db = database.CreateContext();
        await SeedAsync(db, 1);
        db.Platforms.Add(new() { Id = 11, Name = "SNES", ShortName = "snes", CreatedAt = Now, CatalogRebuildState = CatalogRebuildState.Failed });
        const int healthy = 117;
        for (int id = 101; id <= healthy; id++)
        {
            var rules = new CatalogRuleSet([new(id == healthy ? 10 : 11, null, false)], []);
            db.Collections.Add(new()
            {
                Id = id,
                Name = $"Dynamic {id}",
                CreatedAt = Now,
                Behavior = Romd.Domain.Collections.CollectionBehavior.Smart,
                CatalogRulesJson = JsonSerializer.Serialize(rules)
            });
        }
        await db.SaveChangesAsync();

        await using var services = new ServiceCollection()
            .AddScoped(_ => database.CreateContext())
            .AddScoped<IUnitOfWork, EfUnitOfWork>()
            .AddSingleton(Substitute.For<IConsumerReleaseSelector>())
            .AddScoped<ISmartCollectionRefreshStore, CollectionRepository>()
            .BuildServiceProvider();
        using var worker = new SmartCollectionWorker(services.GetRequiredService<IServiceScopeFactory>(), TimeProvider.System,
            NullLogger<SmartCollectionWorker>.Instance);
        await worker.ProcessPendingAsync(default);
        (await db.CollectionItems.AnyAsync()).ShouldBeFalse();
        await worker.ProcessPendingAsync(default);
        (await db.CollectionItems.SingleAsync()).CollectionId.ShouldBe(healthy);

        var store = new CollectionRepository(db, Substitute.For<IConsumerReleaseSelector>());
        (await store.PendingAsync(Now, 0, default)).Select(r => r.Id).ShouldBe(Enumerable.Range(101, 16));
        await db.Platforms.Where(p => p.Id == 11).ExecuteUpdateAsync(set => set.SetProperty(p => p.CatalogRebuildState, CatalogRebuildState.Clean));
        await worker.ProcessPendingAsync(default);
        await worker.ProcessPendingAsync(default);
        (await store.PendingAsync(Now, 0, default)).ShouldBeEmpty();
    }

    [Fact]
    public async Task DynamicRefresh_ThirtyThousandOutAndIn_UsesTwoStatementsAndPreservesPinSkipAndOrder()
    {
        await using var database = PostgreSqlTestDatabase.Create();
        await using var db = database.CreateContext();
        await SeedAsync(db, 2 * Size + 2);
        var store = new CollectionRepository(db, Substitute.For<IConsumerReleaseSelector>());
        const int skipped = 2 * Size + 2;
        const int pinned = Size + 1;
        var rules = new CatalogRuleSet([new(10, null, true)], [skipped]);
        string json = JsonSerializer.Serialize(rules);
        await db.Collections.ExecuteUpdateAsync(set => set.SetProperty(c => c.CatalogRulesJson, json)
            .SetProperty(c => c.Behavior, Romd.Domain.Collections.CollectionBehavior.Smart));
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."CollectionItems" ("CollectionId", "TitleId", "SortOrder", "AddedAt", "CreatedAt", "CreatedByUserId", "FollowsRule", "Note")
            SELECT {CollectionId}, n, n - 1, 0, 0, '00000000-0000-0000-0000-000000000000', n <> {pinned},
                   CASE WHEN n = {pinned} THEN 'Keep me' END
            FROM generate_series(1, {pinned}) n
            """);

        await RefreshAsync(2);
        var first = await db.CollectionItems.SingleAsync(i => i.SortOrder == 0);
        first.TitleId.ShouldBe(pinned);
        first.Note.ShouldBe("Keep me");
        first.FollowsRule.ShouldBeFalse();
        var arrivals = await db.CollectionItems.Where(i => i.FollowsRule).OrderBy(i => i.SortOrder)
            .Select(i => i.TitleId).ToArrayAsync();
        arrivals.ShouldBe(Enumerable.Range(pinned + 1, Size));
        (await db.CollectionItems.AnyAsync(i => i.TitleId == skipped)).ShouldBeFalse();

        // A new catalog observation with unchanged membership must not invalidate a review.
        await db.Titles.Where(t => t.Id == pinned).ExecuteUpdateAsync(set => set.SetProperty(t => t.HasLocalPayload, true));
        await RefreshAsync(0);

        async Task RefreshAsync(int expected)
        {
            var request = (await store.PendingAsync(Now, 0, default)).Single();
            await using var tx = await db.Database.BeginTransactionAsync();
            var baseline = await WritesAsync(db);
            var watch = Stopwatch.StartNew();
            (await store.StageRefreshAsync(request, Now, default)).ShouldBeTrue();
            watch.Stop();
            await AssertWritesAsync(db, baseline, expected, expected);
            await tx.CommitAsync();
            output.WriteLine($"Refresh with {expected} membership changesets took {watch.ElapsedMilliseconds} ms before commit");
            (await store.PendingAsync(Now, 0, default)).ShouldBeEmpty();
        }
    }

    [Fact]
    public async Task MultipleCollections_UpdateSharedUsersOnceAndKeepExcludeAndMoveSemantics()
    {
        await using var database = PostgreSqlTestDatabase.Create();
        await using var db = database.CreateContext();
        await SeedAsync(db, 4);
        db.Collections.Add(new CollectionEntity { Id = 31, Name = "Excluded", CreatedAt = Now });
        db.LibraryCollectionSources.Add(new() { LibraryId = 40, CollectionId = 31, Role = 2 });
        await db.SaveChangesAsync();
        var before = await db.Collections.ToDictionaryAsync(c => c.Id, c => c.MembershipRevision);
        await using var tx = await db.Database.BeginTransactionAsync();
        var baseline = await WritesAsync(db);
        await db.Database.ExecuteSqlRawAsync("""
            INSERT INTO romd."CollectionItems" ("CollectionId", "TitleId", "SortOrder", "AddedAt", "CreatedAt", "CreatedByUserId")
            SELECT collection, title, title, 0, 0, '00000000-0000-0000-0000-000000000000'
            FROM (VALUES (31, 3), (30, 1), (30, 2)) AS items(collection, title)
            """);
        await AssertWritesAsync(db, baseline, collections: 2, libraries: 1);
        (await db.Libraries.AsNoTracking().SingleAsync()).NeedsMaterialization.ShouldBeTrue();
        foreach (var collection in await db.Collections.AsNoTracking().ToListAsync())
            collection.MembershipRevision.ShouldNotBe(before[collection.Id]);

        await db.CollectionItems.Where(i => i.TitleId == 2).ExecuteUpdateAsync(set => set.SetProperty(i => i.CollectionId, 31));
        await AssertWritesAsync(db, baseline, collections: 4, libraries: 2);
        await db.CollectionItems.ExecuteDeleteAsync();
        await AssertWritesAsync(db, baseline, collections: 6, libraries: 3);
        await tx.RollbackAsync();
        (await db.CollectionItems.AnyAsync()).ShouldBeFalse();
        (await db.Libraries.AsNoTracking().SingleAsync()).NeedsMaterialization.ShouldBeFalse();
    }

    // Compare deltas so unflushed counters from earlier work on a pooled connection
    // don't affect the check. This catches per-game and per-page fan-out at any machine speed.
    private static async Task AssertWritesAsync(RomdDbContext db, long[] baseline, int collections, int libraries)
    {
        var writes = await WritesAsync(db);
        writes.ShouldBe([baseline[0] + collections, baseline[1] + libraries]);
    }

    private static Task<long[]> WritesAsync(RomdDbContext db) =>
        db.Database.SqlQueryRaw<long>("""
            SELECT n_tup_upd AS "Value" FROM pg_stat_xact_user_tables
            WHERE schemaname = 'romd' AND relname IN ('Collections', 'Libraries') ORDER BY relname
            """).ToArrayAsync();

    private static async Task SeedAsync(RomdDbContext db, int count)
    {
        db.Platforms.Add(new() { Id = 10, Name = "NES", ShortName = "nes", CreatedAt = Now });
        db.Collections.Add(new() { Id = CollectionId, Name = "Games", CreatedAt = Now });
        db.Libraries.Add(new LibraryEntity
        {
            Id = 40,
            Name = "Audience",
            CreatedAt = Now,
            SelectionSources = [new() { CollectionId = CollectionId }]
        });
        await db.SaveChangesAsync();
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."Titles" ("Id", "PlatformId", "Name", "NormalizedName", "EnrichmentStatus", "CreatedAt", "CreatedByUserId", "HasLocalPayload", "RetainWithoutCatalog", "FieldProvenanceJson", "Revision")
            SELECT n, 10, 'Game', 'game ' || n, 'None', 0, '00000000-0000-0000-0000-000000000000',
                   n > {Size + 1}, false, json_build_object()::text, gen_random_uuid()
            FROM generate_series(1, {count}) n
            """);
        db.ChangeTracker.Clear();
    }
}
