using System.Reflection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Source.Dat;
using Romd.Domain.Catalog;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Dat;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Source;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests;

/// <summary>
///     Real-PostgreSQL proofs that the replace saga rebuilds the catalog once, after activation,
///     for every platform activation marks Dirty, and that Dirty state alone converges a stop
///     between the activation commit and that rebuild.
/// </summary>
public sealed partial class AdminMutationOutboxAtomicityTests
{
    private const int ReplacementFileId = 51;

    [Fact]
    public async Task ReplaceSaga_Executor_RebuildsEveryPlatformActivationMarksDirtyOnceAfterActivation()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedRoutedSourceWithPrunableHistoricalVersionAsync(database.Context);
        var rebuilds = new List<(int PlatformId, bool ReplacementActive)>();
        var projection = new RebuildSuppressingCatalogProjection(
            CatalogProjectionTestFactory.Create(database.Context),
            interceptRebuild: async (inner, platformId, ct) =>
            {
                rebuilds.Add((platformId, await IsReplacementActiveAsync(database)));
                return await inner.RebuildPlatformAsync(platformId, ct);
            });
        var job = NewStartedReplaceJob();

        await RunReplaceExecutorAsync(database, projection, job, CancellationToken.None);

        // Activation retains one superseded version, pruning the historical platform-11 version,
        // so it marks both the replacement's platform and the pruned routed platform Dirty.
        job.HasErrors.ShouldBeFalse();
        rebuilds.Select(rebuild => rebuild.PlatformId).ShouldBe([10, 11], ignoreOrder: true);
        rebuilds.ShouldAllBe(rebuild => rebuild.ReplacementActive);
        (await GetCatalogRebuildStatesAsync(database)).ShouldBe(
            [CatalogRebuildState.Clean, CatalogRebuildState.Clean]);
    }

    [Fact]
    public async Task ReplaceSaga_Executor_StoppedAfterActivationCommit_LeavesPlatformsDirtyForRecovery()
    {
        await using var database = await TestDatabase.CreateAsync();
        await SeedRoutedSourceWithPrunableHistoricalVersionAsync(database.Context);
        using var stop = new CancellationTokenSource();
        var stopping = new RebuildSuppressingCatalogProjection(
            CatalogProjectionTestFactory.Create(database.Context),
            interceptRebuild: async (_, _, ct) =>
            {
                await stop.CancelAsync();
                ct.ThrowIfCancellationRequested();
                return false;
            });
        var job = NewStartedReplaceJob();

        await Should.ThrowAsync<OperationCanceledException>(() =>
            RunReplaceExecutorAsync(database, stopping, job, stop.Token));

        job.PhaseEnum.ShouldBe(ReplaceDatPhase.Replacing);
        (await IsReplacementActiveAsync(database)).ShouldBeTrue();
        (await GetCatalogRebuildStatesAsync(database)).ShouldBe(
            [CatalogRebuildState.Dirty, CatalogRebuildState.Dirty]);

        // Redelivery converges on the committed activation and owns no rebuild of its own.
        var redeliveryRebuilds = new List<int>();
        var recording = new RebuildSuppressingCatalogProjection(
            CatalogProjectionTestFactory.Create(database.Context),
            interceptRebuild: (inner, platformId, ct) =>
            {
                redeliveryRebuilds.Add(platformId);
                return inner.RebuildPlatformAsync(platformId, ct);
            });
        await RunReplaceExecutorAsync(database, recording, job, CancellationToken.None);
        job.HasErrors.ShouldBeFalse();
        redeliveryRebuilds.ShouldBeEmpty();
        (await GetCatalogRebuildStatesAsync(database)).ShouldBe(
            [CatalogRebuildState.Dirty, CatalogRebuildState.Dirty]);

        await RecoverCatalogProjectionsAsync(database);

        (await GetCatalogRebuildStatesAsync(database)).ShouldBe(
            [CatalogRebuildState.Clean, CatalogRebuildState.Clean]);
    }

    private static async Task SeedRoutedSourceWithPrunableHistoricalVersionAsync(RomdDbContext context)
    {
        await SeedPlatformFileAndDatAsync(context, datId: 7, fileId: 17, platformId: 10);
        await SeedGameWithRomAsync(context, gameId: 70, datFileId: 7, Sha1One);
        await SeedFileAsync(context, fileId: ReplacementFileId, createdAt: DateTimeOffset.UtcNow);
        int sourceId = (await context.DatSources.AsNoTracking().SingleAsync()).Id;
        context.Platforms.Add(new PlatformEntity
        {
            Id = 11,
            Name = "Historical Platform",
            ShortName = "historical",
            CreatedAt = DateTimeOffset.UtcNow
        });
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
        await SeedFileAsync(context, fileId: 16, createdAt: DateTimeOffset.UtcNow);
        await SeedVersionAsync(
            context, datId: 6, fileId: 16, sourceId, platformId: 11, lifecycle: DatFileLifecycle.Superseded);
        await SeedGameWithRomAsync(context, gameId: 60, datFileId: 6, Sha1Three);
    }

    private static ReplaceDatJob NewStartedReplaceJob()
    {
        var job = ReplaceDatJob.Create(7, "replacement.dat", createdAt: DateTimeOffset.UtcNow);
        job.Start("replace-saga-test", startedAt: DateTimeOffset.UtcNow);
        return job;
    }

    private static async Task RunReplaceExecutorAsync(
        TestDatabase database,
        ICatalogProjectionService projection,
        ReplaceDatJob job,
        CancellationToken ct)
    {
        var workspace = Directory.CreateTempSubdirectory("romd-replace-saga-");
        try
        {
            await File.WriteAllBytesAsync(Path.Combine(workspace.FullName, "replacement.dat"), [1], CancellationToken.None);
            var services = new ServiceCollection()
                .AddSingleton<IDatRepository>(new DatRepository(database.Context, TimeProvider.System))
                .AddSingleton(projection);
            AddCommandHandler(services, NewReplaceIngestHandler(
                database.Context, database.UnitOfWork, ReplacementFileId, projection: projection));
            AddCommandHandler(services, NewActivateHandler(database, database.UnitOfWork));
            await using var provider = services.BuildServiceProvider();

            await new ReplaceDatJobExecutor(provider, NullLogger<ReplaceDatJobExecutor>.Instance)
                .ExecuteAsync(job, new JobContext(workspace.FullName, _ => Task.CompletedTask, ct));
        }
        finally
        {
            database.Context.ChangeTracker.Clear();
            workspace.Delete(recursive: true);
        }
    }

    // Registers a handler under its implemented contracts, as the hosts' assembly scan does.
    private static void AddCommandHandler(IServiceCollection services, object handler)
    {
        foreach (var contract in handler.GetType().GetInterfaces())
        {
            services.AddSingleton(contract, handler);
        }
    }

    private static async Task RecoverCatalogProjectionsAsync(TestDatabase database)
    {
        await using var services = new ServiceCollection()
            .AddSingleton<ICatalogProjectionService>(CatalogProjectionTestFactory.Create(database.Context))
            .AddSingleton<ILibraryRepository>(new LibraryRepository(database.Context))
            .BuildServiceProvider();
        var dispatcher = new CatalogProjectionRecoveryDispatcher(
            services.GetRequiredService<IServiceScopeFactory>(),
            TimeProvider.System,
            NullLogger<CatalogProjectionRecoveryDispatcher>.Instance);
        var recoverPending = typeof(CatalogProjectionRecoveryDispatcher).GetMethod(
            "RecoverPendingAsync",
            BindingFlags.Instance | BindingFlags.NonPublic)!;

        await (Task)recoverPending.Invoke(dispatcher, [CancellationToken.None])!;
    }

    private static async Task<bool> IsReplacementActiveAsync(TestDatabase database)
    {
        await using var read = database.CreateReadContext();
        return await read.DatFiles.AnyAsync(file =>
            file.FileId == ReplacementFileId && file.Lifecycle == nameof(DatFileLifecycle.Active));
    }

    private static async Task<List<CatalogRebuildState>> GetCatalogRebuildStatesAsync(TestDatabase database)
    {
        await using var read = database.CreateReadContext();
        return await read.Platforms
            .Where(platform => platform.Id == 10 || platform.Id == 11)
            .OrderBy(platform => platform.Id)
            .Select(platform => platform.CatalogRebuildState)
            .ToListAsync();
    }
}
