using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Bundles;
using Romd.Contracts.Management.Collections;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Identity;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure.Jobs;
using Romd.Persistence.Entities;
using Shouldly;
using Xunit;

using static Romd.Hosting.IntegrationTests.Endpoints.EssentialsCatalog;
using DeliveryFixture = Romd.Hosting.IntegrationTests.Endpoints.ConsumerDeliveryEndpointsTests.ConsumerDeliveryFixture;
using JobReference = Romd.Contracts.Management.Models.JobReference;

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed partial class EssentialsLibraryEndpointsTests
{
    [Fact]
    public async Task BundleLinks_OverlappingPaths_KeepLocalLimitsAndInvalidateOnlyDependentDrafts()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        await using var db = fixture.CreateSetupDbContext();
        var first = Shelves[0];
        var night = Shelves[1];
        var third = Shelves[2];
        async Task<LibraryBundle> SeedBundle(string name, params int[] ids)
        {
            var bundle = new BundleEntity
            {
                Name = name,
                Revision = Guid.NewGuid(),
                CreatedAt = fixture.TimeProvider.GetUtcNow(),
                CreatedByUserId = actor,
                Members = ids.Select(id => new BundleCollectionEntity { CollectionId = id }).ToList()
            };
            db.Bundles.Add(bundle);
            await db.SaveChangesAsync();
            return new LibraryBundle(IdCoder.Encode(bundle.Id), name, bundle.Revision.ToString(), ids.Select(IdCoder.Encode).ToArray());
        }
        async Task<Library> Create(string name, LibraryConfiguration config)
        {
            using var response = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest(name, config), json);
            response.StatusCode.ShouldBe(HttpStatusCode.Created, await response.Content.ReadAsStringAsync());
            return (await response.Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        }
        async Task<LibraryPublicationReview> Review(string path) =>
            (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{path}/publication/review", json)).ShouldNotBeNull();
        async Task Publish(string path, Guid revision)
        {
            using var response = await admin.PostAsync($"{path}/materialize?reviewedRevision={revision}", null);
            var job = (await response.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JobReference>(json)).ShouldNotBeNull();
            await using var worker = host.Services.CreateAsyncScope();
            await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>().RunAsync(job.JobId, "bundles", default);
        }

        var core = await SeedBundle("Essentials", first.Id, night.Id);
        var extra = await SeedBundle("Together", night.Id, third.Id);
        var config = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            SourceCollectionIds = [night.PublicId],
            Bundles = [core, extra],
            ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 12 }
        };
        var direct = config with { Bundles = [] };
        var full = await Create("Essentials", direct);
        var family = await Create("Family", config with
        {
            Bundles = [core],
            SourceCollectionIds = [],
            ExcludeTitleIds = [IdCoder.Encode(8)],
            ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 7 }
        });
        var path = $"/api/libraries/{full.Id}";
        var familyPath = $"/api/libraries/{family.Id}";
        (await Review(path)).ProjectedGames.ShouldBe(10);
        var setup = (await admin.GetFromJsonAsync<Library>($"{path}/setup", json)).ShouldNotBeNull();
        async Task<HttpResponseMessage> SaveLayout(LibraryConfiguration layout, string? version)
        {
            using var put = new HttpRequestMessage(HttpMethod.Put, $"{path}/setup") { Content = JsonContent.Create(layout, options: json) };
            put.Headers.IfMatch.ParseAdd($"\"{version}\"");
            return await admin.SendAsync(put);
        }
        var local = config with
        {
            Bundles = [core with { SkippedCollectionIds = [first.PublicId, night.PublicId] }, extra],
            Shelves = [new(night.PublicId, true), new(third.PublicId, false)]
        };
        using (var invalid = await SaveLayout(local with { Shelves = [new(first.PublicId, false), new(first.PublicId, true)] }, setup.Revision))
            invalid.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        using (var foreign = await SaveLayout(config with { Bundles = [core with { SkippedCollectionIds = [third.PublicId] }] }, setup.Revision))
            foreign.StatusCode.ShouldBe(HttpStatusCode.BadRequest);

        // An invalid layout rolls back the source edit and leaves its validator usable.
        using var configured = await SaveLayout(local, setup.Revision);
        configured.StatusCode.ShouldBe(HttpStatusCode.OK, await configured.Content.ReadAsStringAsync());
        var receipt = (await configured.Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();

        // A second tab cannot undo a newer setup through the standalone shelf endpoint.
        var clear = new SetLibraryAttachmentsRequest([]);
        using var missingTag = await admin.PutAsJsonAsync($"{path}/attachments", clear, json);
        using var required = await ProblemEnvelope.ReadAsync(missingTag, 428, "Libraries.PreconditionRequired");
        using var staleLayout = new HttpRequestMessage(HttpMethod.Put, $"{path}/attachments")
        {
            Content = JsonContent.Create(clear, options: json)
        };
        staleLayout.Headers.IfMatch.ParseAdd($"\"{setup.Revision}\"");
        using var outdated = await admin.SendAsync(staleLayout);
        using var failed = await ProblemEnvelope.ReadAsync(outdated, 412, "Libraries.PreconditionFailed");

        var readBack = (await admin.GetFromJsonAsync<Library>($"{path}/setup", json)).ShouldNotBeNull();
        readBack.Revision.ShouldBe(receipt.Revision);
        readBack.Configuration.ShouldNotBeNull().Shelves.ShouldBe(local.Shelves);
        readBack.Configuration.Bundles.Single(b => b.Id == core.Id).SkippedCollectionIds
            .ShouldBe([first.PublicId, night.PublicId], ignoreOrder: true);
        int mainId = (await db.Libraries.SingleAsync(l => l.Name == "Essentials")).Id;
        var effectiveSources = await db.EffectiveLibraryCollectionSources.Where(s => s.LibraryId == mainId)
            .Select(s => s.CollectionId).ToListAsync();
        effectiveSources.ShouldBe([night.Id, third.Id], ignoreOrder: true);
        (await Review(familyPath)).ProjectedGames.ShouldBe(16);
        using var rejectedLayout = await SaveLayout(direct, setup.Revision);
        rejectedLayout.StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);
        setup = readBack;
        config = config with { Shelves = [] };
        using var request = new HttpRequestMessage(HttpMethod.Put, $"{path}/setup")
        {
            Content = JsonContent.Create(config, options: json)
        };
        request.Headers.IfMatch.ParseAdd($"\"{setup.Revision}\"");
        using var linked = await admin.SendAsync(request);
        linked.StatusCode.ShouldBe(HttpStatusCode.OK, await linked.Content.ReadAsStringAsync());
        var saved = (await admin.GetFromJsonAsync<Library>(path, json)).ShouldNotBeNull().Configuration.ShouldNotBeNull();
        saved.SourceCollectionIds.ShouldBe([night.PublicId]);
        saved.Bundles.Count.ShouldBe(2);
        (await db.EffectiveLibraryCollectionSources.CountAsync()).ShouldBe(5);
        (await db.LibraryCollectionSources.CountAsync()).ShouldBe(1);
        var inspect = (await admin.GetFromJsonAsync<LibraryPickPage>(
            $"{path}/picks?scope=Inspect&titleId={IdCoder.Encode(11)}", json)).ShouldNotBeNull();
        inspect.Titles.Items.Single().Selection.ShouldNotBeNull().Collections.Single().CollectionId.ShouldBe(night.PublicId);
        var summary = inspect.Summary.ShouldNotBeNull();
        summary.SelectedCount.ShouldBe(25);
        var shared = summary.Collections.Single(c => c.Id == night.PublicId);
        shared.Direct.ShouldBeTrue();
        shared.BundleNames.ShouldNotBeNull().ShouldBe([core.Name, extra.Name], ignoreOrder: true);
        summary.Collections.Single(c => c.Id == first.PublicId).Direct.ShouldBeFalse();
        var before = await Review(path);
        before.ProjectedGames.ShouldBe(25);
        (await Review(familyPath)).ProjectedGames.ShouldBe(16);
        await Publish(path, before.Revision);
        var live = await Review(path);
        live.PublishedGames.ShouldBe(25);
        (await Review(familyPath)).PublishedGames.ShouldBe(0);

        foreach (var stale in new[] { core with { Version = Guid.NewGuid().ToString() }, core with { CollectionIds = [first.PublicId] } })
        {
            using var rejected = await admin.PatchAsJsonAsync(path,
                new UpdateLibraryRequest(full.Name, config with { Bundles = [stale, extra] }), json);
            rejected.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        }
        (await Review(path)).Revision.ShouldBe(live.Revision);

        // A changes through a bundle alone. Affected drafts update, published access stays put.
        var picks = (await admin.GetFromJsonAsync<LibraryPickPage>($"/api/collections/{first.PublicId}/picks", json)).ShouldNotBeNull();
        var add = new GameSelection(GameSelectionTarget.Collection, first.PublicId, picks.Revision, [], [IdCoder.Encode(68)], [], []);
        using var response = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(add, true), json);
        var impact = (await response.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        impact.Audiences.Count.ShouldBe(2);
        impact.Audiences.Single(a => a.Id == full.Id).DraftGains.ShouldBe(1);
        impact.Audiences.Single(a => a.Id == family.Id).Outcomes.Single().Reason.ShouldBe("ContentRating");
        using var append = await admin.PostAsJsonAsync($"/api/collections/{first.PublicId}/items",
            new AddCollectionItemRequest(IdCoder.Encode(68)), json);
        append.EnsureSuccessStatusCode();
        var changed = await Review(path);
        changed.Revision.ShouldNotBe(live.Revision);
        changed.ProjectedGames.ShouldBe(26);
        changed.PublishedGames.ShouldBe(25);
        (await Review(familyPath)).ProjectedGames.ShouldBe(16);
        using var expired = await admin.PostAsync($"{path}/materialize?reviewedRevision={live.Revision}", null);
        expired.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        await Publish(path, changed.Revision);
        (await Review(path)).PublishedGames.ShouldBe(26);

        // Unlink both bundles. Family Night remains a direct source.
        using var oldTab = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(full.Name, direct), json);
        oldTab.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var current = (await admin.GetFromJsonAsync<Library>($"{path}/setup", json)).ShouldNotBeNull();
        using var detach = new HttpRequestMessage(HttpMethod.Put, $"{path}/setup")
        {
            Content = JsonContent.Create(direct, options: json)
        };
        detach.Headers.IfMatch.ParseAdd($"\"{current.Revision}\"");
        using var unlink = await admin.SendAsync(detach);
        unlink.EnsureSuccessStatusCode();
        var unlinked = await Review(path);
        unlinked.ProjectedGames.ShouldBe(10);
        unlinked.PublishedGames.ShouldBe(26);
        using var restoreFromOldTab = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(full.Name, config), json);
        restoreFromOldTab.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await Review(path)).Revision.ShouldBe(unlinked.Revision);
        var remaining = (await admin.GetFromJsonAsync<LibraryPickPage>(
            $"{path}/picks?scope=Inspect&titleId={IdCoder.Encode(11)}", json)).ShouldNotBeNull();
        var source = remaining.Summary.ShouldNotBeNull().Collections.Single();
        source.Id.ShouldBe(night.PublicId);
        source.Direct.ShouldBeTrue();
        source.BundleNames.ShouldNotBeNull().ShouldBeEmpty();
        using var remove = await admin.DeleteAsync($"/api/collections/{first.PublicId}/items/{IdCoder.Encode(1)}?expectedAutomatic=false");
        remove.EnsureSuccessStatusCode();
        (await Review(path)).Revision.ShouldBe(unlinked.Revision);
        var familyBefore = await Review(familyPath);
        familyBefore.ProjectedGames.ShouldBe(15);

        // Tracking and pending Dynamic collections also guard indirect sources.
        using var untrack = await admin.PutAsJsonAsync($"/api/titles/{IdCoder.Encode(2)}/tracking", new { tracked = false });
        untrack.EnsureSuccessStatusCode();
        var tracked = await Review(familyPath);
        tracked.Revision.ShouldNotBe(familyBefore.Revision);
        tracked.ProjectedGames.ShouldBe(14);
        var rules = new Romd.Domain.Libraries.CatalogRuleSet([new(1, null, false)], []);
        var encoded = System.Text.Json.JsonSerializer.Serialize(rules);
        await db.Collections.Where(c => c.Id == first.Id).ExecuteUpdateAsync(set => set
            .SetProperty(c => c.CatalogRulesJson, encoded)
            .SetProperty(c => c.Behavior, Romd.Domain.Collections.CollectionBehavior.Smart));
        using var pending = await admin.GetAsync($"{familyPath}/publication/review");
        pending.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        using var pendingBundle = await admin.PostAsJsonAsync("/api/bundles/preview",
            new PreviewBundleRequest(core.Name, core.CollectionIds, core.Id), json);
        pendingBundle.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        using var repair = await admin.PostAsJsonAsync("/api/bundles/preview",
            new PreviewBundleRequest(core.Name, [night.PublicId], core.Id), json);
        repair.StatusCode.ShouldBe(HttpStatusCode.OK, await repair.Content.ReadAsStringAsync());
        (await Review(path)).ProjectedGames.ShouldBe(10);
    }
}
