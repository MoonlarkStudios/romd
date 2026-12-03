using System.Diagnostics;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Common.Realtime;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Configuration;
using Romd.Application.Common.Security;
using Romd.Domain.Jobs;
using Romd.Domain.Libraries;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Libraries;
using Romd.Infrastructure.Realtime;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Libraries;

public sealed partial class LibraryMaterializationServiceTests
{
    [Fact]
    public async Task MaterializeAsync_ClaimTimesOut_ReturnsBusyWithoutSettling()
    {
        var libraryRepo = Substitute.For<ILibraryRepository>();
        var unitOfWork = Substitute.For<IUnitOfWork>();
        var dataProvider = Substitute.For<IMaterializationDataProvider>();
        libraryRepo.ClaimMaterializationRevisionAsync(7, Arg.Any<CancellationToken>())
            .Returns((ErrorOr.ErrorOr<Guid>)LibraryErrors.MaterializationInputsChanging());
        libraryRepo.GetByIdAsync(7, Arg.Any<CancellationToken>())
            .Returns(NewLibrary(7, "Contended", needsMaterialization: true));
        var service = new LibraryMaterializationService(libraryRepo, dataProvider, CleanCatalogProjection(),
            Substitute.For<IAdminEventOutbox>(), unitOfWork, Substitute.For<ILogger<LibraryMaterializationService>>());

        (await service.MaterializeAsync(7)).ShouldBe(MaterializationResult.Busy());

        await dataProvider.DidNotReceiveWithAnyArgs().GetCandidatesAsync(default!, default);
        await unitOfWork.DidNotReceiveWithAnyArgs().BeginTransactionAsync(default);
    }

    // Reproduces #238: an input writer holds the claim guard past the 10-second wait limit.
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PublishForJobAsync_ClaimGuardHeldPastWaitLimit_RetriesUnlessReviewIsStale(bool revisionChanged)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(2));
        await using var database = PostgreSqlTestDatabase.Create();
        // Start at the stored millisecond precision so scheduled times compare exactly after a round trip.
        var clock = new ManualTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
        var publishedAt = clock.GetUtcNow().AddHours(-1);
        Guid reviewed;
        Guid jobId;
        await using (var seed = database.CreateContext())
        {
            seed.Libraries.Add(new LibraryEntity
            {
                Id = 7,
                Name = "Contended",
                ConfigurationJson = "{}",
                ConfigurationState = LibraryConfigurationState.Valid.ToString(),
                NeedsMaterialization = true,
                ItemCount = 3,
                MaterializationGeneration = 1,
                LastMaterializedAt = publishedAt,
                UpdatedAt = publishedAt,
                CreatedAt = publishedAt
            });
            await seed.SaveChangesAsync(deadline.Token);
            reviewed = (await seed.Libraries.SingleAsync(deadline.Token)).MaterializationRevision;
            var accepted = MaterializationJob.Create(7, "Contended", clock.GetUtcNow(), reviewedRevision: reviewed);
            await new MaterializationJobRepository(seed, clock).SeedCommittedAsync(seed, accepted, deadline.Token);
            jobId = accepted.Id;
        }

        var services = new ServiceCollection();
        services.AddScoped(_ => database.CreateContext());
        services.AddSingleton<TimeProvider>(clock);
        services.AddSingleton(new JobExecutionClaimOptions());
        services.AddScoped<MaterializationJobRepository>();
        services.AddScoped<IMaterializationJobRepository>(sp => sp.GetRequiredService<MaterializationJobRepository>());
        services.AddScoped<IJobRepository<MaterializationJob>, ClaimedJobRepository<MaterializationJob, MaterializationJobRepository>>();
        services.AddScoped<IAuditContext, JobAuditContext>();
        services.AddRomdJobLifecyclePolicies();
        await using var provider = services.BuildServiceProvider();

        // The (shared) input guard that additive ingest and tracking writers take for the whole catalog.
        await using var holder = database.CreateContext();
        var held = await holder.Database.BeginTransactionAsync(deadline.Token);
        try
        {
            await holder.Database.ExecuteSqlAsync(
                $"SELECT romd.lock_platform_library_materialization_inputs(ARRAY[10])", deadline.Token);
            Guid current = reviewed;
            if (revisionChanged)
            {
                // A committed change that rotated the revision before the publication attempt started.
                await using var writer = database.CreateContext();
                await writer.Libraries.Where(library => library.Id == 7).ExecuteUpdateAsync(update => update
                    .SetProperty(library => library.MaterializationRevision, Guid.NewGuid()), deadline.Token);
                current = (await writer.Libraries.SingleAsync(deadline.Token)).MaterializationRevision;
            }

            long started = Stopwatch.GetTimestamp();
            await RunPublicationAsync("contended");
            Stopwatch.GetElapsedTime(started).ShouldBeGreaterThanOrEqualTo(TimeSpan.FromSeconds(10));

            await using (var read = database.CreateContext())
            {
                var library = await read.Libraries.SingleAsync(deadline.Token);
                library.MaterializationRevision.ShouldBe(current);
                library.MaterializationGeneration.ShouldBe(1);
                library.LastMaterializedAt.ShouldBe(publishedAt);
                library.ItemCount.ShouldBe(3);
                library.NeedsMaterialization.ShouldBeTrue();
                (await read.AdminRealtimeOutboxEvents.AnyAsync(deadline.Token)).ShouldBeFalse();

                var job = await read.Set<MaterializationJobEntity>().SingleAsync(deadline.Token);
                job.PublishedGeneration.ShouldBeNull();
                job.ExecutionFenceToken.ShouldBeNull();
                if (revisionChanged)
                {
                    // A stale review cannot publish later, so contention does not postpone its outcome.
                    job.Phase.ShouldBe(nameof(MaterializationPhase.Deferred));
                    job.PublicationOutcome.ShouldBe(nameof(PublicationOutcome.InputsChanged));
                    return;
                }

                job.Phase.ShouldBe(nameof(MaterializationPhase.Materializing));
                job.PublicationOutcome.ShouldBeNull();
                job.CompletedAt.ShouldBeNull();
                job.NextAttemptAtUtc.ShouldNotBeNull()
                    .ShouldBeInRange(clock.GetUtcNow().AddSeconds(60), clock.GetUtcNow().AddSeconds(120));
                var dispatch = await read.JobDispatches.SingleAsync(deadline.Token);
                dispatch.AvailableAtUtc.ShouldBe(job.NextAttemptAtUtc.Value);
                dispatch.DeliveredAtUtc.ShouldBeNull();
            }

            await held.RollbackAsync(deadline.Token);

            // The scheduled retry is not due before its deferral expires.
            await RunPublicationAsync("early");
            await using (var read = database.CreateContext())
                (await read.Set<MaterializationJobEntity>().SingleAsync(deadline.Token)).Phase
                    .ShouldBe(nameof(MaterializationPhase.Materializing));

            clock.Advance(TimeSpan.FromMinutes(3));
            await RunPublicationAsync("retry");

            await using (var read = database.CreateContext())
            {
                var job = await read.Set<MaterializationJobEntity>().SingleAsync(deadline.Token);
                job.Phase.ShouldBe(nameof(MaterializationPhase.Completed));
                job.PublicationOutcome.ShouldBe(nameof(PublicationOutcome.Published));
                job.PublishedGeneration.ShouldBe(2L);
                job.ExecutionFenceToken.ShouldBeNull();
                var library = await read.Libraries.SingleAsync(deadline.Token);
                library.MaterializationGeneration.ShouldBe(2);
                library.NeedsMaterialization.ShouldBeFalse();
                library.ItemCount.ShouldBe(0);
                library.LastMaterializedAt.ShouldNotBe(publishedAt);
                (await read.AdminRealtimeOutboxEvents.CountAsync(deadline.Token)).ShouldBe(1);
            }
        }
        finally
        {
            await held.DisposeAsync();
        }

        async Task RunPublicationAsync(string delivery)
        {
            await using var worker = database.CreateContext();
            var work = new EfUnitOfWork(worker);
            var libraries = new LibraryRepository(worker);
            var candidates = Substitute.For<IMaterializationDataProvider>();
            candidates.GetCandidatesAsync(Arg.Any<LibraryConfiguration>(), Arg.Any<CancellationToken>())
                .Returns(Array.Empty<TitleCandidates>());
            var service = new LibraryMaterializationService(libraries, candidates, CleanCatalogProjection(),
                new AdminRealtimeOutbox(worker, clock), work, NullLogger<LibraryMaterializationService>.Instance,
                new MaterializationJobRepository(worker, clock), clock, work);
            var executor = new MaterializationJobExecutor(service, libraries, clock,
                NullLogger<MaterializationJobExecutor>.Instance);
            var options = Substitute.For<IRomdOptions>();
            options.DataDirectory.Returns(Path.GetTempPath());
            var runner = new JobRunner<MaterializationJob>(provider.GetRequiredService<IServiceScopeFactory>(), executor,
                Substitute.For<IJobNotifier>(), options, clock, new JobExecutionClaimOptions(),
                NullLogger<JobRunner<MaterializationJob>>.Instance);
            await runner.RunAsync(jobId, delivery, deadline.Token);
        }
    }
}
