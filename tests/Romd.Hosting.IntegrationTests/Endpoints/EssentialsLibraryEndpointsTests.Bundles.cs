using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Romd.Application.Common.Ids;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Bundles;
using Romd.Contracts.Management.Collections;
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
    private const string BundlePath = "/api/bundles";

    private static async Task<BundlePreview> PreviewBundleAsync(HttpClient admin, JsonSerializerOptions json,
        string name, string[] ids, string? bundleId = null)
    {
        using var review = await admin.PostAsJsonAsync($"{BundlePath}/preview", new PreviewBundleRequest(name, ids, bundleId), json);
        review.StatusCode.ShouldBe(HttpStatusCode.OK, await review.Content.ReadAsStringAsync());
        return (await review.Content.ReadFromJsonAsync<BundlePreview>(json)).ShouldNotBeNull();
    }

    private static async Task<BundleDetail> CreateBundleAsync(HttpClient admin, JsonSerializerOptions json,
        string name, string[] ids)
    {
        var preview = await PreviewBundleAsync(admin, json, name, ids);
        preview.Added.Count.ShouldBe(ids.Length);
        preview.Removed.ShouldBeEmpty();
        preview.Audiences.ShouldBeEmpty();
        using var created = await admin.PostAsJsonAsync(BundlePath, new SaveBundleRequest(name, ids, preview.ReviewKey), json);
        created.StatusCode.ShouldBe(HttpStatusCode.Created, await created.Content.ReadAsStringAsync());
        var detail = (await created.Content.ReadFromJsonAsync<BundleDetail>(json)).ShouldNotBeNull();
        created.Headers.Location.ShouldNotBeNull().OriginalString.ShouldBe($"{BundlePath}/{detail.Id}");
        created.Headers.ETag.ShouldNotBeNull().Tag.ShouldBe($"\"{detail.Revision}\"");
        detail.GameCount.ShouldBe(preview.GameCount);
        return detail;
    }

    private static async Task<HttpResponseMessage> WriteBundleAsync(HttpClient admin, JsonSerializerOptions json,
        BundleDetail bundle, SaveBundleRequest? body)
    {
        using var request = new HttpRequestMessage(body is null ? HttpMethod.Delete : HttpMethod.Put,
            $"{BundlePath}/{bundle.Id}");
        if (body is not null)
            request.Content = JsonContent.Create(body, options: json);
        request.Headers.IfMatch.ParseAdd($"\"{bundle.Revision}\"");
        return await admin.SendAsync(request);
    }

    [Fact]
    public async Task Bundles_DirectoryAndWrites_UseTypedReferencesBoundCursorsAndStrongPreconditions()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var host = fixture.CreateAdminHost();
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        using var editor = host.CreateClient().WithTestUser(Guid.NewGuid(), roles: [RomdRoleType.Manager]);
        string[] members = [Shelves[0].PublicId, Shelves[1].PublicId];
        var input = new PreviewBundleRequest("Starter", members);
        using var denied = await editor.GetAsync(BundlePath);
        denied.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        using var deniedPreview = await editor.PostAsJsonAsync($"{BundlePath}/preview", input, json);
        deniedPreview.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        foreach (var invalid in new[] { input with { Name = " " }, input with { CollectionIds = [] },
            input with { CollectionIds = [members[0], members[0]] }, input with { CollectionIds = [IdCoder.Encode(9999)] } })
        {
            using var response = await admin.PostAsJsonAsync($"{BundlePath}/preview", invalid, json);
            response.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        }
        using var nested = await admin.PostAsJsonAsync($"{BundlePath}/preview",
            new { input.Name, input.CollectionIds, bundleIds = members }, json);
        nested.StatusCode.ShouldBe(HttpStatusCode.BadRequest);

        var name = new string('本', 200);
        var first = await CreateBundleAsync(admin, json, name, members);
        first.GameCount.ShouldBe(17);
        var second = await CreateBundleAsync(admin, json, name, [members[1]]);
        var page = (await admin.GetFromJsonAsync<Page<BundleSummary>>($"{BundlePath}?limit=1", json)).ShouldNotBeNull();
        page.Items.Single().Id.ShouldBe(first.Id);
        page.Items.Single().GameCount.ShouldBe(17);
        var cursor = page.NextCursor.ShouldNotBeNull();
        var next = (await admin.GetFromJsonAsync<Page<BundleSummary>>($"{BundlePath}?limit=1&cursor={cursor}", json)).ShouldNotBeNull();
        next.Items.Single().Id.ShouldBe(second.Id);
        next.HasNextPage.ShouldBeFalse();
        using var mismatch = await admin.GetAsync($"{BundlePath}?query=games&cursor={cursor}");
        mismatch.StatusCode.ShouldBe(HttpStatusCode.BadRequest);

        using var missingHeader = await admin.DeleteAsync($"{BundlePath}/{first.Id}");
        missingHeader.StatusCode.ShouldBe(HttpStatusCode.PreconditionRequired);
        var review = await PreviewBundleAsync(admin, json, "Updated", members, first.Id);
        using var update = await WriteBundleAsync(admin, json, first, new("Updated", members, review.ReviewKey));
        update.StatusCode.ShouldBe(HttpStatusCode.OK);
        var updated = (await update.Content.ReadFromJsonAsync<BundleDetail>(json)).ShouldNotBeNull();
        updated.Name.ShouldBe("Updated");
        updated.Revision.ShouldNotBe(first.Revision);
        using var stale = await WriteBundleAsync(admin, json, first, null);
        stale.StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);
        using var blocked = await admin.DeleteAsync($"/api/collections/{members[0]}");
        blocked.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        using var deleted = await WriteBundleAsync(admin, json, updated, null);
        deleted.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        using var gone = await admin.GetAsync($"{BundlePath}/{first.Id}");
        gone.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        using var preserved = await admin.GetAsync($"/api/collections/{members[0]}");
        preserved.StatusCode.ShouldBe(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Bundles_SharedChange_RechecksEachDraftAndPreservesLiveAndOverlappingSources()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var ids = Shelves.Select(s => s.PublicId).ToArray();
        var essentials = await CreateBundleAsync(admin, json, "Essentials", ids);
        var extra = await CreateBundleAsync(admin, json, "Extra", [ids[1], ids[2]]);
        essentials.GameCount.ShouldBe(67);

        static LibraryBundle ToInput(BundleDetail bundle) =>
            new(bundle.Id, bundle.Name, bundle.Revision, bundle.Collections.Select(c => c.Id).ToArray());

        async Task<string> Link(bool family)
        {
            var configuration = new LibraryConfiguration
            {
                TitleSelectionMode = LibraryTitleSelectionMode.Builder,
                Bundles = family ? [ToInput(essentials), ToInput(extra)] : [ToInput(essentials)],
                SourceCollectionIds = family ? [ids[1]] : [],
                ExcludeTitleIds = family ? [IdCoder.Encode(8)] : [],
                ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = family ? 7 : 12 }
            };
            using var response = await admin.PostAsJsonAsync("/api/libraries",
                new CreateLibraryRequest(family ? "Essentials - Family" : "Essentials", configuration), json);
            response.StatusCode.ShouldBe(HttpStatusCode.Created, await response.Content.ReadAsStringAsync());
            var library = (await response.Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
            library.Configuration.ShouldNotBeNull().SourceCollectionIds.ShouldBe(configuration.SourceCollectionIds);
            return $"/api/libraries/{library.Id}";
        }

        async Task<LibraryPublicationReview> Review(string path) =>
            (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{path}/publication/review", json)).ShouldNotBeNull();

        var main = await Link(false);
        var reloaded = (await admin.GetFromJsonAsync<Library>(main, json)).ShouldNotBeNull();
        var pickerOrder = essentials.Collections.Select(c => c.Id).ToArray();
        // Shelf C has a higher ID than H, so numeric order would invert them.
        Array.IndexOf(pickerOrder, ids[2]).ShouldBeLessThan(Array.IndexOf(pickerOrder, ids[7]));
        reloaded.Configuration.ShouldNotBeNull().Bundles.Single().CollectionIds.ShouldBe(pickerOrder);
        using var placement = await ReplaceAttachmentsAsync(admin, main,
            new SetLibraryAttachmentsRequest([new(ids[1], true)]), json);
        placement.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        var baseline = await Review(main);
        baseline.ProjectedGames.ShouldBe(67);
        using var accepted = await admin.PostAsync($"{main}/materialize?reviewedRevision={baseline.Revision}", null);
        accepted.StatusCode.ShouldBe(HttpStatusCode.Accepted);
        var job = (await accepted.Content.ReadFromJsonAsync<JobReference>(json)).ShouldNotBeNull();
        await using (var worker = host.Services.CreateAsyncScope())
            await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>()
                .RunAsync(job.JobId, "essentials", default);

        var minusNight = ids.Where(i => i != ids[1]).ToArray();
        var original = await PreviewBundleAsync(admin, json, essentials.Name, minusNight, essentials.Id);
        original.Audiences.Count.ShouldBe(1);
        var family = await Link(true);
        (await Review(family)).ProjectedGames.ShouldBe(66);
        using var newLink = await WriteBundleAsync(admin, json, essentials, new(essentials.Name, minusNight, original.ReviewKey));
        newLink.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        using var inUse = await WriteBundleAsync(admin, json, essentials, null);
        inUse.StatusCode.ShouldBe(HttpStatusCode.Conflict);

        using var created = await admin.PostAsJsonAsync("/api/collections", new CreateCollectionRequest("Older games"), json);
        var ninth = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<CollectionSummary>(json)).ShouldNotBeNull();
        using var added = await admin.PostAsJsonAsync($"/api/collections/{ninth.Id}/items", new AddCollectionItemRequest(IdCoder.Encode(68)), json);
        added.EnsureSuccessStatusCode();

        string[] changed = [.. minusNight, ninth.Id];
        var stalePreview = await PreviewBundleAsync(admin, json, essentials.Name, changed, essentials.Id);
        await using var db = fixture.CreateSetupDbContext();
        var changedVersion = Guid.NewGuid();
        await db.Collections.Where(c => c.Id == Shelves[0].Id)
            .ExecuteUpdateAsync(update => update.SetProperty(c => c.MembershipRevision, changedVersion));
        using var staleMember = await WriteBundleAsync(admin, json, essentials, new(essentials.Name, changed, stalePreview.ReviewKey));
        staleMember.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var pending = await Review(main);
        pending.PublishedGames.ShouldBe(67);

        var diff = await PreviewBundleAsync(admin, json, essentials.Name, changed, essentials.Id);
        diff.Added.Single().Id.ShouldBe(ninth.Id);
        diff.Removed.Single().Id.ShouldBe(ids[1]);
        diff.GameCount.ShouldBe(63);
        var primary = diff.Audiences.Single(a => a.Name == "Essentials");
        primary.DraftGains.ShouldBe(1);
        primary.DraftLosses.ShouldBe(5);
        primary.DisplayOnly.Single().Id.ShouldBe(ids[1]);
        var familyImpact = diff.Audiences.Single(a => a.Name == "Essentials - Family");
        familyImpact.DraftGains.ShouldBe(0);
        familyImpact.DraftLosses.ShouldBe(0);
        familyImpact.Hidden.ShouldBe(2);
        familyImpact.Retained.ShouldBe(9);
        familyImpact.DisplayOnly.ShouldBeEmpty();
        var save = new SaveBundleRequest(essentials.Name, changed, diff.ReviewKey);

        // Both the membership write and draft invalidations must roll back together.
        await db.Database.ExecuteSqlRawAsync("""
            ALTER TABLE romd."Libraries" ADD CONSTRAINT reject_invalidation CHECK (false) NOT VALID
            """);
        using var failed = await WriteBundleAsync(admin, json, essentials, save);
        failed.IsSuccessStatusCode.ShouldBeFalse();
        await db.Database.ExecuteSqlRawAsync("""
            ALTER TABLE romd."Libraries" DROP CONSTRAINT reject_invalidation
            """);
        (await db.BundleCollections.AnyAsync(m => m.CollectionId == Shelves[1].Id &&
            m.Bundle.Name == "Essentials")).ShouldBeTrue();
        using var saved = await WriteBundleAsync(admin, json, essentials, save);
        saved.StatusCode.ShouldBe(HttpStatusCode.OK, await saved.Content.ReadAsStringAsync());
        var detail = (await saved.Content.ReadFromJsonAsync<BundleDetail>(json)).ShouldNotBeNull();
        detail.Libraries.Count.ShouldBe(2);
        detail.GameCount.ShouldBe(63);
        var after = await Review(main);
        after.Revision.ShouldNotBe(pending.Revision);
        after.ProjectedGames.ShouldBe(63);
        after.PublishedGames.ShouldBe(67);
        (await Review(family)).ProjectedGames.ShouldBe(66);
        (await db.LibraryCollections.SingleAsync()).IsFeatured.ShouldBeTrue();
        using var outdated = await admin.PostAsync($"{main}/materialize?reviewedRevision={pending.Revision}", null);
        outdated.StatusCode.ShouldBe(HttpStatusCode.Conflict);
    }
}
