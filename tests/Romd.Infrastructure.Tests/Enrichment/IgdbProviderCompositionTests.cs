using System.Net;
using System.Net.Http.Headers;
using System.Text;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using NSubstitute;
using Romd.Admin.Application.Artwork.Providers;
using Romd.Admin.Application.MetadataProviders;
using Romd.Admin.Application.Source.Platform;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Application.Common.Concurrency;
using Romd.Domain.Catalog;
using Romd.Infrastructure.Artwork;
using Romd.Infrastructure.Enrichment;
using Romd.Infrastructure.Tests.Helpers;
using Shouldly;
using Xunit;
using Romd.Infrastructure.Providers.Igdb;

namespace Romd.Infrastructure.Tests.Enrichment;

public sealed class IgdbProviderCompositionTests
{
    [Theory]
    [InlineData("delta", 45)]
    [InlineData("date", 90)]
    [InlineData("missing", 60)]
    [InlineData("past", 1)]
    [InlineData("long", 3600)]
    public async Task IgdbAcrossTitleScopes_ProviderThrottleSkipsWireUntilBoundedDeadline(string hint, int seconds)
    {
        var now = new DateTimeOffset(2026, 6, 10, 16, 30, 0, TimeSpan.Zero);
        var clock = new ManualTimeProvider(now);
        var limiter = Substitute.For<IProviderRateLimiter>();
        var handler = new IgdbHandler(() =>
        {
            var response = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
            response.Headers.RetryAfter = hint switch
            {
                "delta" => new RetryConditionHeaderValue(TimeSpan.FromSeconds(45)),
                "date" => new RetryConditionHeaderValue(now.AddSeconds(90)),
                "past" => new RetryConditionHeaderValue(now.AddSeconds(-10)),
                "long" => new RetryConditionHeaderValue(TimeSpan.FromDays(1)),
                _ => null
            };
            return response;
        });
        await using var provider = BuildServices(handler, clock, limiter);

        var first = await BrowseAsync(provider);

        first.IsError.ShouldBeTrue();
        var retryAt = now.AddSeconds(seconds);
        ArtworkProviderErrors.GetRetryAfter(first.FirstError).ShouldBe(retryAt);
        ArtworkProviderErrors.GetThrottle(first.FirstError)
            .ShouldBe(new ProviderThrottle("igdb", retryAt, RequestRejected: true));

        clock.SetUtcNow(retryAt.AddTicks(-1));
        for (int title = 0; title < 2; title++)
        {
            await using var scope = provider.CreateAsyncScope();
            var metadata = scope.ServiceProvider.GetRequiredService<IMetadataProvider>();
            var paused = await metadata.FetchSingleAsync(new("42",
                new() { TitleName = "Test Game", PlatformShortName = "snes" }));

            paused.Outcome.ShouldBe(EnrichmentOutcome.Throttled);
            paused.Throttle.ShouldBe(new ProviderThrottle("igdb", retryAt, RequestRejected: false));
        }
        using var client = provider.GetRequiredService<IHttpClientFactory>().CreateClient(nameof(IgdbMetadataProvider));
        // Enter the actual Polly pipeline to exercise its failure predicate on the local cooldown path.
        for (int attempt = 0; attempt < 12; attempt++)
        {
            var error = await Should.ThrowAsync<IgdbApiThrottledException>(() => SendGameRequestAsync(client));
            error.Throttle.ShouldBe(new ProviderThrottle("igdb", retryAt, RequestRejected: false));
        }
        handler.GameRequests.ShouldBe(1);
        await limiter.Received(1).AcquireAsync("igdb", Arg.Any<CancellationToken>());

        using var form = new StringContent("");
        using var token = await client.PostAsync("https://id.twitch.tv/oauth2/token", form);
        token.StatusCode.ShouldBe(HttpStatusCode.OK);
        handler.TokenRequests.ShouldBe(2, "initial authentication and a distinct OAuth request during API cooldown");

        clock.SetUtcNow(retryAt);
        var recovered = await BrowseAsync(provider);

        recovered.IsError.ShouldBeFalse();
        recovered.Value.Items.ShouldHaveSingleItem().ProviderAssetId.ShouldBe("cover1");
        handler.GameRequests.ShouldBe(2);
        await limiter.Received(2).AcquireAsync("igdb", Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task IgdbNamedClient_ServerRetryAcquiresPermitForEachWireAttempt()
    {
        var limiter = Substitute.For<IProviderRateLimiter>();
        var handler = new IgdbHandler(() => new HttpResponseMessage(HttpStatusCode.ServiceUnavailable));
        await using var provider = BuildServices(handler, TimeProvider.System, limiter);

        var result = await BrowseAsync(provider);

        result.IsError.ShouldBeFalse();
        handler.GameRequests.ShouldBe(2);
        handler.TokenRequests.ShouldBe(1);
        await limiter.Received(2).AcquireAsync("igdb", Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task IgdbNamedClient_LocalQueueRejectionDoesNotTripCircuitOrShareCooldown()
    {
        var clock = new ManualTimeProvider(new DateTimeOffset(2026, 6, 10, 16, 30, 0, TimeSpan.Zero));
        var limiter = Substitute.For<IProviderRateLimiter>();
        bool queueFull = true;
        limiter.AcquireAsync("igdb", Arg.Any<CancellationToken>()).Returns(_ => queueFull
            ? Task.FromException(new ProviderRateLimitQueueFullException("igdb"))
            : Task.CompletedTask);
        var handler = new IgdbHandler(() => new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent("""[{"id":42,"slug":"test-game","cover":{"image_id":"cover1","width":600,"height":900}}]""")
        });
        await using var provider = BuildServices(handler, clock, limiter);

        for (int attempt = 0; attempt < 12; attempt++)
        {
            var paused = await BrowseAsync(provider);
            ArtworkProviderErrors.GetThrottle(paused.FirstError)
                .ShouldBe(new ProviderThrottle("igdb", clock.GetUtcNow().AddSeconds(1), RequestRejected: false));
        }
        handler.GameRequests.ShouldBe(0);

        queueFull = false;
        var recovered = await BrowseAsync(provider);

        recovered.IsError.ShouldBeFalse();
        handler.GameRequests.ShouldBe(1);
        await limiter.Received(13).AcquireAsync("igdb", Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task IgdbNamedClient_ProviderRejectsAnotherRequestWhileWaitingForPermit_RechecksCooldown()
    {
        var limiter = Substitute.For<IProviderRateLimiter>();
        var queued = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var permitReady = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int permits = 0;
        limiter.AcquireAsync("igdb", Arg.Any<CancellationToken>()).Returns(async call =>
        {
            if (Interlocked.Increment(ref permits) == 1)
            {
                queued.SetResult();
                await permitReady.Task.WaitAsync(call.Arg<CancellationToken>());
            }
        });
        var clock = new ManualTimeProvider(new DateTimeOffset(2026, 6, 10, 16, 30, 0, TimeSpan.Zero));
        var handler = new IgdbHandler(() => new HttpResponseMessage(HttpStatusCode.TooManyRequests));
        await using var provider = BuildServices(handler, clock, limiter);
        var waiting = BrowseAsync(provider);
        await queued.Task.WaitAsync(TimeSpan.FromSeconds(5));

        var rejected = await BrowseAsync(provider);
        permitReady.SetResult();
        var paused = await waiting.WaitAsync(TimeSpan.FromSeconds(5));

        ArtworkProviderErrors.GetThrottle(rejected.FirstError).ShouldNotBeNull().RequestRejected.ShouldBeTrue();
        ArtworkProviderErrors.GetThrottle(paused.FirstError)
            .ShouldBe(new ProviderThrottle("igdb", clock.GetUtcNow().AddMinutes(1), RequestRejected: false));
        handler.GameRequests.ShouldBe(1);
    }

    [Fact]
    public async Task IgdbNamedClient_CircuitOpensWhileProviderResponseIsPending_PreservesActiveCooldown()
    {
        var now = new DateTimeOffset(2026, 6, 10, 16, 30, 0, TimeSpan.Zero);
        var clock = new ManualTimeProvider(now);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var finishThrottledCall = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int sends = 0;
        var handler = new ScriptedHandler(async (request, ct) =>
        {
            if (request.RequestUri!.Host == "id.twitch.tv")
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"access_token":"composition-token","expires_in":3600}""")
                };
            if (Interlocked.Increment(ref sends) != 1)
                throw new HttpRequestException("Simulated IGDB transport failure.");
            entered.SetResult();
            await finishThrottledCall.Task.WaitAsync(ct);
            return new HttpResponseMessage(HttpStatusCode.TooManyRequests);
        });
        await using var provider = BuildServices(handler, clock, Substitute.For<IProviderRateLimiter>());
        using var client = provider.GetRequiredService<IHttpClientFactory>().CreateClient(nameof(IgdbMetadataProvider));
        var first = BrowseAsync(provider);
        try
        {
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Exception? error = null;
            for (int attempt = 0; attempt < 12; attempt++)
            {
                error = await Record.ExceptionAsync(() => SendGameRequestAsync(client));
                if (error is not HttpRequestException)
                    break;
            }
            // The test project references both generations of Polly through different adapters.
            error.ShouldNotBeNull().GetType().FullName.ShouldBe("Polly.CircuitBreaker.BrokenCircuitException");
        }
        finally
        {
            finishThrottledCall.TrySetResult();
        }

        var rejected = await first.WaitAsync(TimeSpan.FromSeconds(5));
        ArtworkProviderErrors.GetThrottle(rejected.FirstError).ShouldNotBeNull().RequestRejected.ShouldBeTrue();
        int sendsWhenOpen = sends;
        var stillOpen = await Record.ExceptionAsync(() => SendGameRequestAsync(client));
        stillOpen.ShouldNotBeNull().GetType().FullName.ShouldBe("Polly.CircuitBreaker.BrokenCircuitException");
        var paused = await BrowseAsync(provider);

        ArtworkProviderErrors.GetThrottle(paused.FirstError).ShouldBe(new ProviderThrottle("igdb", now.AddMinutes(1), RequestRejected: false));
        sends.ShouldBe(sendsWhenOpen);
    }

    [Fact]
    public async Task IgdbSettingsProbe_ProviderThrottleUsesSafeResultAndSharesCooldownWithMetadata()
    {
        var clock = new ManualTimeProvider(new DateTimeOffset(2026, 6, 10, 16, 30, 0, TimeSpan.Zero));
        var metadataHandler = new IgdbHandler(() => throw new InvalidOperationException("No IGDB metadata transport expected."));
        var probeHandler = new IgdbHandler(() => new HttpResponseMessage(HttpStatusCode.TooManyRequests));
        await using var provider = BuildServices(metadataHandler, clock, Substitute.For<IProviderRateLimiter>(), probeHandler);
        await using var scope = provider.CreateAsyncScope();
        var settings = scope.ServiceProvider.GetRequiredService<IIgdbProviderSettingsService>();
        var current = await settings.GetAsync();
        var revision = RevisionPrecondition.For(current.Revision.ToString());

        var rejected = await settings.ProbeAsync(revision);
        var paused = await settings.ProbeAsync(revision);

        rejected.Value.Succeeded.ShouldBeFalse();
        rejected.Value.Message.ShouldBe("IGDB rate limit reached. Try again later.");
        paused.Value.Succeeded.ShouldBeFalse();
        paused.Value.Message.ShouldBe(rejected.Value.Message);
        probeHandler.TokenRequests.ShouldBe(2);
        probeHandler.GameRequests.ShouldBe(1);
        var artwork = await BrowseAsync(provider);
        ArtworkProviderErrors.GetThrottle(artwork.FirstError)
            .ShouldBe(new ProviderThrottle("igdb", clock.GetUtcNow().AddMinutes(1), RequestRejected: false));
        metadataHandler.TokenRequests.ShouldBe(0);
        metadataHandler.GameRequests.ShouldBe(0);
    }

    private static async Task SendGameRequestAsync(HttpClient client)
    {
        using var query = new StringContent("fields id; limit 1;");
        using var response = await client.PostAsync("https://api.igdb.com/v4/games", query);
    }

    private static ServiceProvider BuildServices(HttpMessageHandler handler, TimeProvider clock, IProviderRateLimiter limiter,
        HttpMessageHandler? probeHandler = null)
    {
        var services = new ServiceCollection().AddLogging();
        services.AddSingleton(clock);
        services.AddRomdAdminCurationServices();
        if (probeHandler is null)
            services.RemoveAll<IgdbProviderSettingsService>();
        else
        {
            var store = Substitute.For<IIgdbProviderSettingsStore>();
            store.LoadAsync(Arg.Any<CancellationToken>()).Returns(
                new IgdbProviderStoredSettings(false, null, null, Guid.NewGuid(), null, null, null, null));
            services.AddSingleton(store);
            services.AddSingleton<IDataProtectionProvider>(new EphemeralDataProtectionProvider());
            services.AddHttpClient("IgdbConnectionTest")
                .ConfigurePrimaryHttpMessageHandler(() => probeHandler);
        }
        services.AddScoped(_ => Substitute.For<IPlatformAliasRepository>());
        services.AddSingleton(limiter);
        services.Configure<IgdbProviderOptions>(options =>
        {
            options.ClientId = "composition-client";
            options.ClientSecret = "composition-secret";
        });
        services.AddHttpClient(nameof(IgdbMetadataProvider))
            .ConfigurePrimaryHttpMessageHandler(() => handler);
        services.AddHttpClient(string.Empty)
            .ConfigurePrimaryHttpMessageHandler(() => new UnexpectedDefaultClient());
        return services.BuildServiceProvider(new ServiceProviderOptions { ValidateScopes = true });
    }

    private static async Task<ErrorOr.ErrorOr<ProviderArtworkPage>> BrowseAsync(ServiceProvider provider)
    {
        await using var scope = provider.CreateAsyncScope();
        var artwork = scope.ServiceProvider.GetRequiredService<IgdbArtworkProvider>();
        return await artwork.GetCandidatesAsync("42", new ProviderArtworkQuery(ArtworkRole.Poster));
    }

    private sealed class UnexpectedDefaultClient : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("IGDB must use its configured named HTTP client.");
    }

    private sealed class ScriptedHandler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> send)
        : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            send(request, cancellationToken);
    }

    private sealed class IgdbHandler(Func<HttpResponseMessage> firstResponse) : HttpMessageHandler
    {
        public int TokenRequests { get; private set; }
        public int GameRequests { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (request.RequestUri!.Host == "id.twitch.tv")
            {
                TokenRequests++;
                return Task.FromResult(Json("""{"access_token":"composition-token","expires_in":3600,"token_type":"bearer"}"""));
            }

            request.RequestUri.Host.ShouldBe("api.igdb.com");
            request.Headers.Authorization.ShouldBe(new AuthenticationHeaderValue("Bearer", "composition-token"));
            GameRequests++;
            if (GameRequests == 1)
                return Task.FromResult(firstResponse());
            return Task.FromResult(Json("""[{"id":42,"slug":"test-game","cover":{"image_id":"cover1","width":600,"height":900}}]"""));
        }

        private static HttpResponseMessage Json(string json) => new(HttpStatusCode.OK)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json")
        };
    }
}
