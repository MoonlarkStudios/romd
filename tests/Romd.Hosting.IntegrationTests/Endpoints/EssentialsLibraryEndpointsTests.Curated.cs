using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Ids;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Collections;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Identity;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Libraries;
using Romd.Persistence.Entities;
using Microsoft.Extensions.Logging.Abstractions;
using Shouldly;
using Xunit;

using static Romd.Hosting.IntegrationTests.Endpoints.EssentialsCatalog;
using DeliveryFixture = Romd.Hosting.IntegrationTests.Endpoints.ConsumerDeliveryEndpointsTests.ConsumerDeliveryFixture;
using JobReference = Romd.Contracts.Management.Models.JobReference;

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed partial class EssentialsLibraryEndpointsTests
{
    private static async Task<HttpResponseMessage> DeleteMemberAsync(HttpClient client, string path, string? tag = null)
    {
        if (tag is null)
        {
            using var read = await client.GetAsync(path);
            read.EnsureSuccessStatusCode();
            tag = read.Headers.ETag.ShouldNotBeNull().Tag;
        }
        using var request = new HttpRequestMessage(HttpMethod.Delete, path);
        request.Headers.TryAddWithoutValidation("If-Match", tag).ShouldBeTrue();
        return await client.SendAsync(request);
    }

    [Fact]
    public async Task Contributor_ReplayedReleaseCannotSkipAnAutomaticGame()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var host = fixture.CreateAdminHost();
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var contributor = host.CreateClient().WithTestUser(actor, roles: [RomdRoleType.Contributor]);
        await using var db = fixture.CreateSetupDbContext();
        var shelf = Shelves[0];
        await db.Collections.Where(c => c.Id == shelf.Id).ExecuteUpdateAsync(set => set
            .SetProperty(c => c.Behavior, Romd.Domain.Collections.CollectionBehavior.Smart)
            .SetProperty(c => c.CatalogRulesJson, """{"Filters":[{"PlatformId":1,"LocalFilesOnly":false}],"Skipped":[]}"""));

        string item = $"/api/collections/{shelf.PublicId}/items/{IdCoder.Encode(8)}";
        using var missing = await contributor.DeleteAsync(item);
        missing.StatusCode.ShouldBe(HttpStatusCode.PreconditionRequired);
        using var invalid = await DeleteMemberAsync(contributor, item, "invalid");
        invalid.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        using var wildcard = await DeleteMemberAsync(contributor, item, "*");
        wildcard.StatusCode.ShouldBe(HttpStatusCode.PreconditionRequired);
        using var initial = await contributor.GetAsync(item);
        string release = initial.Headers.ETag.ShouldNotBeNull().Tag;
        using var weak = await DeleteMemberAsync(contributor, item, $"W/{release}");
        weak.StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);
        using var first = await DeleteMemberAsync(contributor, item, release);
        first.StatusCode.ShouldBe(HttpStatusCode.OK);
        using var replay = await DeleteMemberAsync(contributor, item, release);
        replay.StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);

        var member = await db.CollectionItems.AsNoTracking().SingleAsync(i => i.CollectionId == shelf.Id && i.TitleId == 8);
        member.FollowsRule.ShouldBeTrue();
        member.Note.ShouldBe(PrivateNote);
        var rules = await db.Collections.Where(c => c.Id == shelf.Id).Select(c => c.CatalogRulesJson).SingleAsync();
        JsonSerializer.Deserialize<Romd.Domain.Libraries.CatalogRuleSet>(rules!)!.Skipped.ShouldBeEmpty();

        using var released = JsonDocument.Parse(await first.Content.ReadAsStringAsync());
        var row = released.RootElement.GetProperty("items").GetProperty("items").EnumerateArray()
            .Single(i => i.GetProperty("titleId").GetString() == IdCoder.Encode(8));
        row.GetProperty("isAutomatic").GetBoolean().ShouldBeTrue();
        string skip = $"\"{row.GetProperty("revision").GetString()}\"";
        skip.ShouldNotBe(release);
        using var confirmedSkip = await DeleteMemberAsync(contributor, item, skip);
        confirmedSkip.StatusCode.ShouldBe(HttpStatusCode.OK);
        (await db.CollectionItems.AnyAsync(i => i.CollectionId == shelf.Id && i.TitleId == 8)).ShouldBeFalse();

        // Restore the same title as automatic, so checking just its ownership would accept the replay.
        await db.Collections.Where(c => c.Id == shelf.Id).ExecuteUpdateAsync(set => set.SetProperty(c => c.CatalogRulesJson, rules));
        member.Id = 0;
        member.Note = "Restored";
        db.CollectionItems.Add(member);
        await db.SaveChangesAsync();
        using var staleSkip = await DeleteMemberAsync(contributor, item, skip);
        staleSkip.StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);
        (await db.CollectionItems.AsNoTracking().SingleAsync(i => i.Id == member.Id)).Note.ShouldBe("Restored");
    }

    [Fact]
    public async Task Contributor_ReleaseAfterModeSwitchOrNoteEdit_PreservesHandpick()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var host = fixture.CreateAdminHost();
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var contributor = host.CreateClient().WithTestUser(actor, roles: [RomdRoleType.Contributor]);
        await using var db = fixture.CreateSetupDbContext();
        var shelf = Shelves[0];
        var collection = db.Collections.Where(c => c.Id == shelf.Id);
        await collection.ExecuteUpdateAsync(set => set
            .SetProperty(c => c.Behavior, Romd.Domain.Collections.CollectionBehavior.Smart)
            .SetProperty(c => c.CatalogRulesJson, """{"Filters":[{"PlatformId":1,"LocalFilesOnly":false}],"Skipped":[]}"""));
        string item = $"/api/collections/{shelf.PublicId}/items/{IdCoder.Encode(8)}";
        using var initial = await contributor.GetAsync(item);
        await collection.ExecuteUpdateAsync(set => set.SetProperty(c => c.Behavior, Romd.Domain.Collections.CollectionBehavior.Curated));
        using var staleRelease = await DeleteMemberAsync(contributor, item, initial.Headers.ETag.ShouldNotBeNull().Tag);
        staleRelease.StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);
        var member = db.CollectionItems.Where(i => i.CollectionId == shelf.Id && i.TitleId == 8);
        (await member.SingleAsync()).Note.ShouldBe(PrivateNote);

        using var curated = await contributor.GetAsync(item);
        await member.ExecuteUpdateAsync(set => set.SetProperty(i => i.Note, "New note"));
        using var staleRemove = await DeleteMemberAsync(contributor, item, curated.Headers.ETag.ShouldNotBeNull().Tag);
        staleRemove.StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);
        (await member.AsNoTracking().SingleAsync()).Note.ShouldBe("New note");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task CuratedRules_EqualCountSwap_RequiresReviewedChoiceAndPreservesOrder(bool keepBothChoices) =>
        ExerciseSwapAsync(keepBothChoices, false);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public Task SmartRules_EqualCountSwap_RefreshIsAtomicAndRespectsConcurrentChoices(bool keepBothChoices) =>
        ExerciseSwapAsync(keepBothChoices, true);

    [Fact]
    public async Task SmartRules_LargeLocalSelection_EmptyAndRepopulateInStableOrder()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var worker = new SmartCollectionWorker(host.Services.GetRequiredService<IServiceScopeFactory>(),
            TimeProvider.System, NullLogger<SmartCollectionWorker>.Instance);
        await using var db = fixture.CreateSetupDbContext();
        const int collectionId = 1091;
        db.Collections.Add(new CollectionEntity
        {
            Id = collectionId,
            Name = "New local games",
            CreatedAt = fixture.TimeProvider.GetUtcNow(),
            CreatedByUserId = actor,
            Behavior = Romd.Domain.Collections.CollectionBehavior.Smart,
            CatalogRulesJson = """{"Filters":[{"PlatformId":1,"Genre":"Extra","LocalFilesOnly":true}],"Skipped":[]}"""
        });
        await db.SaveChangesAsync();

        async Task RefreshAndCheckAsync(int[] expected)
        {
            await worker.ProcessPendingAsync(default);
            var page = (await admin.GetFromJsonAsync<LibraryPickPage>(
                $"/api/collections/{IdCoder.Encode(collectionId)}/picks?scope=Selected", json)).ShouldNotBeNull();
            page.RefreshState.ShouldBe("Current");
            page.AutomaticCount.ShouldBe(expected.Length);
            page.Titles.Items.Count.ShouldBe(Math.Min(24, expected.Length));
            var members = await db.CollectionItems.Where(i => i.CollectionId == collectionId)
                .OrderBy(i => i.SortOrder).Select(i => i.TitleId).ToArrayAsync();
            members.ShouldBe(expected);
        }

        await RefreshAndCheckAsync([]);
        var ids = Enumerable.Range(1000, 1026).ToArray();
        db.Titles.AddRange(ids.Reverse().Select(id => new TitleEntity
        {
            Id = id,
            Name = $"Entry {id}",
            NormalizedName = $"entry {id}",
            Genre = "Extra",
            HasLocalPayload = true,
            PlatformId = 1,
            EnrichmentStatus = "Completed",
            CreatedAt = fixture.TimeProvider.GetUtcNow(),
            CreatedByUserId = actor
        }));
        await db.SaveChangesAsync();
        await RefreshAndCheckAsync(ids);
        var extras = db.Titles.Where(t => t.Genre == "Extra");
        await extras.ExecuteUpdateAsync(x => x.SetProperty(t => t.HasLocalPayload, false));
        await RefreshAndCheckAsync([]);
        await extras.Where(t => t.Id == 2000).ExecuteUpdateAsync(x => x.SetProperty(t => t.HasLocalPayload, true));
        await RefreshAndCheckAsync([2000]);
        await extras.ExecuteUpdateAsync(x => x.SetProperty(t => t.HasLocalPayload, true));
        await RefreshAndCheckAsync([2000, .. ids.Where(id => id != 2000)]);
        await extras.Where(t => t.Id == 2000).ExecuteDeleteAsync();
        await RefreshAndCheckAsync([.. ids.Where(id => id != 2000)]);
    }

    private sealed class RefreshClock : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.UtcNow.AddMinutes(2);
    }

    private static async Task ExerciseSwapAsync(bool keepBothChoices, bool smart)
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
            using var attach = await ReplaceAttachmentsAsync(admin, $"/api/libraries/{library.Id}",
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

        SmartCollectionWorker Worker(TimeProvider clock) =>
            new(host.Services.GetRequiredService<IServiceScopeFactory>(), clock, NullLogger<SmartCollectionWorker>.Instance);

        if (smart)
        {
            var enable = await Change(new([], [], [], Behavior: "Smart"));
            var start = await Review(enable);
            start.RulePreview!.Behavior.ShouldBe("Smart");
            start.Audiences.Count(a => a.IsShelf).ShouldBe(3);
            (await Read()).CollectionBehavior.ShouldBe("Curated");
            await Apply(enable, start);
            var active = await Read();
            active.CollectionBehavior.ShouldBe("Smart");
            active.RefreshState.ShouldBe("Current");
            active.AutomaticCount.ShouldBe(9);
            // Attaching an automated shelf requires acknowledgement even outside the UI.
            using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("Shelf test"), json);
            var extra = (await created.Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
            foreach (bool confirm in new[] { false, true })
            {
                using var attached = await ReplaceAttachmentsAsync(admin, $"/api/libraries/{extra.Id}",
                    new SetLibraryAttachmentsRequest([new LibraryAttachmentRequest(shelf.PublicId, false, confirm)]), json);
                attached.StatusCode.ShouldBe(confirm ? HttpStatusCode.NoContent : HttpStatusCode.BadRequest,
                    await attached.Content.ReadAsStringAsync());
            }
        }

        await using (var db = fixture.CreateSetupDbContext())
            await db.Titles.Where(t => t.Id == 11 || t.Id == 68).ExecuteUpdateAsync(x =>
                x.SetProperty(t => t.Genre, t => t.Id == 68 ? "Racing" : "Action"));

        var pending = await Read();
        pending.PendingAddCount.ShouldBe(1);
        pending.PendingRemoveCount.ShouldBe(1);
        var directory = (await admin.GetFromJsonAsync<Page<CollectionSummary>>("/api/collections", json)).ShouldNotBeNull();
        directory.Items.Count(c => c.RuleCount > 0).ShouldBe(2);
        var entry = directory.Items.Single(c => c.Id == shelf.PublicId);
        entry.Behavior.ShouldBe(smart ? "Smart" : "Curated");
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
        (all.DraftGains, all.DraftLosses, all.ShelfAdditions, all.ShelfRemovals).ShouldBe((1, 1, 1, 1));
        var restricted = swap.Audiences.Single(a => a.Id == together.Id);
        (restricted.DraftGains, restricted.DraftLosses, restricted.ShelfAdditions, restricted.ShelfRemovals).ShouldBe((0, 1, 0, 1));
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
        if (smart)
        {
            pending.RefreshState.ShouldBe("Pending");
            entry.RefreshState.ShouldBe("Pending");
            using var blocked = await admin.GetAsync($"/api/libraries/{together.Id}/publication/review");
            blocked.StatusCode.ShouldBe(HttpStatusCode.Conflict);
            using var shelfReview = await admin.GetAsync($"/api/libraries/{guests.Id}/publication/review");
            shelfReview.StatusCode.ShouldBe(HttpStatusCode.Conflict);
            using var stillLive = await admin.GetAsync($"/api/libraries/{guests.Id}/preview/stats?view=Live");
            stillLive.EnsureSuccessStatusCode();
            await using var scope = host.Services.CreateAsyncScope();
            var store = scope.ServiceProvider.GetRequiredService<ISmartCollectionRefreshStore>();
            var request = (await store.PendingAsync(DateTimeOffset.UtcNow, 0, default)).Single(r => r.Id == shelf.Id);
            if (keepBothChoices)
            {
                // A worker holding a queued revision loses to an editor using another connection.
                var pin = await Change(new([], [], [eleven]));
                await Apply(pin, await Review(pin));
                await using (var tx = await scope.ServiceProvider.GetRequiredService<IUnitOfWork>().BeginTransactionAsync())
                    (await store.StageRefreshAsync(request, DateTimeOffset.UtcNow, default)).ShouldBeFalse();
                var skip = (await Change(new([], [], [], Sync: true))) with { Except = [last] };
                await Apply(skip, await Review(skip));
                await using var db = fixture.CreateSetupDbContext();
                await db.Titles.Where(t => t.Id == 5).ExecuteUpdateAsync(x => x.SetProperty(t => t.Genre, "Adventure"));
            }
            else
            {
                // Fail after the departure has been staged, then restart from the durable marker.
                await using var db = fixture.CreateSetupDbContext();
                await db.Database.ExecuteSqlRawAsync("""
                    CREATE FUNCTION romd.reject_arrival() RETURNS trigger LANGUAGE plpgsql AS $$
                    BEGIN RAISE EXCEPTION 'Synthetic interruption'; END; $$;
                    CREATE TRIGGER reject_arrival BEFORE INSERT ON romd."CollectionItems"
                    FOR EACH ROW EXECUTE FUNCTION romd.reject_arrival();
                    """);
                await Worker(TimeProvider.System).ProcessPendingAsync(default);
                (await Read()).RefreshState.ShouldBe("Failed");
                (await db.CollectionItems.Where(i => i.CollectionId == shelf.Id).OrderBy(i => i.SortOrder)
                    .Select(i => i.TitleId).ToArrayAsync()).ShouldBe(shelf.Titles);
                using var failed = await admin.GetAsync($"/api/libraries/{together.Id}/publication/review");
                failed.StatusCode.ShouldBe(HttpStatusCode.Conflict);
                await db.Database.ExecuteSqlRawAsync("DROP TRIGGER reject_arrival ON romd.\"CollectionItems\"; DROP FUNCTION romd.reject_arrival();");
            }
            await Worker(new RefreshClock()).ProcessPendingAsync(default);
            var refreshed = await Read();
            refreshed.RefreshState.ShouldBe("Current");
            await Worker(new RefreshClock()).ProcessPendingAsync(default);
            (await Read()).Revision.ShouldBe(refreshed.Revision);
        }
        else if (keepBothChoices)
        {
            sync = sync with { Except = [last], Rules = new([], [], [eleven], Sync: true) };
            var keep = await Review(sync);
            keep.AddCount.ShouldBe(0);
            keep.RemoveCount.ShouldBe(0);
            keep.SavedSkips.ShouldBe(1);
            keep.PinCount.ShouldBe(1);
        }
        if (!smart)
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
        stats.Collections.ShouldHaveSingleItem().LiveCount.ShouldBe(10);
        stats.Draft!.VisibleCount.ShouldBe(keepBothChoices ? 10 : 9);
        if (!keepBothChoices)
        {
            string pathToGuests = $"/api/libraries/{guests.Id}";
            var shelfChange = (await admin.GetFromJsonAsync<LibraryPublicationReview>(
                $"{pathToGuests}/publication/review", json)).ShouldNotBeNull();
            shelfChange.AddedGames.ShouldBe(0);
            shelfChange.RemovedGames.ShouldBe(0);
            var changed = shelfChange.ShelfChanges.ShouldHaveSingleItem();
            changed.LiveCount.ShouldBe(1);
            changed.DraftCount.ShouldBe(1);
            changed.ContentChanged.ShouldBeTrue();
            async Task<string> LiveGame() => (await ReadPagesAsync<LibraryPreviewTitle>(admin,
                $"{pathToGuests}/preview?collectionId={shelf.PublicId}", 1)).Single().Id;
            (await LiveGame()).ShouldBe(eleven);
            await Publish(guests);
            (await LiveGame()).ShouldBe(last);
            var untouched = (await admin.GetFromJsonAsync<LibraryPreviewStats>(
                $"/api/libraries/{together.Id}/preview/stats?view=Live", json)).ShouldNotBeNull();
            untouched.Collections.ShouldHaveSingleItem().LiveCount.ShouldBe(10);
        }
        if (smart)
        {
            await check.Titles.Where(t => t.Id == 11 || t.Id == 68).ExecuteUpdateAsync(x =>
                x.SetProperty(t => t.Genre, t => t.Id == 11 ? "Racing" : "Action"));
            var hold = await Change(new([], [], [], Behavior: "Curated"));
            var holdPreview = await Review(hold);
            holdPreview.AddCount.ShouldBe(0);
            holdPreview.RemoveCount.ShouldBe(0);
            await Apply(hold, holdPreview);
            await Worker(new RefreshClock()).ProcessPendingAsync(default);
            var held = await Read();
            held.CollectionBehavior.ShouldBe("Curated");
            held.PendingAddCount.ShouldBe(keepBothChoices ? 0 : 1);
            held.PendingRemoveCount.ShouldBe(keepBothChoices ? 0 : 1);
            var resume = await Change(new([], [], [], Behavior: "Smart"));
            var resumePreview = await Review(resume);
            resumePreview.AddCount.ShouldBe(held.PendingAddCount);
            resumePreview.RemoveCount.ShouldBe(held.PendingRemoveCount);
            await Apply(resume, resumePreview);
            var lastRule = await Change(new([], [], [], ReplaceGroups: [], Behavior: "Curated"));
            var keep = await Review(lastRule);
            keep.RulePreview!.KeptAsHandpicks.ShouldBe(keepBothChoices ? 8 : 9);
            await Apply(lastRule, keep);
            var snapshot = await Read();
            snapshot.PickedCount.ShouldBe(10);
            snapshot.AutomaticCount.ShouldBe(0);
            snapshot.CollectionBehavior.ShouldBe("Curated");
            snapshot.Rules.ShouldBeEmpty();
        }
    }
}
