using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Romd.Application.Common.Ids;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Collections;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Identity;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure;
using Romd.Infrastructure.Jobs;
using Shouldly;
using Xunit;

using static Romd.Hosting.IntegrationTests.Endpoints.EssentialsCatalog;
using DeliveryFixture = Romd.Hosting.IntegrationTests.Endpoints.ConsumerDeliveryEndpointsTests.ConsumerDeliveryFixture;
using JobReference = Romd.Contracts.Management.Models.JobReference;

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed partial class EssentialsLibraryEndpointsTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CuratedRules_EqualCountSwap_RequiresReviewedChoiceAndPreservesOrder(bool keepBothChoices)
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var shelf = Shelves[1];
        var path = $"/api/collections/{shelf.PublicId}/picks";
        var eleven = IdCoder.Encode(11);
        var last = IdCoder.Encode(68);
        async Task<LibraryPickPage> Read(string query = "?scope=Selected") =>
            (await admin.GetFromJsonAsync<LibraryPickPage>(path + query, json)).ShouldNotBeNull();
        async Task<GameSelectionPreview> Review(GameSelection choice, string? direction = null)
        {
            using var response = await admin.PostAsJsonAsync(PreviewSelection,
                new PreviewGameSelectionRequest(choice, true, Direction: direction), json);
            response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            return (await response.Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        }
        async Task Apply(GameSelection choice, GameSelectionPreview review, HttpStatusCode status = HttpStatusCode.OK)
        {
            using var response = await admin.PostAsJsonAsync(ApplySelection,
                new ApplyGameSelectionRequest(choice, review.ReviewKey.ShouldNotBeNull()), json);
            response.StatusCode.ShouldBe(status, await response.Content.ReadAsStringAsync());
        }
        async Task<GameSelection> Change(GameRuleEdit edit) =>
            new(GameSelectionTarget.Collection, shelf.PublicId, (await Read()).Revision, [], [], [], [], edit);
        async Task<Library> Audience(string name, LibraryConfiguration configuration)
        {
            using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest(name, configuration), json);
            var library = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
            using var attach = await admin.PutAsJsonAsync($"/api/libraries/{library.Id}/attachments",
                new SetLibraryAttachmentsRequest([new LibraryAttachmentRequest(shelf.PublicId, true)]), json);
            attach.EnsureSuccessStatusCode();
            return library;
        }
        async Task Publish(Library library)
        {
            string url = $"/api/libraries/{library.Id}";
            var review = (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{url}/publication/review", json)).ShouldNotBeNull();
            using var accept = await admin.PostAsync($"{url}/materialize?reviewedRevision={review.Revision}", null);
            var job = (await accept.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JobReference>(json)).ShouldNotBeNull();
            await using var worker = host.Services.CreateAsyncScope();
            await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>().RunAsync(job.JobId, "curated", default);
        }

        // Start with a legacy suggestion and an independent, noted T08.
        await using (var db = fixture.CreateSetupDbContext())
        {
            await db.Titles.Where(t => t.Id >= 9 && t.Id <= 17).ExecuteUpdateAsync(x => x.SetProperty(t => t.Genre, "Racing"));
            const string legacy = """{"Filters":[{"PlatformId":1,"Genre":"Racing","LocalFilesOnly":false}],"Skipped":[]}""";
            var second = Shelves[2].Id;
            await db.Collections.Where(c => c.Id == shelf.Id || c.Id == second)
                .ExecuteUpdateAsync(x => x.SetProperty(c => c.CatalogRulesJson, legacy));
            await db.CollectionItems.Where(i => i.CollectionId == shelf.Id && i.TitleId != 8)
                .ExecuteUpdateAsync(x => x.SetProperty(i => i.FollowsRule, true));
        }

        var original = await Read();
        original.CollectionBehavior.ShouldBe("Curated");
        var key = original.Rules.Single().Key;
        var group = new CollectionRuleGroup(key, null, "Racing", false);
        var ruleOnly = await Change(new([], [], [], ReplaceGroups: [group, new(null, "snes", "Racing", false)]));
        var preview = await Review(ruleOnly);
        preview.RulePreview!.GroupCounts.ShouldBe([9, 9]);
        preview.RulePreview.UniqueMatches.ShouldBe(9);
        preview.RulePreview.Overlap.ShouldBe(9);
        preview.AddCount.ShouldBe(0);
        preview.RemoveCount.ShouldBe(0);
        var stopped = await Change(new([], [], [], StopKey: key));
        var stopReview = await Review(stopped);
        stopReview.RemoveCount.ShouldBe(9);
        await Apply(ruleOnly, preview);
        await Apply(stopped, stopReview, HttpStatusCode.Conflict);
        var edited = await Read($"?scope=Rule&ruleKey={key}");
        edited.Rules[0].System.ShouldBeNull();
        edited.Rules[0].Key.ShouldBe(key);
        edited.Revision.ShouldNotBe(original.Revision);
        var overlap = await Change(new([], [], [], StopKey: edited.Rules[1].Key));
        var overlapPreview = await Review(overlap);
        overlapPreview.RemoveCount.ShouldBe(0);
        await Apply(overlap, overlapPreview);

        var essentials = await CreateEssentialsAsync(admin, json, true);
        var together = await Audience("Together", new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            SourceCollectionIds = [shelf.PublicId],
            ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 7 }
        });
        var guests = await Audience("Guests", new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly,
            IncludeTitleIds = [eleven, last]
        });
        await Publish(essentials);
        await Publish(together);
        await Publish(guests);

        await using (var db = fixture.CreateSetupDbContext())
            await db.Titles.Where(t => t.Id == 11 || t.Id == 68).ExecuteUpdateAsync(x =>
                x.SetProperty(t => t.Genre, t => t.Id == 68 ? "Racing" : "Action"));

        var pending = await Read();
        pending.PendingAddCount.ShouldBe(1);
        pending.PendingRemoveCount.ShouldBe(1);
        var directory = (await admin.GetFromJsonAsync<Page<CollectionSummary>>("/api/collections", json)).ShouldNotBeNull();
        directory.Items.Count(c => c.RuleCount > 0).ShouldBe(2);
        var entry = directory.Items.Single(c => c.Id == shelf.PublicId);
        entry.Behavior.ShouldBe("Curated");
        entry.PendingAddCount.ShouldBe(1);
        entry.PendingRemoveCount.ShouldBe(1);
        var sync = await Change(new([], [], [], Sync: true));
        var swap = await Review(sync);
        swap.RulePreview!.Selected.ShouldBe(10);
        swap.AddCount.ShouldBe(1);
        swap.RemoveCount.ShouldBe(1);
        (await Review(sync, "Leaving")).Items.Items.Single().Id.ShouldBe(eleven);
        (await Review(sync, "Arriving")).Items.Items.Single().Id.ShouldBe(last);
        var all = swap.Audiences.Single(a => a.Id == essentials.Id);
        (all.DraftGains, all.DraftLosses, all.ShelfAdditions, all.ShelfRemovals).ShouldBe((1, 1, 0, 1));
        var restricted = swap.Audiences.Single(a => a.Id == together.Id);
        (restricted.DraftGains, restricted.DraftLosses, restricted.ShelfRemovals).ShouldBe((0, 1, 1));
        restricted.Outcomes.ShouldContain(o => o.Reason == "ContentRating" && o.Count == 1);
        var shelfOnly = swap.Audiences.Single(a => a.Id == guests.Id);
        (shelfOnly.IsSource, shelfOnly.ShelfAdditions, shelfOnly.ShelfRemovals).ShouldBe((false, 1, 1));

        // Cancelling and a competing note edit invalidate the prior approval without a swap.
        (await Read()).Revision.ShouldBe(pending.Revision);
        await using (var db = fixture.CreateSetupDbContext())
        {
            var items = db.CollectionItems.Where(i => i.CollectionId == shelf.Id);
            (await items.OrderBy(i => i.SortOrder).Select(i => i.TitleId).ToArrayAsync()).ShouldBe(shelf.Titles);
            await items.Where(i => i.TitleId == 8).ExecuteUpdateAsync(x => x.SetProperty(i => i.Note, "Revised"));
            await Apply(sync, swap, HttpStatusCode.Conflict);
            await items.Where(i => i.TitleId == 8).ExecuteUpdateAsync(x => x.SetProperty(i => i.Note, PrivateNote));
        }
        if (keepBothChoices)
        {
            sync = sync with { Except = [last], Rules = new([], [], [eleven], Sync: true) };
            var keep = await Review(sync);
            keep.AddCount.ShouldBe(0);
            keep.RemoveCount.ShouldBe(0);
            keep.SavedSkips.ShouldBe(1);
            keep.PinCount.ShouldBe(1);
        }
        await Apply(sync, await Review(sync));
        var final = await Read();
        final.PendingAddCount.ShouldBe(0);
        final.PendingRemoveCount.ShouldBe(0);
        final.SkippedCount.ShouldBe(keepBothChoices ? 1 : 0);
        await using var check = fixture.CreateSetupDbContext();
        var result = await check.CollectionItems.Where(i => i.CollectionId == shelf.Id).OrderBy(i => i.SortOrder).ToArrayAsync();
        result.Select(i => i.TitleId).ShouldBe(keepBothChoices ? shelf.Titles.ToArray() : [17, 8, 9, 10, 12, 13, 14, 15, 16, 68]);
        result[1].Note.ShouldBe(PrivateNote);
        result[1].FollowsRule.ShouldBeFalse();
        if (keepBothChoices)
            result.Single(i => i.TitleId == 11).FollowsRule.ShouldBeFalse();
        var stats = (await admin.GetFromJsonAsync<LibraryPreviewStats>($"/api/libraries/{together.Id}/preview/stats", json)).ShouldNotBeNull();
        stats.LiveCount.ShouldBe(10);
        stats.Draft!.VisibleCount.ShouldBe(keepBothChoices ? 10 : 9);
    }
}
