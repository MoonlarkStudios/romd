using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Romd.Application.Common.Ids;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Identity;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure.Jobs;
using Shouldly;
using Xunit;

using static Romd.Hosting.IntegrationTests.Endpoints.EssentialsCatalog;
using DeliveryFixture = Romd.Hosting.IntegrationTests.Endpoints.ConsumerDeliveryEndpointsTests.ConsumerDeliveryFixture;
using JobReference = Romd.Contracts.Management.Models.JobReference;

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed partial class EssentialsLibraryEndpointsTests
{
    [Fact]
    public async Task LiveCuration_PrivateViewsAndFrozenSelection_RespectOrderScopeAndExpiry()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        using var other = host.CreateClient().WithTestUser(Guid.NewGuid(), "other@localhost", [RomdRoleType.Admin]);
        using var manager = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Manager]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var library = await CreateEssentialsAsync(admin, json);
        string path = $"/api/libraries/{library.Id}";
        using var accepted = await admin.PostAsync($"{path}/materialize", null);
        var job = (await accepted.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
        await using (var worker = host.Services.CreateAsyncScope())
            await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>().RunAsync(job.JobId, "essentials", default);

        const string views = "/api/me/library-views";
        const string selection = "/api/me/library-selection";
        string inspect = $"{selection}?libraryId={library.Id}";
        var filter = new LibraryViewDefinition(1, LibraryBrowseOrder.Name);
        using var created = await admin.PostAsJsonAsync(views, new SaveLibraryViewRequest(library.Id, "Live", filter), json);
        created.StatusCode.ShouldBe(HttpStatusCode.Created, await created.Content.ReadAsStringAsync());
        var saved = (await created.Content.ReadFromJsonAsync<SavedLibraryView>(json)).ShouldNotBeNull();
        string view = $"{views}/{saved.Id}";
        saved.Definition.ShouldBe(filter);
        (await other.GetAsync(view)).StatusCode.ShouldBe(HttpStatusCode.NotFound);
        (await other.GetFromJsonAsync<Page<SavedLibraryView>>($"{views}?libraryId={library.Id}", json))!.Items.ShouldBeEmpty();
        (await manager.GetAsync(inspect)).StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        using var forbidden = new HttpRequestMessage(HttpMethod.Patch, view) { Content = JsonContent.Create(new EditLibraryViewRequest("Other"), options: json) };
        forbidden.Headers.IfMatch.Add(created.Headers.ETag!);
        (await other.SendAsync(forbidden)).StatusCode.ShouldBe(HttpStatusCode.NotFound);
        using var rename = new HttpRequestMessage(HttpMethod.Patch, view) { Content = JsonContent.Create(new EditLibraryViewRequest("My games"), options: json) };
        rename.Headers.IfMatch.Add(created.Headers.ETag!);
        (await admin.SendAsync(rename)).StatusCode.ShouldBe(HttpStatusCode.OK);
        using var remove = new HttpRequestMessage(HttpMethod.Delete, view);
        remove.Headers.IfMatch.Add(created.Headers.ETag!);
        (await admin.SendAsync(remove)).StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);

        var first = (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles", json)).ShouldNotBeNull();
        var second = (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles?cursor={Uri.EscapeDataString(first.Titles.NextCursor!)}", json)).ShouldNotBeNull();
        var ordered = first.Titles.Items.Concat(second.Titles.Items).Select(t => t.Id).ToArray();
        async Task<LiveSelectionPage> Read(string suffix = "") =>
            (await admin.GetFromJsonAsync<LiveSelectionPage>(inspect + suffix, json)).ShouldNotBeNull();

        string revision = (await Read()).Revision;
        async Task Edit(LiveSelectionAction action, string[]? ids = null, bool replace = false, HttpStatusCode expected = HttpStatusCode.OK,
            string? tag = null, LibraryViewDefinition? filters = null, string? observed = null)
        {
            var body = new EditLiveSelectionRequest(library.Id, action, filters ?? filter, observed ?? first.ObservationId, ids, replace);
            using var request = new HttpRequestMessage(HttpMethod.Patch, selection) { Content = JsonContent.Create(body, options: json) };
            request.Headers.IfMatch.ParseAdd($"\"{tag ?? revision}\"");
            using var response = await admin.SendAsync(request);
            response.StatusCode.ShouldBe(expected, await response.Content.ReadAsStringAsync());
            if (response.IsSuccessStatusCode)
                revision = (await response.Content.ReadFromJsonAsync<LiveSelectionReceipt>())!.Revision;
        }

        await Edit(LiveSelectionAction.Include, [IdCoder.Encode(68)], expected: HttpStatusCode.BadRequest);
        await Edit(LiveSelectionAction.Range, [ordered[50], ordered[46]]);
        (await Read()).Games.Items.Select(g => g.Title.Id).ShouldBe(ordered[46..51]);
        await Edit(LiveSelectionAction.Include, [ordered[55], ordered[47], ordered[1]]);
        (await Read()).Games.Items.Select(g => g.Title.Id).ShouldBe([.. ordered[46..51], ordered[55], ordered[1]]);
        await Edit(LiveSelectionAction.All, replace: true);
        string prior = revision;
        await Edit(LiveSelectionAction.Exclude, [ordered[2], ordered[^1]]);
        await Edit(LiveSelectionAction.Clear, expected: HttpStatusCode.PreconditionFailed, tag: prior);
        (await other.GetFromJsonAsync<LiveSelectionPage>(inspect, json))!.Selected.ShouldBe(0);
        var filtered = await Read($"&query=Game%2058&titleIds={ordered[0]}&titleIds={ordered[2]}");
        filtered.CheckedIds.ShouldBe([ordered[0]]);
        filtered.Selected.ShouldBe(65);
        filtered.Excluded.ShouldBe(2);
        filtered.Outside.ShouldBe(64);
        (await Read("&section=Excluded")).Games.Items.Select(g => g.Position).ShouldBe([3, 67]);
        await Edit(LiveSelectionAction.Restore, [ordered[2], ordered[^1]]);
        var picked = await Read();
        var rest = await Read("&cursor=" + Uri.EscapeDataString(picked.Games.NextCursor!));
        picked.Games.Items.Concat(rest.Games.Items).Select(g => g.Title.Id).ShouldBe(ordered);
        await Edit(LiveSelectionAction.KeepMatching, filters: filter with { Query = "Game 58" }, observed: filtered.ObservationId);
        (await Read()).Selected.ShouldBe(1);
        var shelf = Shelves[1];
        var shelfPage = (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles?collectionId={shelf.PublicId}&order=Shelf", json))!;
        await Edit(LiveSelectionAction.All, replace: true, filters: new(1, LibraryBrowseOrder.Shelf, shelf.PublicId), observed: shelfPage.ObservationId);
        (await Read()).Games.Items.Select(g => g.Title.Id).ShouldBe(shelf.Titles.Select(IdCoder.Encode));

        await using var db = fixture.CreateSetupDbContext();
        using var shelfView = await admin.PostAsJsonAsync(views, new SaveLibraryViewRequest(library.Id, "Shelf",
            new(1, LibraryBrowseOrder.Shelf, shelf.PublicId)), json);
        var byShelf = (await shelfView.Content.ReadFromJsonAsync<SavedLibraryView>(json)).ShouldNotBeNull();
        string shelfPath = $"{views}/{byShelf.Id}";
        await db.PublishedLibraryShelves.Where(s => s.CollectionId == shelf.Id).ExecuteDeleteAsync();
        var broken = (await admin.GetFromJsonAsync<SavedLibraryView>(shelfPath, json))!;
        broken.RepairReason.ShouldNotBeNull();
        broken.Definition!.CollectionId.ShouldBe(shelf.PublicId);
        using var repair = new HttpRequestMessage(HttpMethod.Patch, shelfPath)
        {
            Content = JsonContent.Create(new EditLibraryViewRequest("One game", filter with { Query = "Game 58" }), options: json)
        };
        repair.Headers.IfMatch.Add(shelfView.Headers.ETag!);
        using var repaired = await admin.SendAsync(repair);
        var repairedView = (await repaired.Content.ReadFromJsonAsync<SavedLibraryView>(json)).ShouldNotBeNull();
        repairedView.RepairReason.ShouldBeNull();
        repairedView.Definition!.Query.ShouldBe("Game 58");
        await db.Titles.Where(t => t.Id == 11).ExecuteUpdateAsync(update => update.SetProperty(t => t.Name, "Renamed").SetProperty(t => t.NormalizedName, "renamed"));
        (await Read()).Stale.ShouldBeTrue();
        await db.MaterializedLibraryTitles.Where(t => t.TitleId == 11)
            .ExecuteUpdateAsync(update => update.SetProperty(t => t.IsOwned, false));
        var reopened = (await admin.GetFromJsonAsync<SavedLibraryView>(shelfPath, json))!;
        (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles?query={Uri.EscapeDataString(reopened.Definition!.Query!)}", json))!
            .Titles.Items.ShouldBeEmpty();
        await Edit(LiveSelectionAction.Include, [ordered[0]], expected: HttpStatusCode.Conflict);
        await db.LiveSelections.Where(s => s.UserId == actor).ExecuteUpdateAsync(update =>
            update.SetProperty(s => s.ExpiresAt, DateTimeOffset.UnixEpoch));
        (await Read()).Selected.ShouldBe(0);
        await Edit(LiveSelectionAction.Clear, expected: HttpStatusCode.PreconditionFailed);
    }

    [Fact]
    public async Task LiveCuration_EqualCountSwapRequiresFreshSelection_ConcurrentEditorsCannotOverwrite()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var library = await CreateEssentialsAsync(admin, json);
        string path = $"/api/libraries/{library.Id}";
        using var accepted = await admin.PostAsync($"{path}/materialize", null);
        var job = (await accepted.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
        await using (var worker = host.Services.CreateAsyncScope())
            await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>().RunAsync(job.JobId, "essentials", default);

        await using var db = fixture.CreateSetupDbContext();
        const string selection = "/api/me/library-selection";
        const string filters = "systemKey=snes&genre=Racing";
        var definition = new LibraryViewDefinition(1, LibraryBrowseOrder.System, SystemKey: "snes", Genre: "Racing");
        async Task<LiveSelectionPage> Read() =>
            (await admin.GetFromJsonAsync<LiveSelectionPage>($"{selection}?libraryId={library.Id}&{filters}", json))!;
        async Task<LibraryBrowsePage> Games() =>
            (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles?{filters}&order=System", json))!;
        async Task<HttpStatusCode> Capture(string observed, string revision, bool replace)
        {
            var body = new EditLiveSelectionRequest(library.Id, LiveSelectionAction.All, definition, observed, Replace: replace);
            using var request = new HttpRequestMessage(HttpMethod.Patch, selection) { Content = JsonContent.Create(body, options: json) };
            request.Headers.IfMatch.ParseAdd($"\"{revision}\"");
            using var result = await admin.SendAsync(request);
            return result.StatusCode;
        }

        await db.Titles.Where(t => t.Id == 1).ExecuteUpdateAsync(update => update.SetProperty(t => t.Genre, "Racing"));
        var before = await Games();
        before.Titles.Items.Single().Id.ShouldBe(IdCoder.Encode(1));
        var empty = await Read();
        var racingEdits = await Task.WhenAll(Capture(before.ObservationId, empty.Revision, false),
            Capture(before.ObservationId, empty.Revision, false));
        racingEdits.Order().ShouldBe([HttpStatusCode.OK, HttpStatusCode.PreconditionFailed]);

        await db.Titles.Where(t => t.Id == 1 || t.Id == 2).ExecuteUpdateAsync(update =>
            update.SetProperty(t => t.Genre, t => t.Id == 2 ? "Racing" : "Puzzle"));
        var after = await Games();
        after.Titles.Items.Single().Id.ShouldBe(IdCoder.Encode(2));
        var frozen = await Read();
        frozen.Stale.ShouldBeTrue();
        frozen.Outside.ShouldBe(1);
        frozen.Games.Items.Single().Title.Id.ShouldBe(IdCoder.Encode(1));
        (await Capture(before.ObservationId, frozen.Revision, true)).ShouldBe(HttpStatusCode.Conflict);
        (await Capture(after.ObservationId, frozen.Revision, true)).ShouldBe(HttpStatusCode.OK);
        (await Read()).Games.Items.Single().Title.Id.ShouldBe(IdCoder.Encode(2));
    }
}
