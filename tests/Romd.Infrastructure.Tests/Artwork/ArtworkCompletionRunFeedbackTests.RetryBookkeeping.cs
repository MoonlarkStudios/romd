using Romd.Persistence;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

using ArtworkCompletionJob = Romd.Domain.Jobs.ArtworkCompletionJob;

namespace Romd.Infrastructure.Tests.Artwork;

public sealed partial class ArtworkCompletionRunFeedbackTests
{
    [Fact]
    public async Task ArtworkClaim_CheckpointAndRedelivery_PersistRetryBookkeeping()
    {
        await SeedAsync([1]);
        var run = await AcceptAsync([1]);
        var firstDeferral = clock.GetUtcNow();
        var lastDeferral = firstDeferral.AddSeconds(1);
        var due = firstDeferral.AddMinutes(2);

        ClaimedJobRepository<ArtworkCompletionJob, ArtworkCompletionJobRepository> Claims(RomdDbContext db) =>
            new(new(db), db, clock, ClaimOptions);

        await using (var db = database.CreateContext())
        {
            var repository = Claims(db);
            var claim = (await repository.TryClaimExecutionAsync(run, "initial")).ShouldNotBeNull();
            claim.Job.DeferralCount.ShouldBe(0);
            claim.Job.FirstDeferralAt.ShouldBeNull();
            claim.Job.LastDeferralAt.ShouldBeNull();
            claim.Job.LastDeferralError.ShouldBeNull();

            claim.Job.RecordDeferral("First pause", firstDeferral);
            (await repository.TryUpdateClaimedAsync(claim.Job, claim.FenceToken)).ShouldBeTrue();

            await using var reader = database.CreateContext();
            var checkpoint = (await Claims(reader).GetByIdAsync(run)).ShouldNotBeNull();
            checkpoint.DeferralCount.ShouldBe(1);
            checkpoint.FirstDeferralAt.ShouldBe(firstDeferral);
            checkpoint.LastDeferralAt.ShouldBe(firstDeferral);
            checkpoint.LastDeferralError.ShouldBe("First pause");

            clock.Advance(lastDeferral - firstDeferral);
            claim.Job.RecordDeferral("Second pause", lastDeferral);
            (await repository.TryDeferClaimedAsync(claim.Job, claim.FenceToken, due)).ShouldBeTrue();
        }

        clock.Advance(due - clock.GetUtcNow());
        await using (var db = database.CreateContext())
        {
            var repository = Claims(db);
            var resumed = (await repository.TryClaimExecutionAsync(run, "redelivery")).ShouldNotBeNull();
            resumed.Job.NextAttemptAt.ShouldBeNull();
            resumed.Job.DeferralCount.ShouldBe(2);
            resumed.Job.FirstDeferralAt.ShouldBe(firstDeferral);
            resumed.Job.LastDeferralAt.ShouldBe(lastDeferral);
            resumed.Job.LastDeferralError.ShouldBe("Second pause");

            resumed.Job.ResetDeferralBudget();
            (await repository.TryUpdateClaimedAsync(resumed.Job, resumed.FenceToken)).ShouldBeTrue();
        }

        await using var verification = database.CreateContext();
        var persisted = (await Claims(verification).GetByIdAsync(run)).ShouldNotBeNull();
        persisted.DeferralCount.ShouldBe(0);
        persisted.FirstDeferralAt.ShouldBe(firstDeferral);
        persisted.LastDeferralAt.ShouldBe(lastDeferral);
        persisted.LastDeferralError.ShouldBe("Second pause");
    }
}
