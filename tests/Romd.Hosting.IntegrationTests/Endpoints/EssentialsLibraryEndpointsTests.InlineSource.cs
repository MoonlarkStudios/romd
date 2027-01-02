using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Identity;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Shouldly;
using Xunit;

using static Romd.Hosting.IntegrationTests.Endpoints.EssentialsCatalog;
using DeliveryFixture = Romd.Hosting.IntegrationTests.Endpoints.ConsumerDeliveryEndpointsTests.ConsumerDeliveryFixture;

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed partial class EssentialsLibraryEndpointsTests
{
    [Theory]
    [InlineData("Smart")]
    [InlineData("Curated")]
    public async Task InlineSource_ReviewsTheFullCatalog_AndLinksOnlyTheReviewedCollection(string behavior)
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var host = fixture.CreateAdminHost();
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        await using var db = fixture.CreateSetupDbContext();
        int count = await db.Collections.CountAsync();

        async Task<GameSelection> Choose(string name)
        {
            using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest(name,
                new LibraryConfiguration
                {
                    TitleSelectionMode = LibraryTitleSelectionMode.Builder,
                    ExcludeTitleIds = [IdCoder.Encode(9)],
                    ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 10 }
                }), json);
            var library = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
            var page = (await admin.GetFromJsonAsync<LibraryPickPage>(
                $"/api/libraries/{library.Id}/picks?systemKey=snes", json)).ShouldNotBeNull();
            page.AvailableCount.ShouldBe(33);
            return new GameSelection(GameSelectionTarget.Library, library.Id, page.Revision,
                [new(page.MatchKey, null, "snes", null, false, true)], [IdCoder.Encode(68)], [], [IdCoder.Encode(3)],
                Source: new(behavior, "School classics"));
        }

        async Task<GameSelectionPreview> Review(GameSelection selection)
        {
            using var response = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(selection, true), json);
            response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            return (await response.Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        }

        var first = await Choose("School");
        var review = await Review(first);
        var source = review.Source.ShouldNotBeNull();
        source.MemberCount.ShouldBe(33);
        source.LocalAddCount.ShouldBe(1);
        source.SkipCount.ShouldBe(1);
        var audience = review.Audiences.Single();
        audience.DraftGains.ShouldBe(33);
        audience.Exceptions.Single().Id.ShouldBe(IdCoder.Encode(68));
        audience.Exceptions.Single().Reasons.ShouldBe(["ContentRating"]);
        (await db.Collections.CountAsync()).ShouldBe(count);

        var save = new ApplyGameSelectionRequest(first, review.ReviewKey.ShouldNotBeNull());
        using var contributor = host.CreateClient().WithTestUser(Guid.NewGuid(), "editor@localhost", [RomdRoleType.Contributor]);
        using var denied = await contributor.PostAsJsonAsync(ApplySelection, save, json);
        denied.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        using var renamed = await admin.PostAsJsonAsync(ApplySelection,
            save with { Selection = first with { Source = new(behavior, "Other") } }, json);
        renamed.StatusCode.ShouldBe(HttpStatusCode.Conflict);

        // Simulate a link failure after creation, then retry with the original receipt.
        await db.Database.ExecuteSqlRawAsync("""
            ALTER TABLE romd."LibraryCollectionSources" ADD CONSTRAINT reject_link CHECK (false) NOT VALID
            """);
        using var failed = await admin.PostAsJsonAsync(ApplySelection, save, json);
        failed.IsSuccessStatusCode.ShouldBeFalse();
        (await db.Collections.CountAsync()).ShouldBe(count);
        await db.Database.ExecuteSqlRawAsync("""
            ALTER TABLE romd."LibraryCollectionSources" DROP CONSTRAINT reject_link
            """);
        using var accepted = await admin.PostAsJsonAsync(ApplySelection, save, json);
        accepted.StatusCode.ShouldBe(HttpStatusCode.OK, await accepted.Content.ReadAsStringAsync());
        var result = (await accepted.Content.ReadFromJsonAsync<LibraryPickSummary>(json)).ShouldNotBeNull();
        var collectionId = result.SourceCollectionId.ShouldNotBeNull();
        IdCoder.TryDecode(collectionId, out int id).ShouldBeTrue();
        using var replay = await admin.PostAsJsonAsync(ApplySelection, save, json);
        replay.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await db.Collections.CountAsync()).ShouldBe(count + 1);
        var picks = (await admin.GetFromJsonAsync<LibraryPickPage>($"/api/collections/{collectionId}/picks", json)).ShouldNotBeNull();
        picks.CollectionBehavior.ShouldBe(behavior);
        picks.Rules.Count.ShouldBe(1);
        picks.SkippedCount.ShouldBe(1);
        (await db.CollectionItems.Where(i => i.CollectionId == id && i.FollowsRule).OrderBy(i => i.TitleId)
            .Select(i => i.TitleId).ToArrayAsync()).ShouldBe(Enumerable.Range(1, 34).Except([3]));
        (await db.LibraryCollections.AnyAsync(s => s.CollectionId == id)).ShouldBeFalse();
        var saved = (await admin.GetFromJsonAsync<Library>($"/api/libraries/{first.TargetId}", json)).ShouldNotBeNull();
        saved.LastMaterializedAt.ShouldBeNull();
        var config = saved.Configuration.ShouldNotBeNull();
        config.SourceCollectionIds.ShouldBe([collectionId]);
        config.IncludeTitleIds.ShouldBe([IdCoder.Encode(68)]);
        config.ExcludeTitleIds.ShouldBe([IdCoder.Encode(9)]);

        var second = await Choose("Home");
        var reuse = second with { Source = new(behavior, CollectionId: collectionId) };
        var exact = (await Review(reuse)).Source.ShouldNotBeNull();
        exact.SameFilters.ShouldBeTrue();
        exact.SameBehavior.ShouldBeTrue();
        exact.DifferentSkips.ShouldBe(0);
        exact.PinCount.ShouldBe(0);
        var different = reuse with
        {
            Except = [IdCoder.Encode(4)],
            Source = new(behavior == "Smart" ? "Curated" : "Smart", CollectionId: collectionId)
        };
        var compared = await Review(different);
        var diff = compared.Source.ShouldNotBeNull();
        diff.SameBehavior.ShouldBeFalse();
        diff.AdditionalCount.ShouldBe(1);
        diff.MissingCount.ShouldBe(1);
        diff.DifferentSkips.ShouldBe(2);
        var link = new ApplyGameSelectionRequest(different, compared.ReviewKey.ShouldNotBeNull());
        var revision = Guid.NewGuid();
        await db.Collections.Where(c => c.Id == id).ExecuteUpdateAsync(x => x.SetProperty(c => c.MembershipRevision, revision));
        using var stale = await admin.PostAsJsonAsync(ApplySelection, link, json);
        stale.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        using var linked = await admin.PostAsJsonAsync(ApplySelection,
            link with { ReviewKey = (await Review(different)).ReviewKey.ShouldNotBeNull() }, json);
        linked.StatusCode.ShouldBe(HttpStatusCode.OK, await linked.Content.ReadAsStringAsync());
        (await db.Collections.SingleAsync(c => c.Id == id)).MembershipRevision.ShouldBe(revision);
        (await db.LibraryCollectionSources.CountAsync(s => s.CollectionId == id)).ShouldBe(2);
        (await db.Collections.CountAsync()).ShouldBe(count + 1);
    }
}
