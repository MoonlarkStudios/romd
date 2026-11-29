using System.Reflection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Romd.Admin.Application.Catalog;
using NSubstitute;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Source.Dat;
using Romd.Domain.Catalog;
using Romd.Domain.Libraries;
using Romd.Persistence;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.Infrastructure.Source;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Source;

public sealed class CatalogProjectionRecoveryDispatcherTests
{
    [Fact]
    public async Task RecoverPendingAsync_DirtyAndFailedPlatforms_RebuildsToCleanAndFlagsAffectedLibraries()
    {
        await using var database = await TestDatabase.CreateAsync();
        SeedPlatform(database.Context, platformId: 10, CatalogRebuildState.Dirty);
        SeedPlatform(database.Context, platformId: 11, CatalogRebuildState.Failed);
        SeedPlatform(database.Context, platformId: 12, CatalogRebuildState.Clean);
        SeedLibrary(database.Context, libraryId: 3);
        await database.Context.SaveChangesAsync();
        database.Context.ChangeTracker.Clear();

        await RecoverPendingAsync(database.RealProjectionService(), database.RealLibraryRepository());

        var platforms = await database.Context.Platforms.AsNoTracking()
            .OrderBy(p => p.Id)
            .ToListAsync();
        platforms.Select(p => p.CatalogRebuildState).ShouldAllBe(state => state == CatalogRebuildState.Clean);
        platforms.Single(p => p.Id == 10).CatalogRebuiltAt.ShouldNotBeNull();
        platforms.Single(p => p.Id == 11).CatalogRebuiltAt.ShouldNotBeNull();
        // The already-Clean platform was not rebuilt.
        platforms.Single(p => p.Id == 12).CatalogRebuiltAt.ShouldBeNull();
        (await database.Context.Libraries.AsNoTracking().SingleAsync(l => l.Id == 3))
            .NeedsMaterialization.ShouldBeTrue();
    }

    [Fact]
    public async Task RecoverPendingAsync_SecondPass_IsDuplicateSafeAndDoesNotTouchCleanPlatforms()
    {
        await using var database = await TestDatabase.CreateAsync();
        SeedPlatform(database.Context, platformId: 10, CatalogRebuildState.Dirty);
        SeedLibrary(database.Context, libraryId: 3);
        await database.Context.SaveChangesAsync();
        database.Context.ChangeTracker.Clear();

        await RecoverPendingAsync(database.RealProjectionService(), database.RealLibraryRepository());
        var recoveredAt = (await database.Context.Platforms.AsNoTracking().SingleAsync(p => p.Id == 10))
            .CatalogRebuiltAt.ShouldNotBeNull();
        await database.Context.Libraries
            .Where(l => l.Id == 3)
            .ExecuteUpdateAsync(s => s.SetProperty(l => l.NeedsMaterialization, false));

        await RecoverPendingAsync(database.RealProjectionService(), database.RealLibraryRepository());

        var platform = await database.Context.Platforms.AsNoTracking().SingleAsync(p => p.Id == 10);
        platform.CatalogRebuildState.ShouldBe(CatalogRebuildState.Clean);
        platform.CatalogRebuiltAt.ShouldBe(recoveredAt);
        (await database.Context.Libraries.AsNoTracking().SingleAsync(l => l.Id == 3))
            .NeedsMaterialization.ShouldBeFalse();
    }

    [Fact]
    public async Task RecoverPendingAsync_RebuildFails_DoesNotFlagLibrariesAndContinuesWithNextPlatform()
    {
        var catalogProjection = Substitute.For<ICatalogProjectionService>();
        catalogProjection.GetRebuildCandidatesAsync(Arg.Any<CancellationToken>())
            .Returns([new CatalogRebuildCandidate(10, null), new CatalogRebuildCandidate(11, null)]);
        catalogProjection.RebuildPlatformAsync(10, Arg.Any<CancellationToken>()).Returns(false);
        catalogProjection.RebuildPlatformAsync(11, Arg.Any<CancellationToken>()).Returns(true);
        var libraries = Substitute.For<ILibraryRepository>();

        await RecoverPendingAsync(catalogProjection, libraries);

        await libraries.DidNotReceive()
            .FlagForRematerializationByPlatformAsync(10, Arg.Any<CancellationToken>());
        await libraries.Received(1)
            .FlagForRematerializationByPlatformAsync(11, Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task GetRebuildCandidatesAsync_FailedAndDirtyPlatforms_CarriesTheFailureTimeOnlyWhileFailed()
    {
        var failedAt = new DateTimeOffset(2026, 11, 28, 8, 0, 0, TimeSpan.Zero);
        await using var database = await TestDatabase.CreateAsync();
        SeedPlatform(database.Context, platformId: 10, CatalogRebuildState.Failed, failedAt);
        // New input marked an earlier failure Dirty; the failure time stays for diagnostics.
        SeedPlatform(database.Context, platformId: 11, CatalogRebuildState.Dirty, failedAt);
        SeedPlatform(database.Context, platformId: 12, CatalogRebuildState.Clean);
        await database.Context.SaveChangesAsync();

        var candidates = await database.RealProjectionService().GetRebuildCandidatesAsync();

        candidates.ShouldBe([new CatalogRebuildCandidate(10, failedAt), new CatalogRebuildCandidate(11, null)]);
    }

    [Theory]
    [InlineData(0, 30)]
    [InlineData(1, 60)]
    [InlineData(2, 120)]
    [InlineData(6, 1920)]
    [InlineData(7, 3600)]
    [InlineData(1000, 3600)]
    public void CatalogRebuildBackoff_ConsecutiveFailures_DoublesUpToOneHour(int failures, int expectedSeconds) =>
        CatalogRebuildBackoff.Delay(failures).ShouldBe(TimeSpan.FromSeconds(expectedSeconds));

    [Fact]
    public async Task RecoverPendingAsync_FailingPlatform_WaitsOutABackoffFromEachRecordedFailure()
    {
        var start = new DateTimeOffset(2026, 11, 28, 8, 0, 0, TimeSpan.Zero);
        var clock = new ManualClock(start);
        var failedAt = start;
        var catalogProjection = Substitute.For<ICatalogProjectionService>();
        catalogProjection.GetRebuildCandidatesAsync(Arg.Any<CancellationToken>())
            .Returns(_ => [new CatalogRebuildCandidate(10, failedAt), new CatalogRebuildCandidate(11, null)]);
        catalogProjection.RebuildPlatformAsync(Arg.Any<int>(), Arg.Any<CancellationToken>()).Returns(false);
        catalogProjection.When(projection => projection.RebuildPlatformAsync(10, Arg.Any<CancellationToken>()))
            .Do(_ => failedAt = clock.Now);
        using var services = Services(catalogProjection, Substitute.For<ILibraryRepository>());
        var dispatcher = Dispatcher(services, clock);
        var attempts = new List<TimeSpan>();

        // Passes every 30 seconds for 7.5 minutes; the Dirty platform is attempted on every one.
        for (int pass = 0; pass < 16; pass++)
        {
            clock.Now = start + TimeSpan.FromSeconds(30 * pass);
            catalogProjection.ClearReceivedCalls();
            await RecoverPendingAsync(dispatcher);
            if (catalogProjection.ReceivedCalls().Any(call =>
                    call.GetMethodInfo().Name == nameof(ICatalogProjectionService.RebuildPlatformAsync) &&
                    (int)call.GetArguments()[0]! == 10))
                attempts.Add(clock.Now - start);
            await catalogProjection.Received(1).RebuildPlatformAsync(11, Arg.Any<CancellationToken>());
        }

        // Failed at 0: the first retry waits 30 s, then 60 s, 120 s and 240 s after each recorded failure.
        attempts.ShouldBe(new[] { 30, 90, 210, 450 }.Select(seconds => TimeSpan.FromSeconds(seconds)).ToList());
    }

    [Fact]
    public async Task RecoverPendingAsync_FailedPlatformMarkedDirty_IsRebuiltPromptlyAndStartsItsBackoffOver()
    {
        var start = new DateTimeOffset(2026, 11, 28, 8, 0, 0, TimeSpan.Zero);
        var clock = new ManualClock(start);
        DateTimeOffset? failedAt = start;
        var catalogProjection = Substitute.For<ICatalogProjectionService>();
        catalogProjection.GetRebuildCandidatesAsync(Arg.Any<CancellationToken>())
            .Returns(_ => [new CatalogRebuildCandidate(10, failedAt)]);
        catalogProjection.RebuildPlatformAsync(10, Arg.Any<CancellationToken>()).Returns(false);
        catalogProjection.When(projection => projection.RebuildPlatformAsync(10, Arg.Any<CancellationToken>()))
            .Do(_ => failedAt = clock.Now);
        using var services = Services(catalogProjection, Substitute.For<ILibraryRepository>());
        var dispatcher = Dispatcher(services, clock);
        // Two backed-off failures, at 30 s and 90 s.
        foreach (int seconds in new[] { 30, 90 })
        {
            clock.Now = start + TimeSpan.FromSeconds(seconds);
            await RecoverPendingAsync(dispatcher);
        }

        // New input marks it Dirty: rebuilt on the next pass, and its failure there is the first of a new run.
        failedAt = null;
        clock.Now = start + TimeSpan.FromSeconds(91);
        await RecoverPendingAsync(dispatcher);
        clock.Now = start + TimeSpan.FromSeconds(150);
        await RecoverPendingAsync(dispatcher);
        clock.Now = start + TimeSpan.FromSeconds(151);
        await RecoverPendingAsync(dispatcher);

        // The last attempt came 60 s after the failure at 91 s; three consecutive failures would have waited 240 s.
        await catalogProjection.Received(4).RebuildPlatformAsync(10, Arg.Any<CancellationToken>());
    }

    private static async Task RecoverPendingAsync(
        ICatalogProjectionService catalogProjection,
        ILibraryRepository libraryRepository)
    {
        using var services = Services(catalogProjection, libraryRepository);
        await RecoverPendingAsync(Dispatcher(services, TimeProvider.System));
    }

    private static ServiceProvider Services(ICatalogProjectionService catalogProjection, ILibraryRepository libraryRepository) =>
        new ServiceCollection()
            .AddSingleton(catalogProjection)
            .AddSingleton(libraryRepository)
            .BuildServiceProvider();

    private static CatalogProjectionRecoveryDispatcher Dispatcher(ServiceProvider services, TimeProvider clock) =>
        new(services.GetRequiredService<IServiceScopeFactory>(), clock, NullLogger<CatalogProjectionRecoveryDispatcher>.Instance);

    private static async Task RecoverPendingAsync(CatalogProjectionRecoveryDispatcher dispatcher)
    {
        var recoverPending = typeof(CatalogProjectionRecoveryDispatcher).GetMethod(
            "RecoverPendingAsync",
            BindingFlags.Instance | BindingFlags.NonPublic)!;

        await (Task)recoverPending.Invoke(dispatcher, [CancellationToken.None])!;
    }

    private sealed class ManualClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;

        public override DateTimeOffset GetUtcNow() => Now;
    }

    private static void SeedPlatform(RomdDbContext context, int platformId, CatalogRebuildState state,
        DateTimeOffset? failedAt = null) =>
        context.Platforms.Add(new PlatformEntity
        {
            Id = platformId,
            Name = $"Platform {platformId}",
            ShortName = $"p{platformId}",
            CatalogRebuildState = state,
            CatalogRebuildFailedAtUtc = failedAt,
            CreatedAt = DateTimeOffset.UtcNow
        });

    private static void SeedLibrary(RomdDbContext context, int libraryId) =>
        context.Libraries.Add(new LibraryEntity
        {
            Id = libraryId,
            Name = $"Library {libraryId}",
            ConfigurationJson = "{}",
            ConfigurationState = LibraryConfigurationState.Valid.ToString(),
            NeedsMaterialization = false,
            CreatedAt = DateTimeOffset.UtcNow
        });

    private sealed class TestDatabase : IAsyncDisposable
    {
        private readonly PostgreSqlTestDatabase _connection;

        private TestDatabase(PostgreSqlTestDatabase connection, RomdDbContext context)
        {
            _connection = connection;
            Context = context;
        }

        public RomdDbContext Context { get; }

        public ICatalogProjectionService RealProjectionService() =>
            CatalogProjectionTestFactory.Create(Context);

        public ILibraryRepository RealLibraryRepository() => new LibraryRepository(Context);

        public static async Task<TestDatabase> CreateAsync()
        {
            var connection = PostgreSqlTestDatabase.Create();
            var options = new DbContextOptionsBuilder<RomdDbContext>()
                .UseNpgsql(connection.ConnectionString)
                .UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking)
                .Options;
            var context = new RomdDbContext(options);
            return new TestDatabase(connection, context);
        }

        public async ValueTask DisposeAsync()
        {
            await Context.DisposeAsync();
            await _connection.DisposeAsync();
        }
    }
}
