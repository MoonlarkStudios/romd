using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Romd.Application.Common.Ids;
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
    public async Task LiveCuration_FrozenSelections_RespectOrderScopeAndExpiry()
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

        const string selection = "/api/me/library-selection";
        string inspect = $"{selection}?libraryId={library.Id}";
        var filter = new LiveSelectionDefinition(1, LibraryBrowseOrder.Name);
        (await manager.GetAsync(inspect)).StatusCode.ShouldBe(HttpStatusCode.Forbidden);

        var first = (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles", json)).ShouldNotBeNull();
        var second = (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles?cursor={Uri.EscapeDataString(first.Titles.NextCursor!)}", json)).ShouldNotBeNull();
        var ordered = first.Titles.Items.Concat(second.Titles.Items).Select(t => t.Id).ToArray();
        async Task<LiveSelectionPage> Read(string suffix = "") =>
            (await admin.GetFromJsonAsync<LiveSelectionPage>(inspect + suffix, json)).ShouldNotBeNull();

        string revision = (await Read()).Revision;
        async Task Edit(LiveSelectionAction action, string[]? ids = null, bool replace = false, HttpStatusCode expected = HttpStatusCode.OK,
            string? tag = null, LiveSelectionDefinition? filters = null, string? observed = null)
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
        (await Read()).DynamicUnavailableReason.ShouldNotBeNull();
        await db.Titles.Where(t => t.Id == 11).ExecuteUpdateAsync(update => update.SetProperty(t => t.Name, "Renamed").SetProperty(t => t.NormalizedName, "renamed"));
        (await Read()).Stale.ShouldBeTrue();
        await db.MaterializedLibraryTitles.Where(t => t.TitleId == 11)
            .ExecuteUpdateAsync(update => update.SetProperty(t => t.IsOwned, false));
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
        var definition = new LiveSelectionDefinition(1, LibraryBrowseOrder.System, SystemKey: "snes", Genre: "Racing");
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

    [Fact]
    public async Task LiveCuration_AddTo_UsesPrivateRevisionPreservesOrderAndReviewsWiderRule()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        using var other = host.CreateClient().WithTestUser(Guid.NewGuid(), "other@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var library = await CreateEssentialsAsync(admin, json);
        string path = $"/api/libraries/{library.Id}";
        using var accepted = await admin.PostAsync($"{path}/materialize", null);
        var job = (await accepted.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
        await using (var worker = host.Services.CreateAsyncScope())
            await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>().RunAsync(job.JobId, "essentials", default);

        const string selection = "/api/me/library-selection";
        string inspect = $"{selection}?libraryId={library.Id}";
        var filter = new LiveSelectionDefinition(1, LibraryBrowseOrder.Name);
        await using var db = fixture.CreateSetupDbContext();
        await db.Titles.Where(t => t.Id == 1 || t.Id == 2 || t.Id == 68)
            .ExecuteUpdateAsync(update => update.SetProperty(t => t.Genre, "Racing"));
        var first = (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles", json)).ShouldNotBeNull();
        async Task<LiveSelectionPage> Read(string suffix = "") =>
            (await admin.GetFromJsonAsync<LiveSelectionPage>(inspect + suffix, json)).ShouldNotBeNull();

        string revision = (await Read()).Revision;
        async Task Edit(LiveSelectionAction action, string[]? ids = null, bool replace = false, HttpStatusCode expected = HttpStatusCode.OK,
            string? tag = null, LiveSelectionDefinition? filters = null, string? observed = null)
        {
            var body = new EditLiveSelectionRequest(library.Id, action, filters ?? filter, observed ?? first.ObservationId, ids, replace);
            using var request = new HttpRequestMessage(HttpMethod.Patch, selection) { Content = JsonContent.Create(body, options: json) };
            request.Headers.IfMatch.ParseAdd($"\"{tag ?? revision}\"");
            using var response = await admin.SendAsync(request);
            response.StatusCode.ShouldBe(expected, await response.Content.ReadAsStringAsync());
            if (response.IsSuccessStatusCode)
                revision = (await response.Content.ReadFromJsonAsync<LiveSelectionReceipt>())!.Revision;
        }

        async Task<GameSelectionPreview> Review(CatalogSelection batch)
        {
            using var response = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(null, true, Catalog: batch), json);
            response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            return (await response.Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        }

        async Task<string> Apply(CatalogSelection batch, GameSelectionPreview review)
        {
            var request = new ApplyGameSelectionRequest(null, review.ReviewKey.ShouldNotBeNull(), batch);
            using var response = await admin.PostAsJsonAsync(ApplySelection, request, json);
            response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            var receipt = (await response.Content.ReadFromJsonAsync<LibraryPickSummary>(json)).ShouldNotBeNull();
            revision = (await Read()).Revision;
            revision.ShouldBe("empty");
            return receipt.SourceCollectionId.ShouldNotBeNull();
        }

        int before = await db.Collections.CountAsync();
        foreach (int id in new[] { 1, 4, 3 })
            await Edit(LiveSelectionAction.Include, [IdCoder.Encode(id)]);
        var curated = new CatalogSelection(GameSelectionTarget.Collection, [], [],
            Create: new(Guid.NewGuid(), "Festival", "Curated", false), Live: new(library.Id, revision));
        var automatic = curated with { Create = new(Guid.NewGuid(), "Racing today", "Smart", true) };
        (await Read()).DynamicScope.ShouldBeNull();
        (await other.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(null, true, Catalog: curated), json))
            .StatusCode.ShouldBe(HttpStatusCode.Conflict);
        foreach (var invalid in new[] { automatic, curated with { Titles = [IdCoder.Encode(1)] },
            curated with { Target = GameSelectionTarget.Library, TargetId = library.Id, Create = null } })
            (await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(null, true, Catalog: invalid), json))
                .StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        var picks = await Review(curated);
        picks.AddCount.ShouldBe(3);
        await Edit(LiveSelectionAction.Exclude, [IdCoder.Encode(3)]);
        (await admin.PostAsJsonAsync(ApplySelection, new ApplyGameSelectionRequest(null, picks.ReviewKey!, curated), json))
            .StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await Read()).Selected.ShouldBe(2);
        (await db.Collections.CountAsync()).ShouldBe(before);
        await Edit(LiveSelectionAction.Restore, [IdCoder.Encode(3)]);
        curated = curated with { Live = new(library.Id, revision) };
        picks = await Review(curated);
        var created = await Apply(curated, picks);
        (await Apply(curated, picks)).ShouldBe(created);
        IdCoder.TryDecode(created, out int curatedId).ShouldBeTrue();
        (await db.CollectionItems.Where(i => i.CollectionId == curatedId).OrderBy(i => i.SortOrder)
            .Select(i => i.TitleId).ToArrayAsync()).ShouldBe([1, 4, 3]);

        var racing = (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles?genre=Racing", json))!;
        await Edit(LiveSelectionAction.All, filters: filter with { Genre = "Racing" }, observed: racing.ObservationId);
        var append = curated with { Create = null, TargetId = created, Live = new(library.Id, revision) };
        var duplicate = await Review(append);
        duplicate.AddCount.ShouldBe(1);
        duplicate.Catalog!.AlreadyPicked.ShouldBe(1);
        await Edit(LiveSelectionAction.Exclude, [IdCoder.Encode(1)]);
        (await Read("&query=Puzzle")).DynamicScope!.Genre.ShouldBe("Racing");
        automatic = automatic with { Live = new(library.Id, revision) };
        var review = await Review(automatic);
        review.Catalog!.CatalogOnly.ShouldBe(1);
        review.Items.Items.First().RuleAction.ShouldBe("CatalogOnly");
        review.Items.Items.First().Id.ShouldBe(IdCoder.Encode(68));
        review.SavedSkips.ShouldBe(1);
        review.AddCount.ShouldBe(2);
        (await Review(automatic with { Except = [IdCoder.Encode(68)] })).Catalog!.CatalogOnly.ShouldBe(0);
        (await db.Collections.CountAsync()).ShouldBe(before + 1);
        IdCoder.TryDecode(await Apply(automatic, review), out int dynamicId).ShouldBeTrue();
        (await db.CollectionItems.Where(i => i.CollectionId == dynamicId && i.FollowsRule).OrderBy(i => i.TitleId)
            .Select(i => i.TitleId).ToArrayAsync()).ShouldBe([2, 68]);
        (await db.Collections.CountAsync()).ShouldBe(before + 2);
    }
}
