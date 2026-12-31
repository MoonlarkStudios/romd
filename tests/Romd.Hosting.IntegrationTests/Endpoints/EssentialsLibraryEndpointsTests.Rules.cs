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
    [InlineData(GameSelectionTarget.Collection)]
    [InlineData(GameSelectionTarget.Library)]
    public async Task GameSelection_RestoreAndAdd_RequiresEveryBlockAndKeepsTheHandpickAfterRuleRemoval(GameSelectionTarget target)
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var host = fixture.CreateAdminHost();
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var collection = target == GameSelectionTarget.Collection;
        var shelf = Shelves[1];
        using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("Restore picks",
            new LibraryConfiguration
            {
                TitleSelectionMode = LibraryTitleSelectionMode.Builder,
                SourceCollectionIds = collection ? [shelf.PublicId] : []
            }), json);
        var library = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        var id = collection ? shelf.PublicId : library.Id;
        var path = collection ? $"/api/collections/{id}/picks" : $"/api/libraries/{id}/picks";
        var game = IdCoder.Encode(1);
        var other = IdCoder.Encode(2);
        var excludedOnly = IdCoder.Encode(35);
        async Task<LibraryPickPage> Page(string query = "") =>
            (await admin.GetFromJsonAsync<LibraryPickPage>(path + query, json)).ShouldNotBeNull();
        async Task<ApplyGameSelectionRequest> Review(GameSelection selection)
        {
            using var preview = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(selection, true), json);
            preview.StatusCode.ShouldBe(HttpStatusCode.OK, await preview.Content.ReadAsStringAsync());
            var review = (await preview.Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
            if (selection.Add.Count == 1)
            {
                review.Items.Items.Single().Id.ShouldBe(selection.Add.Single());
                review.AddCount.ShouldBe(1);
                review.Audiences.Single().DraftGains.ShouldBe(1);
            }
            return new(selection, review.ReviewKey.ShouldNotBeNull());
        }
        async Task Apply(ApplyGameSelectionRequest request, HttpStatusCode status = HttpStatusCode.OK)
        {
            using var response = await admin.PostAsJsonAsync(ApplySelection, request, json);
            response.StatusCode.ShouldBe(status, await response.Content.ReadAsStringAsync());
        }
        async Task Reject(GameSelection selection, HttpStatusCode status)
        {
            using var response = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(selection, true), json);
            response.StatusCode.ShouldBe(status, await response.Content.ReadAsStringAsync());
        }

        var initial = await Page("?systemKey=snes");
        await Apply(await Review(new(target, id, initial.Revision,
            [new(initial.MatchKey, null, "snes", null, false, true)], [], [], [game, other])));
        if (!collection)
        {
            await Apply(await Review(new(target, id, (await Page()).Revision, [], [], [], [],
                new([], [], [], Exclude: [game, excludedOnly]))));
            await Apply(await Review(new(target, id, (await Page()).Revision, [], [excludedOnly], [], [],
                new([], [], [], ClearExclusion: [excludedOnly]))));
        }

        var before = await Page($"?scope=Inspect&titleId={game}");
        before.Titles.Items.Single().IsSkipped.ShouldBeTrue();
        before.Titles.Items.Single().IsExcluded.ShouldBe(!collection);
        var edit = new GameRuleEdit([], [game], [], ClearExclusion: collection ? [] : [game]);
        var pick = new GameSelection(target, id, before.Revision, [], [game], [], [], edit);
        await Reject(pick with { Rules = edit with { Restore = [] } }, HttpStatusCode.Conflict);
        if (!collection)
            await Reject(pick with { Rules = edit with { ClearExclusion = [] } }, HttpStatusCode.Conflict);
        await Reject(pick with { Rules = edit with { Pin = [game] } }, HttpStatusCode.BadRequest);
        await Reject(pick with { Add = [game, other] }, HttpStatusCode.BadRequest);

        var request = await Review(pick);
        await Apply(request with { Selection = pick with { Add = [] } },
            collection ? HttpStatusCode.Conflict : HttpStatusCode.BadRequest);
        await Apply(request);
        await Apply(request, HttpStatusCode.Conflict);
        var after = await Page($"?scope=Inspect&titleId={game}");
        var picked = after.Titles.Items.Single();
        picked.IsPicked.ShouldBeTrue();
        picked.IsAutomatic.ShouldBeFalse();
        picked.IsSkipped.ShouldBeFalse();
        picked.IsExcluded.ShouldBeFalse();
        await Apply(await Review(new(target, id, after.Revision, [], [], [], [],
            new([], [], [], StopKey: after.Rules.Single().Key))));
        var remaining = await Page("?scope=Handpicked");
        remaining.Titles.Items.ShouldContain(t => t.Id == game);
        if (!collection)
            remaining.Titles.Items.ShouldContain(t => t.Id == excludedOnly);
        (await Page("?scope=Exceptions")).Titles.Items.Single().Id.ShouldBe(other);
    }

    [Theory]
    [InlineData(GameSelectionTarget.Library)]
    [InlineData(GameSelectionTarget.Collection)]
    public async Task OngoingRules_MatchesChange_PersistExceptionsAndReviewBothDirections(GameSelectionTarget target)
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var collection = target == GameSelectionTarget.Collection;
        var shelf = Shelves[1];

        async Task MatchAsync(params int[] matches)
        {
            await using var db = fixture.CreateSetupDbContext();
            await db.Titles.ExecuteUpdateAsync(set => set
                .SetProperty(t => t.Genre, t => matches.Contains(t.Id) ? "Racing" : "Action")
                .SetProperty(t => t.HasLocalPayload, t => t.Id != 6));
        }

        await MatchAsync(1, 2, 3, 6, 35);
        using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("Racers",
            new LibraryConfiguration
            {
                TitleSelectionMode = collection ? LibraryTitleSelectionMode.Builder : LibraryTitleSelectionMode.IncludeOnly,
                SourceCollectionIds = collection ? [shelf.PublicId] : [],
                IncludeTitleIds = collection ? [] : [IdCoder.Encode(10)],
                ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 10 }
            }), json);
        var library = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        string path = $"/api/libraries/{library.Id}";
        var id = collection ? shelf.PublicId : library.Id;
        string picks = collection ? $"/api/collections/{id}/picks" : $"{path}/picks";
        async Task<LibraryPickPage> Page(string query = "") =>
            (await admin.GetFromJsonAsync<LibraryPickPage>(picks + query, json)).ShouldNotBeNull();
        async Task<GameSelectionPreview> Review(GameSelection selection)
        {
            using var preview = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(selection, true), json);
            preview.StatusCode.ShouldBe(HttpStatusCode.OK, await preview.Content.ReadAsStringAsync());
            return (await preview.Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        }
        async Task Apply(GameSelection selection, GameSelectionPreview preview, HttpStatusCode status = HttpStatusCode.OK)
        {
            using var result = await admin.PostAsJsonAsync(ApplySelection,
                new ApplyGameSelectionRequest(selection, preview.ReviewKey.ShouldNotBeNull()), json);
            result.StatusCode.ShouldBe(status, await result.Content.ReadAsStringAsync());
        }
        async Task<GameSelection> Edit(GameRuleEdit edit) => new(target, id, (await Page()).Revision, [], [], [], [], edit);

        var page = await Page("?systemKey=snes&genre=Racing&localFilesOnly=true");
        page.AvailableCount.ShouldBe(3);
        var rule = new GameSelectionFilter(page.MatchKey, null, "snes", "Racing", true, true);
        var initial = new GameSelection(target, id, page.Revision, [rule], [], [], [IdCoder.Encode(2)]);
        var review = await Review(initial);
        review.SavedSkips.ShouldBe(1);
        review.AddCount.ShouldBe(2);
        review.Audiences.Single().DraftGains.ShouldBe(2);
        await Apply(initial with { Filters = [rule with { KeepUpdated = false }] }, review, HttpStatusCode.Conflict);
        await Apply(initial, review);
        var saved = await Page("?scope=Automatic");
        saved.Rules.Single().MatchCount.ShouldBe(2);
        saved.Titles.Items.Select(x => x.Id).ShouldBe([IdCoder.Encode(3), IdCoder.Encode(1)]);
        saved.Titles.Items.ShouldAllBe(x => x.IsAutomatic);
        (await Page("?scope=Skipped")).Titles.Items.Single().Id.ShouldBe(IdCoder.Encode(2));

        var pin = await Edit(new([], [], [IdCoder.Encode(1)]));
        await Apply(pin, await Review(pin));
        // Management counts raw matches separately from unique members and editorial skips.
        var selected = await Page("?scope=Selected&limit=1");
        var summary = selected.Summary.ShouldNotBeNull();
        summary.SelectedCount.ShouldBe(collection ? shelf.Titles.Count + 2 : 3);
        summary.HandpickedCount.ShouldBe(summary.SelectedCount - 1);
        selected.Titles.Items.Count.ShouldBe(1);
        selected.Rules.Single().MatchCount.ShouldBe(3);
        string ruleQuery = $"?scope=Rule&ruleKey={selected.Rules.Single().Key}";
        var matches = await Page(ruleQuery);
        matches.MatchCount.ShouldBe(3);
        matches.Titles.Items.Single(t => t.IsSkipped).Selection.ShouldNotBeNull().Selected.ShouldBeFalse();
        using var invalid = await admin.GetAsync(picks + ruleQuery + $"&cursor={selected.Titles.NextCursor}");
        invalid.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        var handpicked = await Page("?scope=Handpicked");
        handpicked.MatchCount.ShouldBe(summary.HandpickedCount);
        handpicked.Titles.Items.Single(t => t.Id == IdCoder.Encode(1)).Selection!.RuleKeys.Count.ShouldBe(1);
        var release = await Edit(new([], [], [], Release: [IdCoder.Encode(1)]));
        var unpin = await Review(release);
        unpin.RemoveCount.ShouldBe(0);
        unpin.Items.Items.Single().RuleAction.ShouldBe("Unpin");
        await Apply(release, unpin);
        (await Page("?scope=Selected")).AutomaticCount.ShouldBe(2);
        await Apply(release, unpin, HttpStatusCode.Conflict);
        pin = await Edit(new([], [], [IdCoder.Encode(1)]));
        await Apply(pin, await Review(pin));
        if (collection)
        {
            var note = handpicked.Titles.Items.Single(t => t.Id == IdCoder.Encode(8));
            note.Selection!.HasNote.ShouldBeTrue();
            var dropNote = await Edit(new([], [], [], Release: [note.Id]));
            using var refused = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(dropNote, true), json);
            refused.StatusCode.ShouldBe(HttpStatusCode.Conflict);
            var source = (await admin.GetFromJsonAsync<LibraryPickPage>(
                $"{path}/picks?scope=Source&sourceId={id}", json)).ShouldNotBeNull();
            source.Summary!.Collections.Single().Id.ShouldBe(id);
            source.MatchCount.ShouldBe(summary.SelectedCount);
            var why = (await admin.GetFromJsonAsync<LibraryPickPage>(
                $"{path}/picks?scope=Inspect&titleId={IdCoder.Encode(1)}", json)).ShouldNotBeNull();
            var origin = why.Titles.Items.Single().Selection!.Collections.Single();
            origin.Handpicked.ShouldBeTrue();
            origin.Rules.Count.ShouldBe(1);
            var local = new GameSelection(GameSelectionTarget.Library, library.Id, source.Revision, [], [], [], [],
                new([], [], [], Exclude: [IdCoder.Encode(1)]));
            var hide = await Review(local);
            hide.Audiences.Single().DraftLosses.ShouldBe(1);
            await Apply(local, hide);
            (await Page("?scope=Selected")).MatchCount.ShouldBe(summary.SelectedCount);
            var excluded = (await admin.GetFromJsonAsync<LibraryPickPage>($"{path}/picks?scope=Excluded", json)).ShouldNotBeNull();
            excluded.Titles.Items.Single().Selection!.DraftReason.ShouldBe("ManualExclude");
            var clear = local with { Revision = excluded.Revision, Rules = new([], [], [], ClearExclusion: [IdCoder.Encode(1)]) };
            var restored = await Review(clear);
            restored.Audiences.Single().DraftGains.ShouldBe(1);
            await Apply(clear, restored);
        }
        await MatchAsync(2, 4, 6, 36);
        var updated = await Page("?scope=Automatic");
        updated.SkippedCount.ShouldBe(1);
        if (collection)
        {
            updated.Titles.Items.Single().Id.ShouldBe(IdCoder.Encode(3));
            updated.PendingAddCount.ShouldBe(1);
            updated.PendingRemoveCount.ShouldBe(1);
            (await Page("?scope=Updates")).MatchCount.ShouldBe(2);
            var sync = await Edit(new([], [], [], Sync: true));
            var impact = await Review(sync);
            impact.AddCount.ShouldBe(1);
            impact.RemoveCount.ShouldBe(1);
            impact.Audiences.Single().DraftLosses.ShouldBe(1);
            impact.Audiences.Single().DraftGains.ShouldBe(1);
            await MatchAsync(2, 5, 6);
            await Apply(sync, impact, HttpStatusCode.Conflict);
            await Apply(sync, await Review(sync));
            await using var db = fixture.CreateSetupDbContext();
            var rows = await db.CollectionItems.Where(i => i.CollectionId == shelf.Id).OrderBy(i => i.SortOrder).ToArrayAsync();
            rows.Select(i => i.TitleId).ShouldBe([.. shelf.Titles, 1, 5]);
            rows.Select(i => i.SortOrder).ShouldBe(Enumerable.Range(0, 12));
            rows.Single(i => i.TitleId == 8).Note.ShouldBe(PrivateNote);
            rows[^1].FollowsRule.ShouldBeTrue();

            await MatchAsync(2, 4, 5, 6);
            var skipOnly = (await Edit(new([], [], [], Sync: true))) with { Except = [IdCoder.Encode(4)] };
            var skipPreview = await Review(skipOnly);
            skipPreview.AddCount.ShouldBe(0);
            skipPreview.SavedSkips.ShouldBe(1);
            await Apply(skipOnly, skipPreview);
            (await Page()).PendingAddCount.ShouldBe(0);
            (await Page()).SkippedCount.ShouldBe(2);
            await MatchAsync(2, 5, 6);
            var undoSkip = await Edit(new([], [IdCoder.Encode(4)], []));
            await Apply(undoSkip, await Review(undoSkip));
        }
        else
        {
            updated.Titles.Items.Single().Id.ShouldBe(IdCoder.Encode(4));
            updated.PickedCount.ShouldBe(2);
            (await admin.GetFromJsonAsync<Library>(path, json)).ShouldNotBeNull().CatalogRuleCount.ShouldBe(1);
            using var withoutReview = await admin.PostAsync($"{path}/materialize", null);
            withoutReview.StatusCode.ShouldBe(HttpStatusCode.Conflict);
            var publication = (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{path}/publication/review")).ShouldNotBeNull();
            publication.ProjectedGames.ShouldBe(3);
            publication.PublishedGames.ShouldBe(0);
            using var accepted = await admin.PostAsync($"{path}/materialize?reviewedRevision={publication.Revision}", null);
            var job = (await accepted.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
            await using var worker = host.Services.CreateAsyncScope();
            await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>().RunAsync(job.JobId, "rules", default);
            (await admin.GetFromJsonAsync<LibraryPreviewStats>($"{path}/preview/stats", json)).ShouldNotBeNull().LiveCount.ShouldBe(3);
        }
        var restore = await Edit(new([], [IdCoder.Encode(2)], []));
        await Apply(restore, await Review(restore));
        (await Page()).SkippedCount.ShouldBe(0);
        var skip = await Edit(new([IdCoder.Encode(2)], [], []));
        await Apply(skip, await Review(skip));
        (await Page()).SkippedCount.ShouldBe(1);
        var stop = await Edit(new([], [], [], StopKey: saved.Rules.Single().Key));
        var stopPreview = await Review(stop);
        stopPreview.RemoveCount.ShouldBe(1);
        await Apply(stop, stopPreview);
        (await Page()).Rules.ShouldBeEmpty();
        (await Page("?scope=Picked")).Titles.Items.ShouldContain(t => t.Id == IdCoder.Encode(1));
        var dormant = await Page("?scope=Exceptions");
        dormant.Titles.Items.Single().Selection!.RuleKeys.ShouldBeEmpty();
        var removePick = await Edit(new([], [], [], Release: [IdCoder.Encode(1)]));
        await Apply(removePick, await Review(removePick));
        (await Page("?scope=Selected")).Titles.Items.ShouldNotContain(t => t.Id == IdCoder.Encode(1));
    }
}
