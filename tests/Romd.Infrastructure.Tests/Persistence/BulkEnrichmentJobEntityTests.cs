using Romd.Domain.Catalog;
using Romd.Domain.Jobs;
using Romd.Persistence.Entities;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public class BulkEnrichmentJobEntityTests
{
    [Fact]
    public void FromDomain_ToDomain_ArtworkCollectionsPreserveStoredValuesAndOwnership()
    {
        var domain = BulkEnrichmentJob.CreateArtwork(Guid.NewGuid(), [7, 3, 7], Guid.NewGuid(), createdAt: DateTimeOffset.UtcNow);
        domain.RecordArtworkOutcome("Poster", "Completed");
        domain.RecordArtworkOutcome("Poster", "Completed");

        var entity = BulkEnrichmentJobEntity.FromDomain(domain);
        var restored = entity.ToDomain();

        entity.ArtworkTitleIdsJson.ShouldBe("[3,7]");
        entity.ArtworkOutcomesJson.ShouldBe("{\"Poster:Completed\":2}");
        restored.ArtworkTitleIds.ShouldBe([3, 7]);
        restored.ArtworkOutcomes["Poster:Completed"].ShouldBe(2);
        Should.Throw<NotSupportedException>(() => ((IList<int>)restored.ArtworkTitleIds!)[0] = 99);
        Should.Throw<NotSupportedException>(() => ((IDictionary<string, int>)restored.ArtworkOutcomes).Clear());
        restored.RecordArtworkOutcome("Poster", "Completed");
        domain.ArtworkOutcomes["Poster:Completed"].ShouldBe(2);
    }

    [Fact]
    public void FromDomain_ToDomain_UnresolvedTitlesSurviveUntilReleased()
    {
        var domain = BulkEnrichmentJob.Create(platformId: 42, platformName: "SNES", createdAt: DateTimeOffset.UtcNow);
        domain.HoldUnresolved([9, 4]);
        domain.HoldUnresolved([4]);

        var entity = BulkEnrichmentJobEntity.FromDomain(domain);
        var restored = entity.ToDomain();
        restored.ReleaseUnresolved(9);

        entity.UnresolvedTitleIdsJson.ShouldBe("[4,9]");
        restored.UnresolvedTitleIds.ShouldBe([4]);
        domain.UnresolvedTitleIds.ShouldBe([4, 9]);
        BulkEnrichmentJobEntity.FromDomain(BulkEnrichmentJob.Create(42, "SNES", DateTimeOffset.UtcNow)).ToDomain()
            .UnresolvedTitleIds.ShouldBeEmpty();
    }

    [Fact]
    public void FromDomain_ToDomain_RoundTrip()
    {
        var domain = BulkEnrichmentJob.Create(platformId: 42, platformName: "SNES", createdAt: DateTimeOffset.UtcNow, scope: EnrichmentScope.All);
        domain.Start("hangfire-123", startedAt: DateTimeOffset.UtcNow);
        domain.SetTotalTitles(100);
        domain.RecordEnriched();
        domain.RecordEnriched();
        domain.RecordNotFound();
        domain.RecordSkipped();
        domain.RecordFailed(7, "Bad Game", "API timeout", JobErrorReason.ProviderError, occurredAt: DateTimeOffset.UtcNow);

        // FromDomain
        var entity = BulkEnrichmentJobEntity.FromDomain(domain);

        entity.Id.ShouldBe(domain.Id);
        entity.CorrelationId.ShouldBe(domain.CorrelationId);
        entity.PlatformId.ShouldBe(42);
        entity.Phase.ShouldBe("Enriching");
        entity.HangfireJobId.ShouldBe("hangfire-123");
        entity.TotalTitles.ShouldBe(100);
        entity.ProcessedCount.ShouldBe(5);
        entity.EnrichedCount.ShouldBe(2);
        entity.NotFoundCount.ShouldBe(1);
        entity.FailedCount.ShouldBe(1);
        entity.SkippedCount.ShouldBe(1);
        entity.Scope.ShouldBe("All");
        entity.JobType.ShouldBe("bulk_enrichment");

        // ToDomain round-trip
        var roundTripped = entity.ToDomain();

        roundTripped.Id.ShouldBe(domain.Id);
        roundTripped.CorrelationId.ShouldBe(domain.CorrelationId);
        roundTripped.PlatformId.ShouldBe(42);
        roundTripped.Phase.ShouldBe("Enriching");
        roundTripped.HangfireJobId.ShouldBe("hangfire-123");
        roundTripped.TotalTitles.ShouldBe(100);
        roundTripped.ProcessedCount.ShouldBe(5);
        roundTripped.EnrichedCount.ShouldBe(2);
        roundTripped.NotFoundCount.ShouldBe(1);
        roundTripped.FailedCount.ShouldBe(1);
        roundTripped.SkippedCount.ShouldBe(1);
        roundTripped.Scope.ShouldBe(EnrichmentScope.All);

        // Errors round-trip — including the new fields stored in the JSON blob.
        roundTripped.Errors.Count.ShouldBe(1);
        roundTripped.Errors[0].Item.ShouldBe("Bad Game");
        roundTripped.Errors[0].Message.ShouldBe("API timeout");
        roundTripped.Errors[0].EntityId.ShouldBe(7);
        roundTripped.Errors[0].Reason.ShouldBe(JobErrorReason.ProviderError);
    }
}
