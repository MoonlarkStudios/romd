using ErrorOr;
using NSubstitute;
using NSubstitute.ExceptionExtensions;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Errors;
using Romd.Application.Common.Security;
using Romd.Consumer.Application.PlayLater;
using Romd.Consumer.Application.PlayLater.Commands.AddPlayLaterTitle;
using Romd.Consumer.Application.PlayLater.Commands.RemovePlayLaterTitle;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.Consumer.PlayLater;

public sealed class PlayLaterCommandHandlerTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.Parse("2026-10-10T12:00:00Z");

    private readonly ICurrentUser _currentUser = Substitute.For<ICurrentUser>();
    private readonly IPlayLaterRepository _repository = Substitute.For<IPlayLaterRepository>();
    private readonly IPlayLaterTransaction _transaction = Substitute.For<IPlayLaterTransaction>();
    private readonly FixedClock _clock = new(Now);

    public PlayLaterCommandHandlerTests()
    {
        _currentUser.IsAuthenticated.Returns(true);
        _currentUser.UserId.Returns(Guid.Parse("091b0328-a406-4174-92ef-982caf314c88"));
    }

    [Fact]
    public async Task Add_CatalogUpdateOutlastsTheFenceWait_ReturnsRetryableBusy()
    {
        _transaction.ExecuteAsync(Arg.Any<Func<CancellationToken, Task<ErrorOr<Success>>>>(), Arg.Any<CancellationToken>())
            .ThrowsAsync(new CatalogTopologyBusyException(new TimeoutException()));

        var result = await new AddPlayLaterTitleCommandHandler(_currentUser, _repository, _transaction, _clock)
            .HandleAsync(new(new(101)));

        AssertBusy(result.Errors);
    }

    [Fact]
    public async Task Remove_CatalogUpdateOutlastsTheFenceWait_ReturnsRetryableBusy()
    {
        _transaction.ExecuteAsync(Arg.Any<Func<CancellationToken, Task<ErrorOr<Deleted>>>>(), Arg.Any<CancellationToken>())
            .ThrowsAsync(new CatalogTopologyBusyException(new TimeoutException()));

        var result = await new RemovePlayLaterTitleCommandHandler(_currentUser, _repository, _transaction, _clock)
            .HandleAsync(new(new(101)));

        AssertBusy(result.Errors);
    }

    private static void AssertBusy(IReadOnlyList<Error> errors)
    {
        var error = errors.ShouldHaveSingleItem();
        error.Type.ShouldBe((ErrorType)503);
        error.Code.ShouldBe("Consumer.CatalogBusy");
        RetryAfterMetadata.Of(error).ShouldBe(Now.AddSeconds(30));
    }

    private sealed class FixedClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
