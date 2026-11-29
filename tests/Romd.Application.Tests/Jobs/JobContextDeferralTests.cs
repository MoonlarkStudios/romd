using Romd.Admin.Application.Ingestion.Jobs;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.Jobs;

public sealed class JobContextDeferralTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 28, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public void RequestCapacityDeferral_ThenBudgetedDeferral_CountsTheBudgetedDeferralOnce()
    {
        List<string> budgeted = [], capacity = [];
        var context = Context(budgeted, capacity);

        context.RequestCapacityDeferral(Now.AddMinutes(2), "capacity");
        context.RequestDeferral(Now.AddMinutes(1), "stalled");
        context.RequestDeferral(Now.AddMinutes(3), "stalled again");

        capacity.ShouldBe(["capacity"]);
        budgeted.ShouldBe(["stalled"]);
        context.DeferredUntil.ShouldBe(Now.AddMinutes(3));
    }

    [Fact]
    public void RequestBudgetedDeferral_ThenCapacityDeferral_RecordsOnlyTheBudgetedDeferral()
    {
        List<string> budgeted = [], capacity = [];
        var context = Context(budgeted, capacity);

        context.RequestDeferral(Now.AddMinutes(1), "stalled");
        context.RequestCapacityDeferral(Now.AddMinutes(2), "capacity");

        budgeted.ShouldBe(["stalled"]);
        capacity.ShouldBeEmpty();
        context.DeferredUntil.ShouldBe(Now.AddMinutes(2));
    }

    [Fact]
    public void CapacityRetryDelay_RepeatedSamples_StayWithinTheFixedWindow()
    {
        var delays = Enumerable.Range(0, 256).Select(_ => JobContext.CapacityRetryDelay()).ToArray();

        delays.ShouldAllBe(delay => delay >= TimeSpan.FromSeconds(60) && delay <= TimeSpan.FromSeconds(120));
    }

    private static JobContext Context(List<string> budgeted, List<string> capacity) =>
        new(null, _ => Task.CompletedTask, CancellationToken.None,
            onDeferral: (reason, _) => budgeted.Add(reason), onCapacityDeferral: capacity.Add);
}
