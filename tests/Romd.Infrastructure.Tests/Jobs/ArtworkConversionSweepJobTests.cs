using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Artwork;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Storage.Files;
using Romd.Domain.Catalog;
using Romd.Infrastructure.Jobs;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed class ArtworkConversionSweepJobTests
{
    private readonly IArtworkConversionStore _store = Substitute.For<IArtworkConversionStore>();
    private readonly IFileStorageService _files = Substitute.For<IFileStorageService>();

    [Fact]
    public async Task ExecuteAsync_ImagesFail_ContinuesThroughEveryPage()
    {
        Page(0, Png(4), Png(7));
        Page(7, Png(9));
        Page(9);
        _files.RetrieveByIdAsync(104, Arg.Any<CancellationToken>()).Returns(Task.FromResult<Stream?>(null));
        _files.RetrieveByIdAsync(107, Arg.Any<CancellationToken>())
            .Returns(Task.FromException<Stream?>(new IOException("unreadable")));
        _files.RetrieveByIdAsync(109, Arg.Any<CancellationToken>()).Returns(Task.FromResult<Stream?>(null));

        await Job().ExecuteAsync(CancellationToken.None);

        await _files.Received(1).RetrieveByIdAsync(109, Arg.Any<CancellationToken>());
        await _store.Received(1).ListPngAsync(9, ArtworkConversionSweepJob.BatchSize, Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task ExecuteAsync_NothingLeft_RunsOneQuery()
    {
        Page(0);

        await Job().ExecuteAsync(CancellationToken.None);

        _store.ReceivedCalls().Count().ShouldBe(1);
        _files.ReceivedCalls().ShouldBeEmpty();
    }

    [Fact]
    public async Task ExecuteAsync_Cancelled_StopsInsteadOfCountingAFailure()
    {
        using var cancellation = new CancellationTokenSource();
        Page(0, Png(4), Png(7));
        _files.RetrieveByIdAsync(104, Arg.Any<CancellationToken>()).Returns(_ =>
        {
            cancellation.Cancel();
            return Task.FromException<Stream?>(new OperationCanceledException(cancellation.Token));
        });

        await Should.ThrowAsync<OperationCanceledException>(() => Job().ExecuteAsync(cancellation.Token));

        await _files.DidNotReceive().RetrieveByIdAsync(107, Arg.Any<CancellationToken>());
    }

    private void Page(int afterAssetId, params PngArtwork[] artwork) =>
        _store.ListPngAsync(afterAssetId, ArtworkConversionSweepJob.BatchSize, Arg.Any<CancellationToken>())
            .Returns(artwork);

    private static PngArtwork Png(int assetId) => new(assetId, 1, ArtworkRole.Poster, assetId + 100);

    private ArtworkConversionSweepJob Job() => new(new ServiceCollection()
        .AddSingleton(_store)
        .AddSingleton(new ArtworkConversionService(_store, Substitute.For<IArtworkImageProcessor>(), _files,
            Substitute.For<IUnitOfWork>(), NullLogger<ArtworkConversionService>.Instance))
        .BuildServiceProvider().GetRequiredService<IServiceScopeFactory>(), NullLogger<ArtworkConversionSweepJob>.Instance);
}
