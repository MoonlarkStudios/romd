using Microsoft.Extensions.Logging;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Libraries;
using Romd.Domain.Jobs;
using Romd.Domain.Libraries;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Tests.Helpers;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed class MaterializationJobExecutorTests
{
    [Fact]
    public async Task ExecuteAsync_CheckpointsCurrentItemBeforeDelegatingToPublicationOwner()
    {
        var service = Substitute.For<ILibraryMaterializationService>();
        var libraries = Substitute.For<ILibraryRepository>();
        var library = Library.Rehydrate(7, "Arcade renamed", new LibraryConfiguration(), LibraryConfigurationState.Valid,
            null, false, true, null, 0, DateTimeOffset.UtcNow, null);
        libraries.GetByIdAsync(7, Arg.Any<CancellationToken>()).Returns(library);
        var job = MaterializationJob.Create(7, "Arcade", DateTimeOffset.UtcNow);
        job.Start("delivery", DateTimeOffset.UtcNow);
        int checkpoints = 0;
        var context = new JobContext(null, _ =>
        {
            job.CurrentItem.ShouldBe(library.Name);
            checkpoints++;
            return Task.CompletedTask;
        }, default);
        service.PublishForJobAsync(job, context.CancellationToken).Returns(_ =>
        {
            checkpoints.ShouldBe(1);
            return Task.FromResult(new MaterializationResult(0, 0, 0));
        });
        var executor = new MaterializationJobExecutor(service, libraries, TimeProvider.System,
            Substitute.For<ILogger<MaterializationJobExecutor>>());

        await executor.ExecuteAsync(job, context);

        await service.Received(1).PublishForJobAsync(job, context.CancellationToken);
        checkpoints.ShouldBe(1);
        context.DeferredUntil.ShouldBeNull();
    }

    [Theory]
    [InlineData(MaterializationOutcome.Materialized, false)]
    [InlineData(MaterializationOutcome.Deferred, false)]
    [InlineData(MaterializationOutcome.Busy, true)]
    public async Task ExecuteAsync_PublicationOutcome_RequestsCapacityRetryOnlyForBusyClaim(MaterializationOutcome outcome, bool retries)
    {
        var service = Substitute.For<ILibraryMaterializationService>();
        var libraries = Substitute.For<ILibraryRepository>();
        libraries.GetByIdAsync(7, Arg.Any<CancellationToken>()).Returns(Library.Rehydrate(7, "Arcade",
            new LibraryConfiguration(), LibraryConfigurationState.Valid, null, false, true, null, 0, DateTimeOffset.UtcNow, null));
        var now = DateTimeOffset.UtcNow;
        var job = MaterializationJob.Create(7, "Arcade", now);
        job.Start("delivery", now);
        service.PublishForJobAsync(job, Arg.Any<CancellationToken>())
            .Returns(new MaterializationResult(0, 0, 0, outcome));
        int budgetedDeferrals = 0;
        var capacityReasons = new List<string>();
        var context = new JobContext(null, _ => Task.CompletedTask, default,
            onDeferral: (_, _) => budgetedDeferrals++, onCapacityDeferral: capacityReasons.Add);
        var executor = new MaterializationJobExecutor(service, libraries, new ManualTimeProvider(now),
            Substitute.For<ILogger<MaterializationJobExecutor>>());

        await executor.ExecuteAsync(job, context);

        budgetedDeferrals.ShouldBe(0);
        if (retries)
        {
            context.DeferredUntil.ShouldNotBeNull().ShouldBeInRange(now.AddSeconds(60), now.AddSeconds(120));
            capacityReasons.ShouldHaveSingleItem();
        }
        else
        {
            context.DeferredUntil.ShouldBeNull();
            capacityReasons.ShouldBeEmpty();
        }
    }
}
