using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Logging.Abstractions;
using Romd.Infrastructure.Libraries;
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
    [Fact]
    public async Task CatalogBatch_ExactCaptureCreatesReviewedCollectionsAndReplaysAfterCatalogChange()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        await using var db = fixture.CreateSetupDbContext();
        await db.Titles.Where(t => t.Id <= 34).ExecuteUpdateAsync(set => set.SetProperty(t => t.Genre, "Racing"));
        var scope = new CatalogSelectionScope(Genre: "Racing", Tracked: "all");
        using var capture = await admin.PostAsJsonAsync("/api/game-selections/catalog/preview", new CaptureCatalogGamesRequest(scope), json);
        var matches = (await capture.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<CatalogGameCapture>(json)).ShouldNotBeNull();
        matches.Count.ShouldBe(34);
        matches.CanKeepUpdated.ShouldBeTrue();
        var fixedList = new CatalogSelection(GameSelectionTarget.Collection, [], [IdCoder.Encode(3)],
            Scope: scope, MatchKey: matches.MatchKey, Create: new(Guid.NewGuid(), "Racers", "Curated", false));
        var followed = fixedList with { Create = new(Guid.NewGuid(), "Racing today", "Smart", true) };
        int before = await db.Collections.CountAsync();

        async Task<GameSelectionPreview> Review(CatalogSelection batch, string? cursor = null)
        {
            using var r = await admin.PostAsJsonAsync(PreviewSelection,
                new PreviewGameSelectionRequest(null, true, Cursor: cursor, Catalog: batch), json);
            r.StatusCode.ShouldBe(HttpStatusCode.OK, await r.Content.ReadAsStringAsync());
            return (await r.Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        }

        async Task<LibraryPickSummary> Save(ApplyGameSelectionRequest request)
        {
            using var r = await admin.PostAsJsonAsync(ApplySelection, request, json);
            r.StatusCode.ShouldBe(HttpStatusCode.OK, await r.Content.ReadAsStringAsync());
            return (await r.Content.ReadFromJsonAsync<LibraryPickSummary>(json)).ShouldNotBeNull();
        }

        var first = await Review(fixedList);
        first.AddCount.ShouldBe(33);
        first.SavedSkips.ShouldBe(0);
        first.Items.Items.Count.ShouldBe(8);
        var next = await Review(fixedList, first.Items.NextCursor.ShouldNotBeNull());
        next.ReviewKey.ShouldBe(first.ReviewKey);
        next.Items.Items.Intersect(first.Items.Items).ShouldBeEmpty();
        var offPage = next.Items.Items[0].Id;
        var omitted = await Review(fixedList with { Except = [IdCoder.Encode(3), offPage] }, first.Items.NextCursor);
        omitted.Items.Items[0].RuleAction.ShouldBe("Omit");
        omitted.Items.Items[0].Id.ShouldBe(offPage);
        omitted.ReviewKey.ShouldNotBe(first.ReviewKey);
        var automatic = await Review(followed);
        automatic.SavedSkips.ShouldBe(1);
        (await db.Collections.CountAsync()).ShouldBe(before);

        var save = new ApplyGameSelectionRequest(null, first.ReviewKey.ShouldNotBeNull(), fixedList);
        var results = await Task.WhenAll(Save(save), Save(save));
        results[0].ShouldBe(results[1]);
        results[0].PickedCount.ShouldBe(33);
        IdCoder.TryDecode(results[0].SourceCollectionId, out int curatedId).ShouldBeTrue();
        using var changed = await admin.PostAsJsonAsync(ApplySelection,
            save with { Catalog = fixedList with { Except = [] } }, json);
        changed.StatusCode.ShouldBe(HttpStatusCode.Conflict);

        var dynamicReview = await Review(followed);
        var dynamicResult = await Save(new(null, dynamicReview.ReviewKey.ShouldNotBeNull(), followed));
        IdCoder.TryDecode(dynamicResult.SourceCollectionId, out int dynamicId).ShouldBeTrue();
        (await db.Collections.CountAsync()).ShouldBe(before + 2);
        foreach (int id in new[] { curatedId, dynamicId })
        {
            var items = await db.CollectionItems.Where(i => i.CollectionId == id).OrderBy(i => i.SortOrder).ToArrayAsync();
            items.Select(i => i.TitleId).ShouldBe(Enumerable.Range(1, 34).Reverse().Where(i => i != 3));
            items.All(i => i.FollowsRule == (id == dynamicId)).ShouldBeTrue();
        }

        // Equal count, different membership. A new write must fail while a lost response remains recoverable.
        var another = followed with { Create = new(Guid.NewGuid(), "Third", "Smart", true) };
        var stale = await Review(another);
        await db.Titles.Where(t => t.Id == 34 || t.Id == 35)
            .ExecuteUpdateAsync(set => set.SetProperty(t => t.Genre, t => t.Id == 34 ? "Other" : "Racing"));
        using var rejected = await admin.PostAsJsonAsync(ApplySelection,
            new ApplyGameSelectionRequest(null, stale.ReviewKey.ShouldNotBeNull(), another), json);
        rejected.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await Save(save)).ShouldBe(results[0]);
        (await db.Collections.CountAsync()).ShouldBe(before + 2);

        var worker = new SmartCollectionWorker(host.Services.GetRequiredService<IServiceScopeFactory>(),
            TimeProvider.System, NullLogger<SmartCollectionWorker>.Instance);
        await worker.ProcessPendingAsync(default);
        var updated = await db.CollectionItems.Where(i => i.CollectionId == dynamicId).Select(i => i.TitleId).ToListAsync();
        updated.ShouldContain(35);
        updated.ShouldNotContain(34);
        updated.ShouldNotContain(3);
        (await db.CollectionItems.AnyAsync(i => i.CollectionId == curatedId && i.TitleId == 35)).ShouldBeFalse();
    }

    [Fact]
    public async Task CatalogBatch_ThirtyThousandGames_ReviewStaysPagedAndOnlyExceptionsCrossTheWire()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var host = fixture.CreateAdminHost();
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        await using var db = fixture.CreateSetupDbContext();
        await db.Database.ExecuteSqlRawAsync("""
            INSERT INTO romd."Titles" ("Id", "PlatformId", "Name", "NormalizedName", "Genre", "EnrichmentStatus",
                "CreatedAt", "CreatedByUserId", "HasLocalPayload", "RetainWithoutCatalog", "FieldProvenanceJson", "Revision")
            SELECT id, 1, 'Scale ' || id, 'scale ' || id, CASE WHEN id < 10223 THEN 'Racing' ELSE 'Other' END,
                'None', 0, '00000000-0000-0000-0000-000000000000', false, false, '{{}}', gen_random_uuid()
            FROM generate_series(10000, 39999) id
            """);

        async Task<LibraryPickSummary> Create(CatalogSelectionScope scope, int count)
        {
            using var capture = await admin.PostAsJsonAsync("/api/game-selections/catalog/preview", new CaptureCatalogGamesRequest(scope), json);
            var all = (await capture.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<CatalogGameCapture>(json)).ShouldNotBeNull();
            all.Count.ShouldBe(count);
            var batch = new CatalogSelection(GameSelectionTarget.Collection, [], [IdCoder.Encode(10003)], Scope: scope,
                MatchKey: all.MatchKey, Create: new(Guid.NewGuid(), $"Large list {count}", "Curated", false));
            using var check = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(null, true, Catalog: batch), json);
            var preview = (await check.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
            preview.Items.Items.Count.ShouldBe(8);
            preview.Items.HasNextPage.ShouldBeTrue();
            preview.VisibleMatches.ShouldBeEmpty();
            preview.AddCount.ShouldBe(count - 1);
            preview.Items.Items.Single(i => i.Id == IdCoder.Encode(10003)).RuleAction.ShouldBe("Omit");
            var apply = new ApplyGameSelectionRequest(null, preview.ReviewKey.ShouldNotBeNull(), batch);
            using var applied = await admin.PostAsJsonAsync(ApplySelection, apply, json);
            applied.StatusCode.ShouldBe(HttpStatusCode.OK, await applied.Content.ReadAsStringAsync());
            return (await applied.Content.ReadFromJsonAsync<LibraryPickSummary>(json)).ShouldNotBeNull();
        }

        (await Create(new(SystemKey: "snes", Genre: "Racing"), 223)).PickedCount.ShouldBe(222);
        var saved = await Create(new(Tracked: "untracked"), 30000);
        saved.PickedCount.ShouldBe(29999);
        IdCoder.TryDecode(saved.SourceCollectionId, out int id).ShouldBeTrue();
        (await db.CollectionItems.AnyAsync(i => i.CollectionId == id && i.TitleId == 10003)).ShouldBeFalse();
    }

    [Fact]
    public async Task CatalogBatch_AppendPreservesExistingPicksAndLimitsWhileHandpicksStayLocal()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        await using var db = fixture.CreateSetupDbContext();
        var ids = new[] { 1, 2, 3, 68 }.Select(IdCoder.Encode).ToArray();
        using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("School",
            new LibraryConfiguration
            {
                TitleSelectionMode = LibraryTitleSelectionMode.Builder,
                IncludeTitleIds = [ids[0]],
                ExcludeTitleIds = [ids[1]],
                ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 10 }
            }), json);
        var library = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        var batch = new CatalogSelection(GameSelectionTarget.Library, ids, [ids[2]], library.Id);
        async Task<GameSelectionPreview> Check(CatalogSelection choice)
        {
            using var response = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(null, true, Catalog: choice), json);
            response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            return (await response.Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        }
        var review = await Check(batch);
        review.AddCount.ShouldBe(1);
        review.Catalog.ShouldBe(new CatalogSelectionSummary("School", 1, 0, 1));
        review.Audiences.Single().Outcomes.Single().Reason.ShouldBe("NewlyIncluded");
        var exception = review.Audiences.Single().Exceptions.Single();
        exception.Id.ShouldBe(ids[3]);
        exception.MinimumAge.ShouldBe(12);
        exception.MaximumAge.ShouldBe(10);
        exception.Reasons.ShouldBe(["ContentRating"]);
        using var saved = await admin.PostAsJsonAsync(ApplySelection, new ApplyGameSelectionRequest(null, review.ReviewKey.ShouldNotBeNull(), batch), json);
        saved.StatusCode.ShouldBe(HttpStatusCode.OK, await saved.Content.ReadAsStringAsync());
        var again = await Check(batch);
        again.ReviewKey.ShouldBeNull();
        var picks = (await admin.GetFromJsonAsync<LibraryPickPage>($"/api/libraries/{library.Id}/picks", json)).ShouldNotBeNull();
        picks.Rules.ShouldBeEmpty();
        picks.PickedCount.ShouldBe(2);

        var reuse = new CatalogSelection(GameSelectionTarget.Collection, [], [ids[0]],
            Create: new(Guid.NewGuid(), "Older games", "Curated", false), Handpicks: new(library.Id, picks.Revision, false));
        var copy = await Check(reuse);
        copy.AddCount.ShouldBe(1);
        copy.Items.Items.Single(i => i.Id == ids[3]).Reason.ShouldBe("AlreadyIncluded");
        var replace = reuse with { Handpicks = new(library.Id, picks.Revision, true) };
        using var wrong = await admin.PostAsJsonAsync(ApplySelection,
            new ApplyGameSelectionRequest(null, copy.ReviewKey.ShouldNotBeNull(), replace), json);
        wrong.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await wrong.Content.ReadAsStringAsync()).ShouldContain("Selection.CannotReplace");
        using var copied = await admin.PostAsJsonAsync(ApplySelection,
            new ApplyGameSelectionRequest(null, copy.ReviewKey.ShouldNotBeNull(), reuse), json);
        copied.StatusCode.ShouldBe(HttpStatusCode.OK, await copied.Content.ReadAsStringAsync());
        (await admin.GetFromJsonAsync<Library>($"/api/libraries/{library.Id}", json)).ShouldNotBeNull()
            .Configuration.ShouldNotBeNull().IncludeTitleIds.Count.ShouldBe(2);

        replace = replace with { Create = new(Guid.NewGuid(), "Reusable", "Curated", false) };
        using var rechecked = await admin.PostAsJsonAsync(PreviewSelection,
            new PreviewGameSelectionRequest(null, true, Catalog: replace), json);
        rechecked.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        var after = (await admin.GetFromJsonAsync<Library>($"/api/libraries/{library.Id}", json)).ShouldNotBeNull()
            .Configuration.ShouldNotBeNull();
        after.IncludeTitleIds.ShouldBe([ids[0], ids[3]]);
        after.ExcludeTitleIds.ShouldBe([ids[1]]);
        after.SourceCollectionIds.ShouldBeEmpty();
        after.ContentRatingPolicy.ShouldNotBeNull().MaxMinimumAge.ShouldBe(10);
        var shelf = Shelves[0];
        var append = new CatalogSelection(GameSelectionTarget.Collection, ids, [ids[2]], shelf.PublicId);
        var additions = await Check(append);
        additions.AddCount.ShouldBe(1);
        additions.Catalog.ShouldNotBeNull().AlreadyPicked.ShouldBe(2);
        using var applied = await admin.PostAsJsonAsync(ApplySelection, new ApplyGameSelectionRequest(null, additions.ReviewKey.ShouldNotBeNull(), append), json);
        applied.StatusCode.ShouldBe(HttpStatusCode.OK, await applied.Content.ReadAsStringAsync());
        (await db.CollectionItems.Where(i => i.CollectionId == shelf.Id).OrderBy(i => i.SortOrder).Select(i => i.TitleId).ToListAsync())
            .ShouldBe(shelf.Titles.Append(68));
    }
}
