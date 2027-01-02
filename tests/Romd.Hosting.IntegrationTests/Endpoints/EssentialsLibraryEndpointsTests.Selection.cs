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
using Romd.Persistence.Entities;
using Shouldly;
using Xunit;

using static Romd.Hosting.IntegrationTests.Endpoints.EssentialsCatalog;
using DeliveryFixture = Romd.Hosting.IntegrationTests.Endpoints.ConsumerDeliveryEndpointsTests.ConsumerDeliveryFixture;

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed partial class EssentialsLibraryEndpointsTests
{
    private const string PreviewSelection = "/api/game-selections/preview";
    private const string ApplySelection = "/api/game-selections/batch-apply";

    [Fact]
    public async Task LibrarySetup_TrackedSourceAndLimits_PreserveChoicesAndRejectStaleEdits()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var host = fixture.CreateAdminHost();
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        await using var db = fixture.CreateSetupDbContext();
        await db.TrackedTitles.Where(t => t.TitleId == 7).ExecuteDeleteAsync();
        var initial = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            SourceCollectionIds = [Shelves[0].PublicId, Shelves[1].PublicId],
            IncludeTitleIds = [IdCoder.Encode(35), IdCoder.Encode(68)],
            ExcludeTitleIds = [IdCoder.Encode(9)],
            ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 10 }
        };
        using var create = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("School", initial), json);
        var library = (await create.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        string path = $"/api/libraries/{library.Id}";
        var setup = (await admin.GetFromJsonAsync<Library>(path + "/setup", json)).ShouldNotBeNull();
        var revision = setup.Revision.ShouldNotBeNull();
        setup.HandpickedCount.ShouldBe(2);
        setup.ExcludedCount.ShouldBe(1);
        var config = setup.Configuration.ShouldNotBeNull();
        config.IncludeTitleIds.ShouldBeEmpty();
        config.ExcludeTitleIds.ShouldBeEmpty();

        async Task<LibraryEvaluation> Evaluate(LibraryConfiguration proposed, string version)
        {
            using var response = await admin.PostAsJsonAsync(path + "/configuration/preview",
                new LibraryEvaluationRequest(proposed, "all", Limit: 100, UseSavedChoices: true), json);
            response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            var evaluation = (await response.Content.ReadFromJsonAsync<LibraryEvaluation>(json)).ShouldNotBeNull();
            evaluation.SetupRevision.ShouldBe(version);
            return evaluation;
        }

        var original = await Evaluate(config, revision);
        original.MatchingCount.ShouldBe(17);
        original.EligibleByCollection.ShouldNotBeNull()[Shelves[0].PublicId].ShouldBe(8);
        original.EligibleByCollection[Shelves[1].PublicId].ShouldBe(9);
        var picks = config with { SourceCollectionIds = [] };
        var alone = await Evaluate(picks, revision);
        alone.MatchingCount.ShouldBe(2);
        var allowed = alone.Page.Items.Single(t => t.Id == IdCoder.Encode(68));
        allowed.Reason.ShouldBeNull();
        allowed.AudienceBlocks.ShouldContain("ContentRating");
        var broad = picks with { IncludeAllTrackedGames = true, AllowedSystemKeys = ["snes"], IncludeUntrackedTitles = true };
        var result = await Evaluate(broad, revision);
        result.MatchingCount.ShouldBe(34);
        result.VisibleOwnedCount.ShouldBe(34);
        result.PlayableCount.ShouldBe(34);
        var outsideSystem = result.Page.Items.Single(t => t.Id == IdCoder.Encode(35));
        outsideSystem.Reason.ShouldBeNull();
        outsideSystem.AudienceBlocks.ShouldContain("SystemScope");
        result.Page.Items.Single(t => t.Id == IdCoder.Encode(7)).FromAllTrackedGames.ShouldBeFalse();
        result.Page.Items.Single(t => t.Id == IdCoder.Encode(9)).Reason.ShouldBe("ManualExclude");

        async Task<HttpResponseMessage> Save(LibraryConfiguration proposal, string? tag)
        {
            using var request = new HttpRequestMessage(HttpMethod.Put, path + "/setup")
            {
                Content = JsonContent.Create(proposal, options: json)
            };
            if (tag is not null)
                request.Headers.IfMatch.ParseAdd($"\"{tag}\"");
            return await admin.SendAsync(request);
        }

        using var missing = await Save(broad, null);
        missing.StatusCode.ShouldBe(HttpStatusCode.PreconditionRequired);
        using var save = await Save(broad, revision);
        save.StatusCode.ShouldBe(HttpStatusCode.OK, await save.Content.ReadAsStringAsync());
        var saved = (await save.Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        saved.Revision.ShouldNotBe(revision);
        saved.Configuration!.IncludeTitleIds.ShouldBeEmpty();
        saved.Configuration.IncludeAllTrackedGames.ShouldBeTrue();
        save.Headers.ETag?.Tag.ShouldBe($"\"{saved.Revision}\"");
        using var stale = await Save(picks, revision);
        stale.StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);
        await Evaluate(broad, saved.Revision.ShouldNotBeNull());
        var full = (await admin.GetFromJsonAsync<Library>(path, json)).ShouldNotBeNull();
        full.Configuration!.IncludeTitleIds.ShouldBe(initial.IncludeTitleIds);
        full.Configuration.ExcludeTitleIds.ShouldBe(initial.ExcludeTitleIds);
        full.LastMaterializedAt.ShouldBeNull();

        var now = fixture.TimeProvider.GetUtcNow();
        db.TrackedTitles.Add(new TrackedTitleEntity { TitleId = 7, CreatedAt = now, UpdatedAt = now });
        await db.SaveChangesAsync();
        var latest = (await admin.GetFromJsonAsync<Library>(path + "/setup", json)).ShouldNotBeNull();
        var tracked = await Evaluate(broad, latest.Revision.ShouldNotBeNull());
        tracked.MatchingCount.ShouldBe(35);
        tracked.Page.Items.Single(t => t.Id == IdCoder.Encode(7)).FromAllTrackedGames.ShouldBeTrue();
        var empty = await Evaluate(broad with { IncludeAllTrackedGames = false }, latest.Revision);
        empty.MatchingCount.ShouldBe(2);
    }

    [Fact]
    public async Task GameSelection_OverlappingFiltersAndExceptions_SaveLargeDraftIncludingBlockedGamesOnce()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var host = fixture.CreateAdminHost();
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        await using (var db = fixture.CreateSetupDbContext())
        {
            db.Titles.AddRange(Enumerable.Range(1000, 1010).Select(id => new TitleEntity
            {
                Id = id,
                Name = $"Extra {id}",
                NormalizedName = $"extra {id}",
                PlatformId = 1,
                EnrichmentStatus = "Completed",
                CreatedAt = fixture.TimeProvider.GetUtcNow(),
                CreatedByUserId = actor
            }));
            await db.SaveChangesAsync();
        }
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("Curated",
            new LibraryConfiguration
            {
                TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly,
                IncludeTitleIds = [IdCoder.Encode(1)],
                ExcludeTitleIds = [IdCoder.Encode(2)],
                ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 10 }
            }), json);
        var library = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        string path = $"/api/libraries/{library.Id}/picks";
        var all = (await admin.GetFromJsonAsync<LibraryPickPage>($"{path}?scope=All", json)).ShouldNotBeNull();
        all.AvailableCount.ShouldBe(1076);
        all.MatchCount.ShouldBe(1078);
        all.Titles.Items.Count.ShouldBe(24);
        var snes = (await admin.GetFromJsonAsync<LibraryPickPage>($"{path}?systemKey=snes", json)).ShouldNotBeNull();
        snes.AvailableCount.ShouldBe(1042);
        var selection = new GameSelection(GameSelectionTarget.Library, library.Id, all.Revision,
            [new(all.MatchKey, null, null, null, false), new(snes.MatchKey, null, "snes", null, false)],
            [IdCoder.Encode(5)], [IdCoder.Encode(1)], [IdCoder.Encode(3)]);
        using var preview = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(selection, true), json);
        preview.StatusCode.ShouldBe(HttpStatusCode.OK, await preview.Content.ReadAsStringAsync());
        var review = (await preview.Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        review.AddCount.ShouldBe(1075);
        review.RemoveCount.ShouldBe(1);
        review.Items.Items.Count.ShouldBe(8);
        review.Items.HasNextPage.ShouldBeTrue();
        var audience = review.Audiences.Single();
        audience.Ratings.ShouldNotBeNull().MaxMinimumAge.ShouldBe(10);
        audience.Outcomes.Single(x => x.Reason == "ContentRating").Count.ShouldBe(1);
        audience.Outcomes.Single(x => x.Reason == "Untracked").Count.ShouldBe(1010);
        using var detail = await admin.PostAsJsonAsync(PreviewSelection,
            new PreviewGameSelectionRequest(selection, true, AudienceId: library.Id, Outcome: "ContentRating"), json);
        var blocked = (await detail.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        blocked.Items.Items.Single().Id.ShouldBe(IdCoder.Encode(68));
        blocked.ReviewKey.ShouldBe(review.ReviewKey);
        var save = new ApplyGameSelectionRequest(selection, review.ReviewKey.ShouldNotBeNull());
        using var changed = await admin.PostAsJsonAsync(ApplySelection, save with { Selection = selection with { Except = [] } }, json);
        changed.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        using var accepted = await admin.PostAsJsonAsync(ApplySelection, save, json);
        accepted.StatusCode.ShouldBe(HttpStatusCode.OK, await accepted.Content.ReadAsStringAsync());
        var current = (await admin.GetFromJsonAsync<LibraryPickPage>(path, json)).ShouldNotBeNull();
        current.PickedCount.ShouldBe(1075);
        current.Titles.Items.Select(t => t.Id).Order().ShouldBe(new[] { IdCoder.Encode(1), IdCoder.Encode(3) }.Order());
        using var stale = await admin.PostAsJsonAsync(ApplySelection, save, json);
        stale.StatusCode.ShouldBe(HttpStatusCode.Conflict);
    }

    [Fact]
    public async Task GameSelection_Collection_ReviewsSharedDraftAndAppendsOnceKeepingOrderAndNotes()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var host = fixture.CreateAdminHost();
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var library = await CreateEssentialsAsync(admin, json, true);
        var night = Shelves[1];
        using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("Shelf only",
            new LibraryConfiguration { TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly }), json);
        var display = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        using var attach = await ReplaceAttachmentsAsync(admin, $"/api/libraries/{display.Id}",
            new SetLibraryAttachmentsRequest([new LibraryAttachmentRequest(night.PublicId, false)]), json);
        attach.EnsureSuccessStatusCode();
        string path = $"/api/collections/{night.PublicId}/picks";
        var page = (await admin.GetFromJsonAsync<LibraryPickPage>(path, json)).ShouldNotBeNull();
        var selection = new GameSelection(GameSelectionTarget.Collection, night.PublicId, page.Revision,
            [new(page.MatchKey, null, null, null, false)], [], [], [IdCoder.Encode(1)]);
        var body = new PreviewGameSelectionRequest(selection, true);
        using var preview = await admin.PostAsJsonAsync(PreviewSelection, body, json);
        preview.StatusCode.ShouldBe(HttpStatusCode.OK, await preview.Content.ReadAsStringAsync());
        var review = (await preview.Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        review.AddCount.ShouldBe(57);
        var audience = review.Audiences.Single(x => x.Id == library.Id);
        audience.IsShelf.ShouldBeTrue();
        audience.IsSource.ShouldBeTrue();
        audience.DraftGains.ShouldBe(1);
        var placement = review.Audiences.Single(x => x.Id == display.Id);
        placement.IsSource.ShouldBeFalse();
        placement.IsShelf.ShouldBeTrue();
        audience.ShelfAdditions.ShouldBe(57);
        placement.ShelfAdditions.ShouldBe(0);
        placement.Outcomes.Single().Reason.ShouldBe("OutsideDraft");
        placement.Outcomes.Single().Count.ShouldBe(57);
        var save = new ApplyGameSelectionRequest(selection, review.ReviewKey.ShouldNotBeNull());
        using var other = host.CreateClient().WithTestUser(Guid.NewGuid(), "other@localhost", [RomdRoleType.Admin]);
        using var wrongActor = await other.PostAsJsonAsync(ApplySelection, save, json);
        wrongActor.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        using var contributor = host.CreateClient().WithTestUser(Guid.NewGuid(), "editor@localhost", [RomdRoleType.Contributor]);
        using var denied = await contributor.PostAsJsonAsync(PreviewSelection, body, json);
        denied.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        using var deniedApply = await contributor.PostAsJsonAsync(ApplySelection, save, json);
        deniedApply.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        using var deniedInspect = await contributor.GetAsync($"{path}?scope=Inspect&titleId={IdCoder.Encode(1)}&limit=1");
        deniedInspect.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        using var deniedLibraries = await contributor.GetAsync("/api/libraries?setupOnly=true&limit=6");
        deniedLibraries.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        using var accepted = await admin.PostAsJsonAsync(ApplySelection, save, json);
        accepted.StatusCode.ShouldBe(HttpStatusCode.OK, await accepted.Content.ReadAsStringAsync());
        using var replay = await admin.PostAsJsonAsync(ApplySelection, save, json);
        replay.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        await using var db = fixture.CreateSetupDbContext();
        var rows = await db.CollectionItems.Where(i => i.CollectionId == night.Id).OrderBy(i => i.SortOrder).ToArrayAsync();
        rows.Length.ShouldBe(67);
        rows.Take(10).Select(r => r.TitleId).ShouldBe(night.Titles);
        rows.Single(r => r.TitleId == 8).Note.ShouldBe(PrivateNote);
        rows[10].TitleId.ShouldBe(68);
        rows[10].CreatedByUserId.ShouldBe(actor);
        rows.Select(r => r.SortOrder).ShouldBe(Enumerable.Range(0, 67));
    }
}
