using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Romd.Application.Common.Ids;
using Romd.Contracts.Consumer.Browse;
using Romd.Contracts.Consumer.Collections;
using Romd.Contracts.Consumer.Libraries;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Identity;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure.Jobs;
using Romd.Persistence.Identity;
using Shouldly;
using Xunit;

using static Romd.Hosting.IntegrationTests.Endpoints.EssentialsCatalog;
using DeliveryFixture = Romd.Hosting.IntegrationTests.Endpoints.ConsumerDeliveryEndpointsTests.ConsumerDeliveryFixture;
using JobReference = Romd.Contracts.Management.Models.JobReference;

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed partial class EssentialsLibraryEndpointsTests
{
    [Fact]
    public async Task Cutover_IndependentEditions_PreserveExactAccessAssignmentsAndLocalLayouts()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        var releases = await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        await using var db = fixture.CreateSetupDbContext();

        // Fixed snapshots represent the two published inventories recorded before the rebuild.
        // The previous SNES filter omitted T03. T68 is rated 12. Only Family owns the T35 pick.
        int[] shared = [.. Enumerable.Range(1, 34).Except([3]), .. Shelves[7].Titles];
        int[] mainGames = [.. shared, 68];
        int[] familyGames = [.. shared.Except([8]), 35];
        Shelf[] mainLayout = [Shelves[1], Shelves[0] with { Featured = false }];
        Shelf[] familyLayout = [Shelves[0], Shelves[7] with { Featured = false }];

        async Task<LibraryPublicationReview> Review(string path) =>
            (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{path}/publication/review", json)).ShouldNotBeNull();

        async Task<JobReference> Queue(string path)
        {
            var review = await Review(path);
            using var accepted = await admin.PostAsync($"{path}/materialize?reviewedRevision={review.Revision}", null);
            accepted.StatusCode.ShouldBe(HttpStatusCode.Accepted, await accepted.Content.ReadAsStringAsync());
            return (await accepted.Content.ReadFromJsonAsync<JobReference>(json)).ShouldNotBeNull();
        }

        async Task Run(string path, JobReference job, string outcome = "Published")
        {
            await using var worker = host.Services.CreateAsyncScope();
            await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>().RunAsync(job.JobId, "cutover", default);
            var status = (await admin.GetFromJsonAsync<LibraryPublicationStatus>($"{path}/publication", json)).ShouldNotBeNull();
            status.LatestAttempt.ShouldNotBeNull().Outcome.ShouldBe(outcome);
        }

        async Task<(int Id, string Path, Library Library)> Snapshot(string name, int[] titles, Shelf[] layout, int age)
        {
            var configuration = new LibraryConfiguration
            {
                TitleSelectionMode = LibraryTitleSelectionMode.Builder,
                IncludeTitleIds = titles.Select(IdCoder.Encode).ToArray(),
                ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = age }
            };
            using var response = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest(name, configuration), json);
            var library = (await response.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
            IdCoder.TryDecode(library.Id, out var id).ShouldBeTrue();
            string path = $"/api/libraries/{library.Id}";
            using var placed = await ReplaceAttachmentsAsync(admin, path,
                new SetLibraryAttachmentsRequest(layout.Select(s => new LibraryAttachmentRequest(s.PublicId, s.Featured)).ToArray()), json);
            placed.StatusCode.ShouldBe(HttpStatusCode.NoContent);
            await Run(path, await Queue(path));
            return (id, path, library);
        }

        var main = await Snapshot("Essentials", mainGames, mainLayout, 12);
        var family = await Snapshot("Essentials - Family", familyGames, familyLayout, 7);
        var adult = await fixture.IssueDeviceAccessTokenAsync("adult", "adult@example.test", "ReaderFixture23!", main.Id);
        var child = await fixture.IssueDeviceAccessTokenAsync("family", "family@example.test", "ReaderFixture23!", family.Id);
        var role = await db.Roles.SingleOrDefaultAsync(r => r.Name == "User");
        if (role is null)
        {
            role = new RomdIdentityRole("User");
            db.Roles.Add(role);
        }
        foreach (var user in new[] { adult.User.Id, child.User.Id })
            db.UserRoles.Add(new IdentityUserRole<Guid> { UserId = user, RoleId = role.Id });
        await db.SaveChangesAsync();
        using var adultClient = fixture.Factory.CreateClient();
        using var familyClient = fixture.Factory.CreateClient();
        adultClient.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", adult.AccessToken);
        familyClient.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", child.AccessToken);

        async Task CheckLive(HttpClient client, string name, int[] games, Shelf[] layout)
        {
            var audience = (await client.GetFromJsonAsync<LibraryContext>("/api/me/library")).ShouldNotBeNull();
            audience.Name.ShouldBe(name);
            var visible = await ReadPagesAsync<ConsumerTitleCard>(client, "/api/catalog", games.Length);
            visible.Select(t => t.Id).Order().ShouldBe(games.Select(IdCoder.Encode).Order());
            var shelves = await ReadPagesAsync<ConsumerCollection>(client, "/api/collections", layout.Length);
            shelves.Select(s => (s.Id, s.IsFeatured)).ShouldBe(layout.Select(s => (s.PublicId, s.Featured)));
            foreach (var shelf in layout)
            {
                var expected = shelf.Titles.Where(games.Contains).Select(IdCoder.Encode).ToArray();
                var items = await ReadPagesAsync<ConsumerCollectionTitle>(client, $"/api/collections/{shelf.PublicId}/titles", expected.Length);
                items.Select(i => i.Id).ShouldBe(expected);
            }
        }

        await CheckLive(adultClient, main.Library.Name, mainGames, mainLayout);
        await CheckLive(familyClient, family.Library.Name, familyGames, familyLayout);
        var grants = db.MaterializedLibraryReleases.Where(r => (r.LibraryId == main.Id || r.LibraryId == family.Id)
                && r.IsOwned && r.IsExposed)
            .OrderBy(r => r.LibraryId).ThenBy(r => r.TitleId).ThenBy(r => r.CatalogReleaseId)
            .Select(r => new { r.LibraryId, r.TitleId, r.CatalogReleaseId, r.IsPlayable });
        var roles = db.UserRoles.Where(r => r.UserId == adult.User.Id || r.UserId == child.User.Id)
            .OrderBy(r => r.UserId).ThenBy(r => r.RoleId).Select(r => new { r.UserId, r.RoleId });
        var originalGrants = await grants.ToArrayAsync();
        var originalRoles = await roles.ToArrayAsync();
        originalRoles.Length.ShouldBe(2);
        var original = await ReadStateAsync(fixture, family.Id, child.User.Id);
        var interrupted = JsonSerializer.Serialize(new { TitleSelectionMode = 0, SourceLibraryId = main.Id, InheritCollections = true });
        var changed = Guid.NewGuid();
        async Task OrphanSource() =>
            await db.Libraries.Where(l => l.Id == family.Id).ExecuteUpdateAsync(update => update
                .SetProperty(l => l.ConfigurationJson, interrupted).SetProperty(l => l.MaterializationRevision, changed));

        // Disposable database only. A failed trial must undo the configuration, assignment and placements together.
        await using (var trial = await db.Database.BeginTransactionAsync())
        {
            await OrphanSource();
            (await db.LibraryCollections.Where(l => l.LibraryId == family.Id).ExecuteDeleteAsync()).ShouldBe(familyLayout.Length);
            (await db.Users.Where(u => u.Id == child.User.Id).ExecuteUpdateAsync(update =>
                update.SetProperty(u => u.LibraryId, (int?)null))).ShouldBe(1);
            await trial.RollbackAsync();
        }
        (await ReadStateAsync(fixture, family.Id, child.User.Id)).ShouldBe(original);
        await CheckLive(familyClient, family.Library.Name, familyGames, familyLayout);

        // A stale job and an imported policy with a missing parent link cannot grant the full catalog.
        var oldJob = await Queue(main.Path);
        var oldFamily = await Review(family.Path);
        await OrphanSource();
        using var invalid = await admin.GetAsync($"{family.Path}/publication/review");
        invalid.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        using var stale = await admin.PostAsync($"{family.Path}/materialize?reviewedRevision={oldFamily.Revision}", null);
        stale.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        await CheckLive(familyClient, family.Library.Name, familyGames, familyLayout);
        (await ReadStateAsync(fixture, family.Id, child.User.Id)).Generation.ShouldBe(original.Generation);

        var followed = await CreateCutoverFilterAsync(admin, json);
        var bundle = await CreateBundleAsync(admin, json, "Essentials", [Shelves[1].PublicId, Shelves[7].PublicId, followed]);
        var input = new LibraryBundle(bundle.Id, bundle.Name, bundle.Revision, bundle.Collections.Select(c => c.Id).ToArray());
        var common = main.Library.Configuration.ShouldNotBeNull() with
        {
            Bundles = [input],
            IncludeTitleIds = [IdCoder.Encode(68)]
        };
        var local = family.Library.Configuration.ShouldNotBeNull() with
        {
            Bundles = [input],
            // T68 belongs only to the full edition. An individual allowance in Family
            // would grant that title even though its rating exceeds this library's limit.
            IncludeTitleIds = [IdCoder.Encode(35)],
            ExcludeTitleIds = [IdCoder.Encode(8)]
        };
        // Leave T68 in the valid library and return its other named games to collection rules.
        await SaveExceptionsAsync(admin, main.Library.Id, [], [], json, shared.Select(IdCoder.Encode).ToArray());

        // Only the interrupted Family policy needs repair. Apply its individual choices
        // through the reviewed path before linking either library to the shared bundle.
        using var repair = await admin.PatchAsJsonAsync(family.Path, new UpdateLibraryRequest(family.Library.Name,
            local with { Bundles = [], IncludeTitleIds = [], ExcludeTitleIds = [] }), json);
        repair.StatusCode.ShouldBe(HttpStatusCode.OK, await repair.Content.ReadAsStringAsync());
        await SaveExceptionsAsync(admin, family.Library.Id, local.IncludeTitleIds, local.ExcludeTitleIds, json);

        async Task Rebuild(string path, LibraryConfiguration settings, int[] expected)
        {
            var setup = (await admin.GetFromJsonAsync<Library>($"{path}/setup", json)).ShouldNotBeNull();
            using var request = new HttpRequestMessage(HttpMethod.Put, $"{path}/setup")
            {
                Content = JsonContent.Create(settings with { IncludeTitleIds = [], ExcludeTitleIds = [] }, options: json)
            };
            request.Headers.IfMatch.ParseAdd($"\"{setup.Revision}\"");
            using var result = await admin.SendAsync(request);
            result.StatusCode.ShouldBe(HttpStatusCode.OK, await result.Content.ReadAsStringAsync());
            await CheckDraft(path, expected);
        }

        async Task CheckDraft(string path, int[] expected)
        {
            var stats = (await admin.GetFromJsonAsync<LibraryPreviewStats>($"{path}/preview/stats", json)).ShouldNotBeNull();
            var draft = await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, stats, "Draft"), expected.Length);
            draft.Select(t => t.Id).Order().ShouldBe(expected.Select(IdCoder.Encode).Order());
            draft.ShouldAllBe(t => t.IsPlayable);
        }

        await Rebuild(main.Path, common, mainGames);
        await Rebuild(family.Path, local, familyGames);
        await Run(main.Path, oldJob, "InputsChanged");
        (await ReadStateAsync(fixture, family.Id, child.User.Id)).Generation.ShouldBe(original.Generation);
        await Run(main.Path, await Queue(main.Path));
        (await ReadStateAsync(fixture, family.Id, child.User.Id)).Generation.ShouldBe(original.Generation);
        await Run(family.Path, await Queue(family.Path));
        (await grants.ToArrayAsync()).ShouldBe(originalGrants);
        (await roles.ToArrayAsync()).ShouldBe(originalRoles);
        await CheckLive(adultClient, main.Library.Name, mainGames, mainLayout);
        await CheckLive(familyClient, family.Library.Name, familyGames, familyLayout);
        using var denied = await familyClient.PostAsync($"/api/releases/{IdCoder.Encode(releases[68])}/manifest", null);
        denied.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        (await db.CollectionItems.SingleAsync(i => i.CollectionId == Shelves[1].Id && i.TitleId == 8)).Note.ShouldBe(PrivateNote);

        // A subsequent local publication cannot narrow the other account's access.
        int[] withoutEleven = [.. mainGames.Except([11])];
        await SaveExceptionsAsync(admin, main.Library.Id, [], [IdCoder.Encode(11)], json);
        using var staleChoices = await admin.PatchAsJsonAsync(main.Path,
            new UpdateLibraryRequest(main.Library.Name, common), json);
        staleChoices.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await staleChoices.Content.ReadAsStringAsync()).ShouldContain("Libraries.ExceptionsChanged");
        await CheckDraft(main.Path, withoutEleven);
        await Run(main.Path, await Queue(main.Path));
        await CheckLive(adultClient, main.Library.Name, withoutEleven, mainLayout);
        await CheckLive(familyClient, family.Library.Name, familyGames, familyLayout);
        (await ReadStateAsync(fixture, main.Id, adult.User.Id)).Assignment.ShouldBe(main.Id);
        (await ReadStateAsync(fixture, family.Id, child.User.Id)).Assignment.ShouldBe(family.Id);
    }

    private static async Task<string> CreateCutoverFilterAsync(HttpClient admin, JsonSerializerOptions json)
    {
        var scope = new CatalogSelectionScope(SystemKey: "snes", Tracked: "all");
        using var capture = await admin.PostAsJsonAsync("/api/game-selections/catalog/preview", new CaptureCatalogGamesRequest(scope), json);
        var matches = (await capture.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<CatalogGameCapture>(json)).ShouldNotBeNull();
        var choice = new CatalogSelection(GameSelectionTarget.Collection, [], [IdCoder.Encode(3)], Scope: scope,
            MatchKey: matches.MatchKey, Create: new(Guid.NewGuid(), "SNES", "Smart", true));
        using var review = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(null, true, Catalog: choice), json);
        var plan = (await review.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        plan.SavedSkips.ShouldBe(1);
        using var save = await admin.PostAsJsonAsync(ApplySelection,
            new ApplyGameSelectionRequest(null, plan.ReviewKey.ShouldNotBeNull(), choice), json);
        var result = (await save.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<LibraryPickSummary>(json)).ShouldNotBeNull();
        result.PickedCount.ShouldBe(33);
        return result.SourceCollectionId.ShouldNotBeNull();
    }
}
