using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Identity;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure.Jobs;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;
using static Romd.Hosting.IntegrationTests.Endpoints.EssentialsCatalog;
using DeliveryFixture = Romd.Hosting.IntegrationTests.Endpoints.ConsumerDeliveryEndpointsTests.ConsumerDeliveryFixture;
using JobReference = Romd.Contracts.Management.Models.JobReference;

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed partial class EssentialsLibraryEndpointsTests
{
    private static async Task SaveExceptionsAsync(HttpClient admin, string libraryId, IReadOnlyList<string> allowed,
        IReadOnlyList<string> excluded, JsonSerializerOptions json, IReadOnlyList<string>? remove = null)
    {
        var page = (await admin.GetFromJsonAsync<LibraryPickPage>($"/api/libraries/{libraryId}/picks", json)).ShouldNotBeNull();
        var edit = new GameSelection(GameSelectionTarget.Library, libraryId, page.Revision, [], allowed, remove ?? [], [],
            new GameRuleEdit([], [], [], Exclude: excluded));
        using var response = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(edit, true), json);
        var review = (await response.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        using var saved = await admin.PostAsJsonAsync(ApplySelection, new ApplyGameSelectionRequest(edit, review.ReviewKey.ShouldNotBeNull()), json);
        saved.StatusCode.ShouldBe(HttpStatusCode.OK, await saved.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task LibraryExceptions_RequireNamedGamesAndFreshReviewBeforePublication()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        await using var db = fixture.CreateSetupDbContext();
        await db.TrackedTitles.Where(t => t.TitleId == 68).ExecuteDeleteAsync();
        await db.Titles.Where(t => t.Id == 1).ExecuteUpdateAsync(set => set.SetProperty(t => t.Genre, "racing"));
        await db.Titles.Where(t => t.Id == 2 || t.Id == 68).ExecuteUpdateAsync(set => set.SetProperty(t => t.Genre, "Action"));
        var setup = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            IncludeAllTitles = true,
            AllowedSystemKeys = ["snes"],
            AllowedGenres = ["Racing"],
            ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 7 }
        };
        using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("Family", setup), json);
        var library = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        IdCoder.TryDecode(library.Id, out int libraryId).ShouldBeTrue();
        string path = $"/api/libraries/{library.Id}", title = IdCoder.Encode(68);
        var reader = await fixture.IssueDeviceAccessTokenAsync("reader", "reader@example.test", "ReaderFixture23!", libraryId);
        using var consumer = fixture.Factory.CreateClient();
        consumer.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", reader.AccessToken);

        async Task<LibraryPickPage> Picks() =>
            (await admin.GetFromJsonAsync<LibraryPickPage>($"{path}/picks", json)).ShouldNotBeNull();
        async Task<LibraryPublicationReview> Review() =>
            (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{path}/publication/review", json)).ShouldNotBeNull();
        async Task<JobReference> Queue(LibraryPublicationReview review)
        {
            var confirmation = review.ExceptionReviewId is null ? "" : $"&exceptionReviewId={review.ExceptionReviewId}";
            using var accepted = await admin.PostAsync($"{path}/materialize?reviewedRevision={review.Revision}{confirmation}", null);
            accepted.StatusCode.ShouldBe(HttpStatusCode.Accepted, await accepted.Content.ReadAsStringAsync());
            return (await accepted.Content.ReadFromJsonAsync<JobReference>(json)).ShouldNotBeNull();
        }
        async Task Run(JobReference job, string expected)
        {
            await using var worker = host.Services.CreateAsyncScope();
            await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>().RunAsync(job.JobId, "exceptions", default);
            var status = (await admin.GetFromJsonAsync<LibraryPublicationStatus>($"{path}/publication", json)).ShouldNotBeNull();
            status.LatestAttempt.ShouldNotBeNull().Outcome.ShouldBe(expected);
        }

        var page = await Picks();
        var add = new GameSelection(GameSelectionTarget.Library, library.Id, page.Revision, [], [title], [], []);
        var all = add with { Add = [], Filters = [new(page.MatchKey, null, null, null, false)] };
        using var rejected = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(all, true), json);
        rejected.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        var catalog = new CatalogSelection(GameSelectionTarget.Library, [], [], library.Id, new(Tracked: "all"), page.MatchKey);
        using var broad = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(null, true, Catalog: catalog), json);
        broad.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        using var preview = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(add, true), json);
        var selection = (await preview.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        var crossing = selection.Audiences.Single().Exceptions.Single();
        crossing.MinimumAge.ShouldBe(12);
        crossing.MaximumAge.ShouldBe(7);
        crossing.Reasons.ShouldBe(["Untracked", "SystemScope", "ContentRating", "Genre"]);
        using var saved = await admin.PostAsJsonAsync(ApplySelection,
            new ApplyGameSelectionRequest(add, selection.ReviewKey.ShouldNotBeNull()), json);
        saved.StatusCode.ShouldBe(HttpStatusCode.OK, await saved.Content.ReadAsStringAsync());
        var visibility = (await admin.GetFromJsonAsync<LibraryTitleVisibility>($"{path}/titles/{title}/visibility", json)).ShouldNotBeNull();
        visibility.IsOwned.ShouldBeTrue();
        visibility.IsPublished.ShouldBeFalse();
        visibility.Reason.ShouldBeNull();
        visibility.Exception.ShouldNotBeNull().Reasons.ShouldBe(crossing.Reasons);
        var allowances = (await admin.GetFromJsonAsync<LibraryPickPage>($"{path}/picks?scope=Exceptions", json)).ShouldNotBeNull();
        // SNES has 34 titles, including a case-insensitive genre match, one blocked genre
        // and titles with unknown genres. One off-system exception brings the total back to 34.
        allowances.Summary.ShouldNotBeNull().SelectedCount.ShouldBe(34);
        var provenance = allowances.Titles.Items.Single().Selection.ShouldNotBeNull();
        provenance.FromAllTitles.ShouldBeTrue();
        provenance.Limits.ShouldBe(crossing.Reasons);
        var lineup = (await admin.GetFromJsonAsync<LibraryPickPage>($"{path}/picks?scope=Selected&limit=1", json)).ShouldNotBeNull();
        lineup.MatchCount.ShouldBe(34);
        lineup.Titles.Items.Single().Id.ShouldBe(title);
        lineup.Titles.HasNextPage.ShouldBeTrue();

        var initial = await Review();
        initial.ProjectedGames.ShouldBe(34);
        initial.Exceptions.Single().Id.ShouldBe(title);
        initial.ExceptionReviewId.ShouldNotBeNull();
        using var missing = await admin.PostAsync($"{path}/materialize?reviewedRevision={initial.Revision}", null);
        missing.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        await Run(await Queue(initial), "Published");
        using var accessible = await consumer.GetAsync($"/api/titles/{title}");
        accessible.StatusCode.ShouldBe(HttpStatusCode.OK);
        (await db.TrackedTitles.AnyAsync(t => t.TitleId == 68)).ShouldBeFalse();
        var unchanged = await Review();
        unchanged.ExceptionReviewId.ShouldBeNull();
        unchanged.Exceptions.ShouldBeEmpty();

        // A stricter rating on an initially out-of-system allowance invalidates even an accepted job.
        var queued = await Queue(unchanged);
        await db.TitleContentRatings.Where(t => t.TitleId == 68)
            .ExecuteUpdateAsync(set => set.SetProperty(t => t.MinimumAge, 16).SetProperty(t => t.Code, "PEGI 16"));
        await new LibraryRepository(db).FlagForRematerializationByPlatformAsync(2);
        await Run(queued, "InputsChanged");
        var stricter = await Review();
        stricter.Revision.ShouldNotBe(unchanged.Revision);
        stricter.AddedGames.ShouldBe(0);
        stricter.Exceptions.Single().MinimumAge.ShouldBe(16);
        using var stale = await admin.PostAsync(
            $"{path}/materialize?reviewedRevision={stricter.Revision}&exceptionReviewId={initial.ExceptionReviewId}", null);
        stale.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        await Run(await Queue(stricter), "Published");

        await db.TitleContentRatings.Where(t => t.TitleId == 68).ExecuteDeleteAsync();
        await new LibraryRepository(db).FlagForRematerializationByPlatformAsync(2);
        var unrated = await Review();
        unrated.Exceptions.Single().Reasons.ShouldContain("UnknownRatingNeedsReview");
        var release = add with { Revision = (await Picks()).Revision, Add = [], Remove = [title] };
        using var removing = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(release, true), json);
        var removed = (await removing.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        removed.Audiences.Single().DraftLosses.ShouldBe(1);
        using var reverted = await admin.PostAsJsonAsync(ApplySelection,
            new ApplyGameSelectionRequest(release, removed.ReviewKey.ShouldNotBeNull()), json);
        reverted.EnsureSuccessStatusCode();
        var narrowed = await Review();
        narrowed.Exceptions.ShouldBeEmpty();
        narrowed.RemovedGames.ShouldBe(1);
        await Run(await Queue(narrowed), "Published");
        using var denied = await consumer.GetAsync($"/api/titles/{title}");
        denied.StatusCode.ShouldBe(HttpStatusCode.NotFound);

        await db.TitleContentRatings.Where(t => t.TitleId == 67).ExecuteUpdateAsync(set =>
            set.SetProperty(t => t.Designation, (int)RatingDesignation.RefusedClassification).SetProperty(t => t.MinimumAge, (int?)null));
        var refused = add with { Revision = (await Picks()).Revision, Add = [IdCoder.Encode(67)] };
        using var refusal = await admin.PostAsJsonAsync(PreviewSelection, new PreviewGameSelectionRequest(refused, true), json);
        var blocked = (await refusal.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<GameSelectionPreview>(json)).ShouldNotBeNull();
        blocked.Audiences.Single().Outcomes.Single().Reason.ShouldBe("RefusedClassification");
        using var disallowed = await admin.PostAsJsonAsync(ApplySelection,
            new ApplyGameSelectionRequest(refused, blocked.ReviewKey.ShouldNotBeNull()), json);
        disallowed.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await Picks()).PickedCount.ShouldBe(0);
    }
}
