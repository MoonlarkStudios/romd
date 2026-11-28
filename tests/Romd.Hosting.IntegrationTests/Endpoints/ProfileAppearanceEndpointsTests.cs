using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using OpenIddict.Validation.AspNetCore;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Consumer.Account;
using Romd.Contracts.Management.Profiles;
using Romd.Domain.Identity;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Persistence;
using Romd.Persistence.Identity;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Endpoints;

[Collection(IntegrationTestCollection.Name)]
public sealed class ProfileAppearanceEndpointsTests(IntegrationTestFixture fixture)
{
    private const string AdminPath = "/api/server/profile-appearance";
    private const string CatalogPath = "/api/profile-appearance";
    private const string ProfilePath = "/api/me/profile";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter(allowIntegerValues: false) }
    };

    [Fact]
    public async Task Profile_SavedLookFollowsAnAccountAndRejectsStaleOrUnpublishedOptions()
    {
        await using var consumerHost = CreateConsumerHost();
        using var admin = fixture.CreateAuthenticatedClient();
        using var first = consumerHost.CreateClient().WithTestUser(await CreateUserAsync(), roles: [RomdRoleType.User]);
        using var other = consumerHost.CreateClient().WithTestUser(await CreateUserAsync(), roles: [RomdRoleType.User]);
        using var second = consumerHost.CreateClient();
        foreach (var header in first.DefaultRequestHeaders)
            second.DefaultRequestHeaders.Add(header.Key, header.Value);

        var catalog = await GetAsync<ProfileAppearanceCatalog>(first, CatalogPath);
        catalog.Options.Count(option => option.Kind == ProfileOptionKind.Avatar && option.BuiltInKey is not null).ShouldBe(12);
        catalog.Options.Count(option => option.Kind == ProfileOptionKind.Accent && option.BuiltInKey is not null).ShouldBe(8);
        catalog.Options.Count(option => option.Kind == ProfileOptionKind.Backdrop && option.BuiltInKey is not null).ShouldBe(6);
        catalog.StarterPacks.Select(pack => pack.Name).ShouldBe(["Arcade Cabinet", "Pocket Classics", "Midnight Arcade"]);

        var option = await CreateOptionAsync(admin, new(ProfileOptionKind.Accent, "Evening coral", "#bf8979"));
        option.State.ShouldBe(ProfileOptionState.Draft);
        option.Option.Color.ShouldBe("#BF8979");
        var initial = await GetAsync<ConsumerProfile>(first, ProfilePath);
        initial.Customized.ShouldBeFalse();
        string avatar = catalog.StarterPacks[2].Look.AvatarId;
        string backdrop = catalog.StarterPacks[2].Look.BackdropId;
        var selected = new ProfileAppearanceSelection(avatar, option.Option.Id, backdrop);
        using var unpublished = await SendAsync(first, HttpMethod.Put, ProfilePath, selected, initial.Revision);
        unpublished.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await GetAsync<ProfileAppearanceCatalog>(first, CatalogPath)).Options.ShouldNotContain(x => x.Id == option.Option.Id);

        var published = await SetStateAsync(admin, option, ProfileOptionState.Published);
        (await GetAsync<ProfileAppearanceCatalog>(first, CatalogPath)).Options.ShouldContain(published.Option);
        using var save = await SendAsync(first, HttpMethod.Put, ProfilePath, selected, initial.Revision);
        save.StatusCode.ShouldBe(HttpStatusCode.OK);
        var saved = (await save.Content.ReadFromJsonAsync<ConsumerProfile>(Json)).ShouldNotBeNull();
        saved.Customized.ShouldBeTrue();
        save.Headers.ETag?.Tag.ShouldBe(Tag(saved.Revision));
        (await GetAsync<ConsumerProfile>(second, ProfilePath)).ShouldBe(saved);
        (await GetAsync<ConsumerProfile>(other, ProfilePath)).Customized.ShouldBeFalse();

        using var stale = await SendAsync(second, HttpMethod.Put, ProfilePath, catalog.StarterPacks[0].Look, initial.Revision);
        stale.StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);
        var retired = await SetStateAsync(admin, published, ProfileOptionState.Retired);
        (await GetAsync<ProfileAppearanceCatalog>(first, CatalogPath)).Options.ShouldNotContain(x => x.Id == retired.Option.Id);
        (await GetAsync<ConsumerProfile>(second, ProfilePath)).ShouldBe(saved);

        using var retained = await SendAsync(first, HttpMethod.Put, ProfilePath,
            selected with { BackdropId = catalog.StarterPacks[1].Look.BackdropId }, saved.Revision);
        retained.StatusCode.ShouldBe(HttpStatusCode.OK);
        var unrelated = await GetAsync<ConsumerProfile>(other, ProfilePath);
        using var unavailable = await SendAsync(other, HttpMethod.Put, ProfilePath, selected, unrelated.Revision);
        unavailable.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Profile_ConcurrentFirstSaves_RejectsTheLosingRevision()
    {
        await using var consumerHost = CreateConsumerHost();
        var accountId = await CreateUserAsync();
        using var first = consumerHost.CreateClient().WithTestUser(accountId, roles: [RomdRoleType.User]);
        using var second = consumerHost.CreateClient().WithTestUser(accountId, roles: [RomdRoleType.User]);
        var initial = await GetAsync<ConsumerProfile>(first, ProfilePath);
        var catalog = await GetAsync<ProfileAppearanceCatalog>(first, CatalogPath);

        var writes = await Task.WhenAll(
            SendAsync(first, HttpMethod.Put, ProfilePath, catalog.StarterPacks[0].Look, initial.Revision),
            SendAsync(second, HttpMethod.Put, ProfilePath, catalog.StarterPacks[1].Look, initial.Revision));
        using var accepted = writes.Single(response => response.StatusCode == HttpStatusCode.OK);
        using var rejected = writes.Single(response => response.StatusCode == HttpStatusCode.PreconditionFailed);
        var saved = (await accepted.Content.ReadFromJsonAsync<ConsumerProfile>(Json)).ShouldNotBeNull();
        (await GetAsync<ConsumerProfile>(second, ProfilePath)).ShouldBe(saved);
    }

    [Fact]
    public async Task Catalog_AdminPublishesRasterArtAndCanSetTheStartingLook()
    {
        await using var consumerHost = CreateConsumerHost();
        using var admin = fixture.CreateAuthenticatedClient();
        using var consumer = consumerHost.CreateClient().WithTestUser(await CreateUserAsync(), roles: [RomdRoleType.User]);
        using var member = fixture.CreateClient().WithTestUser(Guid.NewGuid(), roles: [RomdRoleType.User]);
        (await member.GetAsync(AdminPath)).StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        using var anonymous = consumerHost.CreateClient();
        (await anonymous.GetAsync(ProfilePath)).StatusCode.ShouldBe(HttpStatusCode.Unauthorized);

        using var image = new ByteArrayContent(Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR4nO3OIQEAAAgDMMIShzj0gxg3E/Ornr2kEhAQEBAQEBAQEBAQEBAQSAce2aeMl93LTR0AAAAASUVORK5CYII="));
        image.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        using var uploaded = await admin.PostAsync("/api/assets", image);
        uploaded.StatusCode.ShouldBe(HttpStatusCode.Created);
        string hash = (await uploaded.Content.ReadFromJsonAsync<string>()).ShouldNotBeNull();
        var avatar = await SetStateAsync(admin,
            await CreateOptionAsync(admin, new(ProfileOptionKind.Avatar, "Blue cabinet", AssetHash: hash)), ProfileOptionState.Published);
        var backdrop = await SetStateAsync(admin,
            await CreateOptionAsync(admin, new(ProfileOptionKind.Backdrop, "Cabinet wall", AssetHash: hash)), ProfileOptionState.Published);

        var prior = (await GetAsync<AdminProfileAppearance>(admin, AdminPath)).Defaults;
        var look = new ProfileAppearanceSelection(avatar.Option.Id, prior.Look.Accent.Id, backdrop.Option.Id);
        using var set = await SendAsync(admin, HttpMethod.Put, AdminPath + "/defaults", look, prior.Revision);
        set.StatusCode.ShouldBe(HttpStatusCode.OK);
        var current = (await set.Content.ReadFromJsonAsync<ProfileAppearanceDefaults>(Json)).ShouldNotBeNull();
        try
        {
            var profile = await GetAsync<ConsumerProfile>(consumer, ProfilePath);
            profile.Customized.ShouldBeFalse();
            profile.Look.ShouldBe(current.Look);
            using var art = await anonymous.GetAsync("/api/assets/" + hash);
            art.StatusCode.ShouldBe(HttpStatusCode.OK);
            art.Content.Headers.ContentType?.MediaType.ShouldBe("image/png");

            using var retire = await SendAsync(admin, HttpMethod.Patch, AdminPath + "/options/" + avatar.Option.Id,
                new UpdateProfileOptionRequest(ProfileOptionState.Retired), avatar.Revision);
            retire.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        }
        finally
        {
            using var restore = await SendAsync(admin, HttpMethod.Put, AdminPath + "/defaults",
                new ProfileAppearanceSelection(prior.Look.Avatar.Id, prior.Look.Accent.Id, prior.Look.Backdrop.Id), current.Revision);
            restore.StatusCode.ShouldBe(HttpStatusCode.OK);
            await SetStateAsync(admin, avatar, ProfileOptionState.Retired);
            await SetStateAsync(admin, backdrop, ProfileOptionState.Retired);
        }
    }

    private async Task<Guid> CreateUserAsync()
    {
        await using var scope = fixture.Services.CreateAsyncScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<RomdUser>>();
        var id = Guid.NewGuid();
        string name = $"profile-{id:N}";
        var result = await users.CreateAsync(new RomdUser
        {
            Id = id,
            UserName = name,
            Email = name + "@example.test",
            CreatedAt = DateTimeOffset.UtcNow
        });
        result.Succeeded.ShouldBeTrue();
        return id;
    }

    private WebApplicationFactory<Romd.Consumer.Host.Program> CreateConsumerHost()
    {
        var config = fixture.Services.GetRequiredService<IConfiguration>();
        return new WebApplicationFactory<Romd.Consumer.Host.Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Testing");
            builder.UseContentRoot(AppContext.BaseDirectory);
            builder.UseWebRoot(Path.Combine(fixture.DataDirectoryPath, "wwwroot"));
            builder.UseSetting("Romd:DataDirectory", fixture.DataDirectoryPath);
            builder.UseSetting("Romd:JwtSecret", config["Romd:JwtSecret"]);
            builder.UseSetting($"ConnectionStrings:{PostgreSqlConfiguration.RuntimeConnectionName}",
                PostgreSqlConfiguration.GetRequiredConnectionString(config, PostgreSqlConfiguration.RuntimeConnectionName));
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<IHostedService>();
                services.AddTestAuthentication(OpenIddictValidationAspNetCoreDefaults.AuthenticationScheme);
            });
        });
    }

    private static async Task<AdminProfileOption> CreateOptionAsync(HttpClient client, CreateProfileOptionRequest request)
    {
        using var response = await client.PostAsJsonAsync(AdminPath + "/options", request, Json);
        response.StatusCode.ShouldBe(HttpStatusCode.Created, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<AdminProfileOption>(Json)).ShouldNotBeNull();
    }

    private static async Task<AdminProfileOption> SetStateAsync(HttpClient client, AdminProfileOption option, ProfileOptionState state)
    {
        using var response = await SendAsync(client, HttpMethod.Patch, AdminPath + "/options/" + option.Option.Id,
            new UpdateProfileOptionRequest(state), option.Revision);
        response.StatusCode.ShouldBe(HttpStatusCode.OK);
        return (await response.Content.ReadFromJsonAsync<AdminProfileOption>(Json)).ShouldNotBeNull();
    }

    private static async Task<T> GetAsync<T>(HttpClient client, string path) where T : class =>
        (await client.GetFromJsonAsync<T>(path, Json)).ShouldNotBeNull();

    private static async Task<HttpResponseMessage> SendAsync<T>(HttpClient client, HttpMethod method, string path, T body, Guid revision)
    {
        using var request = new HttpRequestMessage(method, path) { Content = JsonContent.Create(body, options: Json) };
        request.Headers.IfMatch.Add(new EntityTagHeaderValue(Tag(revision)));
        return await client.SendAsync(request);
    }

    private static string Tag(Guid revision) => $"\"{revision}\"";
}
