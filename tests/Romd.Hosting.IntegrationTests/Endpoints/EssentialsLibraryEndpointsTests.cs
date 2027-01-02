using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using NSubstitute;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Ids;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Consumer.Browse;
using Romd.Contracts.Consumer.Collections;
using Romd.Contracts.Consumer.Libraries;
using Romd.Contracts.Consumer.Releases;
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
    private static void ConfigureCurationWorker(IServiceCollection services)
    {
        services.AddRomdWorkerCurationServices().AddRomdJobExecution();
        services.AddRomdNotifications();
        services.AddScoped<JobRunner<MaterializationJob>>();
        services.RemoveAll<IHostedService>();
        services.RemoveAll<IMaterializationJobEnqueuer>();
        services.AddSingleton(Substitute.For<IMaterializationJobEnqueuer>());
    }

    [Fact]
    public async Task Builder_MissingEditIdsAndNullSelectionArrays_ReturnFieldErrors()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        using var admin = factory.CreateClient().WithTestUser(Guid.NewGuid(), "curator@localhost", [RomdRoleType.Admin]);
        var path = $"/api/libraries/{IdCoder.Encode(1)}/configuration/preview";
        using var missing = await admin.PostAsJsonAsync(path, new
        {
            configuration = new { },
            collectionChange = new { collectionId = Shelves[0].PublicId, adding = true }
        });
        missing.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await missing.Content.ReadAsStringAsync()).ShouldContain("collectionChange.titleIds");
        using var invalid = await admin.PostAsJsonAsync(path, new
        {
            configuration = new { libraryInputs = (string[]?)null, excludedCollectionIds = (string[]?)null },
            collectionChange = new { collectionId = Shelves[0].PublicId, titleIds = (string[]?)null, adding = true }
        });
        invalid.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        var errors = await invalid.Content.ReadAsStringAsync();
        errors.ShouldContain("configuration.libraryInputs");
        errors.ShouldContain("configuration.excludedCollectionIds");
        errors.ShouldContain("collectionChange.titleIds");
    }

    [Fact]
    public async Task Builder_UnreviewedJobAcceptedBeforeConversion_CannotPublishTheNewSelection()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var adminId = Guid.NewGuid();
        await SeedAsync(fixture, adminId);
        using var admin = host.CreateClient().WithTestUser(adminId, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var library = await CreateEssentialsAsync(admin, json, false);
        string path = $"/api/libraries/{library.Id}";
        using var accepted = await admin.PostAsync($"{path}/materialize", null);
        var job = (await accepted.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
        var config = library.Configuration.ShouldNotBeNull() with
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            SourceCollectionIds = [Shelves[0].PublicId],
            IncludeTitleIds = []
        };
        using var changed = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(library.Name, config), json);
        changed.EnsureSuccessStatusCode();
        await using var worker = host.Services.CreateAsyncScope();
        await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>().RunAsync(job.JobId, "conversion", default);
        var publication = (await admin.GetFromJsonAsync<LibraryPublicationStatus>($"{path}/publication")).ShouldNotBeNull();
        publication.LatestAttempt.ShouldNotBeNull().Outcome.ShouldBe("InputsChanged");
        (await admin.GetFromJsonAsync<LibraryPreviewStats>($"{path}/preview/stats", json)).ShouldNotBeNull().PublishedAt.ShouldBeNull();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Preview_Essentials_MatchesPublishedAudienceUntilAnotherEdit(bool fromCollections)
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(ConfigureCurationWorker));
        var adminId = Guid.NewGuid();
        var releases = await SeedAsync(fixture, adminId);
        using var admin = host.CreateClient().WithTestUser(adminId, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var library = await CreateEssentialsAsync(admin, json, fromCollections);
        var configuration = library.Configuration.ShouldNotBeNull();
        IdCoder.TryDecode(library.Id, out int libraryId).ShouldBeTrue();
        string path = $"/api/libraries/{library.Id}";
        var issued = await fixture.IssueDeviceAccessTokenAsync("reader", "reader@example.test", "ReaderFixture23!", libraryId);
        using var consumer = fixture.Factory.CreateClient();
        consumer.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", issued.AccessToken);

        var before = await ReadStateAsync(fixture, libraryId, issued.User.Id);
        var stats = (await admin.GetFromJsonAsync<LibraryPreviewStats>($"{path}/preview/stats", json)).ShouldNotBeNull();
        AssertUnpublishedStats(stats);
        foreach (var role in new[] { RomdRoleType.Contributor, RomdRoleType.Manager })
        {
            using var editor = host.CreateClient().WithTestUser(Guid.NewGuid(), roles: [role]);
            using var deniedStats = await editor.GetAsync($"{path}/preview/stats");
            deniedStats.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
            using var deniedPicks = await editor.GetAsync($"{path}/picks");
            deniedPicks.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
            using var deniedGames = await editor.GetAsync($"{path}/titles");
            deniedGames.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
            using var deniedCount = await editor.GetAsync($"{path}/titles/count");
            deniedCount.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
            using var deniedPage = await editor.GetAsync(Preview(path, stats, "Draft"));
            deniedPage.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        }

        await ReadPagesAsync<LibraryPreviewTitle>(admin, $"{path}/preview", 0);
        var draft = await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, stats, "Draft"), 67);
        draft.Select(t => t.Id).ShouldBe(Selection);
        draft.ShouldAllBe(t => t.IsSelected == true && t.IsTracked && t.IsEligible && t.IsOwned && t.IsPlayable && !t.IsPublished);
        draft.Sum(t => t.AttachedCollectionCount).ShouldBe(80);
        foreach (string view in new[] { "Selected", "Playable", "Added" })
        {
            var titles = await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, stats, view), 67);
            titles.Select(t => t.Id).ShouldBe(Selection);
        }
        var overlaps = await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, stats, "Overlap"), 13);
        overlaps.Select(t => t.Id).ShouldBe(new[] { 8, 9, 10, 16, 17, 24, 25, 32, 33, 40, 41, 48, 49 }.Select(IdCoder.Encode));
        var members = new Dictionary<string, IReadOnlyList<LibraryPreviewTitle>>();
        foreach (var shelf in Shelves)
        {
            var titles = await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, stats, "Draft", shelf), 10);
            titles.Select(t => t.Id).ShouldBe(shelf.Titles.Select(IdCoder.Encode));
            members.Add(shelf.PublicId, titles);
        }
        AssertArtwork(members[Shelves[1].PublicId]);
        var review = (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{path}/publication/review")).ShouldNotBeNull();
        review.ObservationId.ShouldBe(stats.ObservationId);
        review.AssignedAccounts.ShouldBe(1);
        review.PublishedGames.ShouldBe(0);
        review.ProjectedGames.ShouldBe(67);
        review.AddedGames.ShouldBe(67);
        review.RemovedGames.ShouldBe(0);
        review.AddedExamples.Count.ShouldBe(6);
        (await ReadStateAsync(fixture, libraryId, issued.User.Id)).ShouldBe(before);
        using var unpublished = await consumer.GetAsync("/api/me/library");
        unpublished.StatusCode.ShouldBe(HttpStatusCode.NotFound);

        using var accepted = await admin.PostAsync($"{path}/materialize?reviewedRevision={review.Revision}", null);
        accepted.StatusCode.ShouldBe(HttpStatusCode.Accepted);
        var job = (await accepted.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
        using var pending = await consumer.GetAsync("/api/me/library");
        pending.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        await using (var worker = host.Services.CreateAsyncScope())
        {
            await worker.ServiceProvider.GetRequiredService<JobRunner<MaterializationJob>>().RunAsync(job.JobId, "essentials", default);
        }
        var publication = (await admin.GetFromJsonAsync<LibraryPublicationStatus>($"{path}/publication")).ShouldNotBeNull();
        publication.LatestAttempt.ShouldNotBeNull().Outcome.ShouldBe("Published");
        await AssertConsumerParityAsync(consumer, draft, members);

        var published = (await admin.GetFromJsonAsync<LibraryPreviewStats>($"{path}/preview/stats", json)).ShouldNotBeNull();
        published.LiveCount.ShouldBe(67);
        published.PublishedAt.ShouldNotBeNull();
        var unchanged = published.Draft.ShouldNotBeNull();
        unchanged.AddedCount.ShouldBe(0);
        unchanged.RemovedCount.ShouldBe(0);
        published.Collections.ShouldAllBe(s => s.DraftCount == 10 && s.LiveCount == 10);
        var live = await ReadPagesAsync<LibraryPreviewTitle>(admin, $"{path}/preview", 67);
        live.Select(t => t.Id).ShouldBe(Selection);
        var games = (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles", json)).ShouldNotBeNull();
        var total = (await admin.GetFromJsonAsync<LibraryBrowseCount>($"{path}/titles/count", json)).ShouldNotBeNull();
        total.Count.ShouldBe(67);
        total.ObservationId.ShouldBe(games.ObservationId);
        games.Titles.Items.Count.ShouldBe(48);
        games.Titles.Items.ShouldAllBe(t => games.ShelvesByTitle[t.Id].Length == t.AttachedCollectionCount);
        var after = Uri.EscapeDataString(games.Titles.NextCursor.ShouldNotBeNull());
        var more = (await admin.GetFromJsonAsync<LibraryBrowsePage>($"{path}/titles?cursor={after}", json)).ShouldNotBeNull();
        more.Titles.NextCursor.ShouldBeNull();
        games.Titles.Items.Concat(more.Titles.Items).Select(t => t.Id).Order().ShouldBe(Selection.Order());
        using var invalid = await admin.GetAsync($"{path}/titles?cursor={after}&order=System");
        invalid.StatusCode.ShouldBe(HttpStatusCode.BadRequest);

        if (fromCollections)
        {
            var swapped = configuration with { IncludeTitleIds = [IdCoder.Encode(68)], ExcludeTitleIds = [IdCoder.Encode(11)] };
            using var saved = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(library.Name, swapped), json);
            saved.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
            (await saved.Content.ReadAsStringAsync()).ShouldContain("Libraries.ReviewRequired");
            await SaveExceptionsAsync(admin, library.Id, swapped.IncludeTitleIds, swapped.ExcludeTitleIds, json);
        }
        else
        {
            await SwapHandpicksAsync(admin, path, json);
        }
        using var stale = await admin.GetAsync(Preview(path, published, "Draft"));
        stale.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var edited = (await admin.GetFromJsonAsync<LibraryPreviewStats>($"{path}/preview/stats", json)).ShouldNotBeNull();
        await AssertUnpublishedSwapAsync(admin, path, edited);
        await AssertLiveAccessAsync(consumer, releases);
    }

    [Fact]
    public async Task Collections_ShelvesAndSources_AreIndependentAndEditsExpireBothReviews()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IMaterializationJobEnqueuer>();
            services.AddSingleton(Substitute.For<IMaterializationJobEnqueuer>());
        }));
        var adminId = Guid.NewGuid();
        await SeedAsync(fixture, adminId);
        using var admin = host.CreateClient().WithTestUser(adminId, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var library = await CreateEssentialsAsync(admin, json, fromCollections: true);
        var config = library.Configuration.ShouldNotBeNull();
        string path = $"/api/libraries/{library.Id}";
        var night = Shelves[1];
        var other = Shelves.Where(s => s != night).ToArray();
        async Task<LibraryDraftHealth> Health() =>
            (await admin.GetFromJsonAsync<LibraryPreviewStats>($"{path}/preview/stats", json)).ShouldNotBeNull().Draft.ShouldNotBeNull();

        using var detach = await ReplaceAttachmentsAsync(admin, path, new SetLibraryAttachmentsRequest(
            other.Select(s => new LibraryAttachmentRequest(s.PublicId, s.Featured)).ToArray()));
        detach.EnsureSuccessStatusCode();
        var noShelf = await Health();
        noShelf.VisibleCount.ShouldBe(67);
        noShelf.UncoveredCount.ShouldBe(5);
        using var remove = await admin.DeleteAsync($"/api/collections/{night.PublicId}");
        remove.StatusCode.ShouldBe(HttpStatusCode.Conflict, await remove.Content.ReadAsStringAsync());

        var proposed = config with { SourceCollectionIds = other.Select(s => s.PublicId).ToArray() };
        using var preview = await admin.PostAsJsonAsync($"{path}/configuration/preview", new LibraryEvaluationRequest(proposed), json);
        var diff = (await preview.Content.ReadFromJsonAsync<LibraryEvaluation>(json)).ShouldNotBeNull();
        diff.MatchingCount.ShouldBe(62);
        diff.RemovedCount.ShouldBe(5);
        diff.Page.Items.Single(t => t.Id == IdCoder.Encode(24)).SourceCollectionIds.Count.ShouldBe(2);
        using var save = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(library.Name, proposed), json);
        save.EnsureSuccessStatusCode();
        (await Health()).VisibleCount.ShouldBe(62);

        // The proposed source is no longer saved. Only its own membership revision
        // can invalidate the continuation when membership changes between pages.
        var proposedPage = new LibraryEvaluationRequest(config, Limit: 2);
        using var first = await admin.PostAsJsonAsync($"{path}/configuration/preview", proposedPage, json);
        var cursor = (await first.Content.ReadFromJsonAsync<LibraryEvaluation>(json)).ShouldNotBeNull().Page.NextCursor;
        cursor.ShouldNotBeNull();
        var before = (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{path}/publication/review", json)).ShouldNotBeNull();
        using var removeProspective = await admin.DeleteAsync($"/api/collections/{night.PublicId}/items/{IdCoder.Encode(11)}?expectedAutomatic=false");
        removeProspective.EnsureSuccessStatusCode();
        var after = (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{path}/publication/review", json)).ShouldNotBeNull();
        after.Revision.ShouldBe(before.Revision);
        using var expired = await admin.PostAsJsonAsync($"{path}/configuration/preview", proposedPage with { Cursor = cursor }, json);
        expired.StatusCode.ShouldBe(HttpStatusCode.BadRequest);

        var childConfig = new LibraryConfiguration { SourceLibraryId = library.Id, SourceMode = LibrarySourceMode.LiveRules };
        using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("Child", childConfig), json);
        created.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        using var independent = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("Second edition", proposed), json);
        var child = (await independent.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        string childPath = $"/api/libraries/{child.Id}";
        var review = (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{childPath}/publication/review", json)).ShouldNotBeNull();
        review.ProjectedGames.ShouldBe(62);
        using var edit = await admin.DeleteAsync($"/api/collections/{Shelves[0].PublicId}/items/{IdCoder.Encode(1)}?expectedAutomatic=false");
        edit.EnsureSuccessStatusCode();
        var current = (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{childPath}/publication/review", json)).ShouldNotBeNull();
        current.Revision.ShouldNotBe(review.Revision);
        current.ProjectedGames.ShouldBe(61);
        using var stale = await admin.PostAsync($"{childPath}/materialize?reviewedRevision={review.Revision}", null);
        stale.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await Health()).VisibleCount.ShouldBe(61);
        using var empty = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(library.Name,
            config with { SourceCollectionIds = [] }), json);
        empty.EnsureSuccessStatusCode();
        (await Health()).VisibleCount.ShouldBe(0);
    }

    [Fact]
    public async Task Builder_ConversionImpactAndIndependentSources_AreReviewedBeforePublication()
    {
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var factory = fixture.CreateAdminHost();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IMaterializationJobEnqueuer>();
            services.AddSingleton(Substitute.For<IMaterializationJobEnqueuer>());
        }));
        var user = Guid.NewGuid();
        await SeedAsync(fixture, user);
        using var admin = host.CreateClient().WithTestUser(user, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var original = await CreateEssentialsAsync(admin, json, false);
        var path = $"/api/libraries/{original.Id}";
        var converted = original.Configuration.ShouldNotBeNull() with
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            SourceCollectionIds = [Shelves[0].PublicId],
            IncludeTitleIds = Selection.Skip(10).ToArray()
        };
        using var mismatch = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(original.Name,
            converted with { IncludeTitleIds = [] }, PreserveHandpicks: true), json);
        mismatch.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        using var save = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(original.Name,
            converted, PreserveHandpicks: true), json);
        save.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await save.Content.ReadAsStringAsync()).ShouldContain("Libraries.ReviewRequired");
        // A list of picks can become a shared lineup, never a silent set of allowances.
        var exact = converted with { IncludeTitleIds = [], SourceCollectionIds = Shelves.Select(s => s.PublicId).ToArray() };
        using var linked = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(original.Name, exact, PreserveHandpicks: true), json);
        linked.StatusCode.ShouldBe(HttpStatusCode.OK, await linked.Content.ReadAsStringAsync());
        var composed = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            SourceCollectionIds = [Shelves[0].PublicId],
            IncludeTitleIds = Selection.Skip(10).ToArray(),
            RequiredCollectionIds = [Shelves[1].PublicId],
            ExcludedCollectionIds = [Shelves[2].PublicId]
        };
        using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("Combined", composed), json);
        var child = (await created.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        string childPath = $"/api/libraries/{child.Id}";
        using var unreviewed = await admin.PostAsync($"{childPath}/materialize", null);
        unreviewed.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        async Task<LibraryPublicationReview> Review() =>
            (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{childPath}/publication/review", json)).ShouldNotBeNull();

        var before = await Review();
        before.ProjectedGames.ShouldBe(8);
        using var impact = await admin.PostAsJsonAsync($"{childPath}/configuration/preview",
            new LibraryEvaluationRequest(composed, "all", CollectionChange: new(Shelves[0].PublicId, [IdCoder.Encode(8)], false)), json);
        var result = (await impact.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<LibraryEvaluation>(json)).ShouldNotBeNull();
        result.RemovedCount.ShouldBe(1);
        (await Review()).Revision.ShouldBe(before.Revision);
        using var cycle = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(original.Name,
            converted with { LibraryInputs = [new(child.Id, LibrarySourceMode.LiveRules)] }), json);
        cycle.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        using var remove = await admin.DeleteAsync($"/api/collections/{Shelves[0].PublicId}/items/{IdCoder.Encode(8)}?expectedAutomatic=false");
        remove.EnsureSuccessStatusCode();
        (await Review()).ProjectedGames.ShouldBe(7);
        using var stale = await admin.PostAsync($"{childPath}/materialize?reviewedRevision={before.Revision}", null);
        stale.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        using var switchRole = await admin.PatchAsJsonAsync(childPath, new UpdateLibraryRequest("Combined", composed with
        {
            RequiredCollectionIds = [Shelves[2].PublicId],
            ExcludedCollectionIds = [Shelves[1].PublicId]
        }), json);
        switchRole.EnsureSuccessStatusCode();
        (await Review()).ProjectedGames.ShouldBe(8);
    }

    private static async Task<HttpResponseMessage> ReplaceAttachmentsAsync(HttpClient admin, string path,
        SetLibraryAttachmentsRequest layout, JsonSerializerOptions? json = null)
    {
        using var setup = await admin.GetAsync($"{path}/setup");
        using var request = new HttpRequestMessage(HttpMethod.Put, $"{path}/attachments")
        {
            Content = JsonContent.Create(layout, options: json)
        };
        request.Headers.IfMatch.Add(setup.EnsureSuccessStatusCode().Headers.ETag.ShouldNotBeNull());
        return await admin.SendAsync(request);
    }

    private static async Task<Library> CreateEssentialsAsync(HttpClient admin, JsonSerializerOptions json, bool fromCollections = false)
    {
        var configuration = new LibraryConfiguration
        {
            TitleSelectionMode = fromCollections ? LibraryTitleSelectionMode.Builder : LibraryTitleSelectionMode.IncludeOnly,
            IncludeTitleIds = fromCollections ? [] : Selection,
            SourceCollectionIds = fromCollections ? Shelves.Select(s => s.PublicId).ToArray() : [],
            ContentRatingPolicy = new ContentRatingPolicy { MaxMinimumAge = 12 }
        };
        using var created = await admin.PostAsJsonAsync("/api/libraries", new CreateLibraryRequest("Essentials", configuration), json);
        created.StatusCode.ShouldBe(HttpStatusCode.Created);
        var library = (await created.Content.ReadFromJsonAsync<Library>(json)).ShouldNotBeNull();
        using var attached = await ReplaceAttachmentsAsync(admin, $"/api/libraries/{library.Id}", new SetLibraryAttachmentsRequest(
            Shelves.Select(s => new LibraryAttachmentRequest(s.PublicId, s.Featured)).ToArray()));
        attached.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        return library;
    }

    private static async Task SwapHandpicksAsync(HttpClient admin, string path, JsonSerializerOptions json)
    {
        string url = $"{path}/picks";
        using var response = await admin.GetAsync(url);
        var available = (await response.Content.ReadFromJsonAsync<LibraryPickPage>(json)).ShouldNotBeNull();
        var tag = response.Headers.ETag.ShouldNotBeNull();
        tag.Tag.ShouldBe($"\"{available.Revision}\"");
        available.PickedCount.ShouldBe(67);
        available.Titles.Items.Single().Id.ShouldBe(IdCoder.Encode(68));
        var picked = (await admin.GetFromJsonAsync<LibraryPickPage>($"{url}?scope=Picked&limit=2", json)).ShouldNotBeNull();
        picked.Titles.Items.Count.ShouldBe(2);
        picked.Titles.Items.ShouldAllBe(t => t.IsPicked && t.IsLive);
        var cursor = Uri.EscapeDataString(picked.Titles.NextCursor.ShouldNotBeNull());
        using var invalid = await admin.GetAsync($"{url}?cursor={cursor}");
        invalid.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        var next = (await admin.GetFromJsonAsync<LibraryPickPage>($"{url}?scope=Picked&cursor={cursor}", json)).ShouldNotBeNull();
        next.Titles.Items.Select(t => t.Id).Intersect(picked.Titles.Items.Select(t => t.Id)).ShouldBeEmpty();

        var delta = new UpdateLibraryPicksRequest([IdCoder.Encode(68)], [IdCoder.Encode(11)]);
        using var missing = await admin.PatchAsJsonAsync(url, delta, json);
        missing.StatusCode.ShouldBe(HttpStatusCode.PreconditionRequired);
        using var duplicate = await SaveAsync(delta with { Remove = delta.Add });
        duplicate.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        using var saved = await SaveAsync(delta);
        saved.StatusCode.ShouldBe(HttpStatusCode.OK);
        var summary = (await saved.Content.ReadFromJsonAsync<LibraryPickSummary>(json)).ShouldNotBeNull();
        summary.PickedCount.ShouldBe(67);
        summary.Revision.ShouldNotBe(available.Revision);
        saved.Headers.ETag.ShouldNotBeNull().Tag.ShouldBe($"\"{summary.Revision}\"");
        using var stale = await SaveAsync(delta);
        stale.StatusCode.ShouldBe(HttpStatusCode.PreconditionFailed);
        var updated = (await admin.GetFromJsonAsync<LibraryPickPage>(url, json)).ShouldNotBeNull();
        updated.Revision.ShouldBe(summary.Revision);
        updated.Titles.Items.Single().Id.ShouldBe(IdCoder.Encode(11));
        updated.Titles.Items.Single().IsLive.ShouldBeTrue();

        async Task<HttpResponseMessage> SaveAsync(UpdateLibraryPicksRequest body)
        {
            using var request = new HttpRequestMessage(HttpMethod.Patch, url) { Content = JsonContent.Create(body, options: json) };
            request.Headers.IfMatch.Add(tag);
            return await admin.SendAsync(request);
        }
    }

    private static void AssertUnpublishedStats(LibraryPreviewStats stats)
    {
        stats.PublishedAt.ShouldBeNull();
        stats.LiveCount.ShouldBeNull();
        var draft = stats.Draft.ShouldNotBeNull();
        draft.SelectedCount.ShouldBe(67);
        draft.VisibleCount.ShouldBe(67);
        draft.PlayableCount.ShouldBe(67);
        draft.HiddenCount.ShouldBe(0);
        draft.UntrackedCount.ShouldBe(0);
        draft.IncompleteCount.ShouldBe(0);
        draft.UncoveredCount.ShouldBe(0);
        draft.OverlapCount.ShouldBe(13);
        draft.AddedCount.ShouldBe(67);
        draft.RemovedCount.ShouldBe(0);
        draft.VisibleFeaturedCount.ShouldBe(5);
        draft.EmptyCollectionCount.ShouldBe(0);
        draft.NewlyVisibleCollectionCount.ShouldBe(8);
        draft.EmptiedCollectionCount.ShouldBe(0);
        draft.HiddenReasons.ShouldBeEmpty();
        stats.Collections.Select(s => s.CollectionId).ShouldBe(Shelves.Select(s => s.PublicId));
        stats.Collections[1].CoverUrl.ShouldBe($"/media/{IdCoder.Encode(17)}");
        stats.Collections[1].Description.ShouldBe(FamilyDescription);
        stats.Collections.Select(s => s.SortOrder).ShouldBe(Enumerable.Range(0, 8));
        stats.Collections.ShouldAllBe(s => s.LiveCount == null && s.DraftCount == 10 && s.TotalCount == 10);
        stats.Collections.Where(s => s.IsFeatured).Select(s => s.Name).ShouldBe(["First Picks", "Family Night", "D", "F", "H"]);
    }

    private static void AssertArtwork(IReadOnlyList<LibraryPreviewTitle> family)
    {
        var first = family[0];
        first.Id.ShouldBe(IdCoder.Encode(17));
        var poster = first.Artwork.Single(a => a.Role == "Poster");
        poster.Url.ShouldBe($"/artwork/{IdCoder.Encode(1)}/card/v1");
        first.CoverUrl.ShouldBe(poster.Url);
        poster.Fit.ShouldBe("Cover");
        (poster.FocalX, poster.FocalY).ShouldBe((35, 60));
        first.Artwork.Where(a => a.Url != null).Select(a => a.Role).Order().ShouldBe(["Backdrop", "Hero", "Logo", "Poster"]);
        var missing = family.Single(t => t.Id == IdCoder.Encode(11));
        missing.CoverUrl.ShouldBeNull();
        missing.Artwork.ShouldAllBe(a => a.Url == null);
    }

    private static async Task AssertConsumerParityAsync(HttpClient consumer, IReadOnlyList<LibraryPreviewTitle> draft,
        IReadOnlyDictionary<string, IReadOnlyList<LibraryPreviewTitle>> members)
    {
        var context = (await consumer.GetFromJsonAsync<LibraryContext>("/api/me/library")).ShouldNotBeNull();
        context.Name.ShouldBe("Essentials");
        context.Counts.OwnedTitleCount.ShouldBe(67);
        context.Counts.AvailableTitleCount.ShouldBe(67);
        context.Counts.CollectionCount.ShouldBe(8);
        context.FeaturedCollections.Select(s => s.Id).ShouldBe(Shelves.Where(s => s.Featured).Select(s => s.PublicId));
        var catalog = await ReadPagesAsync<ConsumerTitleCard>(consumer, "/api/catalog", 67);
        catalog.Select(t => (t.Id, t.Name)).OrderBy(t => t.Id).ShouldBe(draft.Select(t => (t.Id, t.Name)).OrderBy(t => t.Id));
        catalog.Sum(t => t.ReleaseCount).ShouldBe(68);
        catalog.Single(t => t.Id == IdCoder.Encode(1)).ReleaseCount.ShouldBe(2);
        catalog.Where(t => t.Id != IdCoder.Encode(1)).ShouldAllBe(t => t.ReleaseCount == 1);

        var collections = await ReadPagesAsync<ConsumerCollection>(consumer, "/api/collections", 8);
        collections.Select(s => (s.Id, s.Name, s.IsFeatured)).ShouldBe(Shelves.Select(s => (s.PublicId, s.Name, s.Featured)));
        collections.ShouldAllBe(s => s.ItemCount == 10);
        collections[1].Description.ShouldBe(FamilyDescription);
        collections[1].CoverUrl.ShouldBe($"/media/{IdCoder.Encode(17)}");
        foreach (var shelf in collections)
        {
            var titles = await ReadPagesAsync<ConsumerCollectionTitle>(consumer, $"/api/collections/{shelf.Id}/titles", 10);
            var expected = members[shelf.Id];
            // The consumer still exposes primary legacy media in CoverUrl. Admin uses the resolved poster.
            titles.Select(t => (t.Id, t.Name, t.Artwork.Single(a => a.Role == "Poster").Url, t.System.Key)).ShouldBe(
                expected.Select(t => (t.Id, t.Name, t.CoverUrl, t.System.ShouldNotBeNull().Key)));
            if (shelf.Id == Shelves[1].PublicId)
                titles[0].CoverUrl.ShouldBe($"/media/{IdCoder.Encode(17)}");
            titles.Select(t => JsonSerializer.Serialize(t.Artwork)).ShouldBe(expected.Select(t => JsonSerializer.Serialize(t.Artwork)));
        }
    }

    private static async Task AssertUnpublishedSwapAsync(HttpClient admin, string path, LibraryPreviewStats edited)
    {
        edited.LiveCount.ShouldBe(67);
        var draft = edited.Draft.ShouldNotBeNull();
        draft.VisibleCount.ShouldBe(67);
        draft.AddedCount.ShouldBe(1);
        draft.RemovedCount.ShouldBe(1);
        draft.UncoveredCount.ShouldBe(1);
        var family = edited.Collections[1];
        family.LiveCount.ShouldBe(10);
        family.DraftCount.ShouldBe(9);
        foreach (var (view, id) in new[] { ("Added", 68), ("Removed", 11), ("Uncovered", 68) })
        {
            var titles = await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, edited, view), 1);
            titles.Single().Id.ShouldBe(IdCoder.Encode(id));
        }
        var live = await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, edited, "Live"), 67);
        live.Select(t => t.Id).ShouldBe(Selection);
        var review = (await admin.GetFromJsonAsync<LibraryPublicationReview>($"{path}/publication/review")).ShouldNotBeNull();
        review.ObservationId.ShouldBe(edited.ObservationId);
        review.AddedExamples.ShouldHaveSingleItem().Id.ShouldBe(IdCoder.Encode(68));
        review.RemovedExamples.ShouldHaveSingleItem().Id.ShouldBe(IdCoder.Encode(11));
    }

    private static async Task AssertLiveAccessAsync(HttpClient consumer, IReadOnlyDictionary<int, int> releases)
    {
        using var live = await consumer.GetAsync($"/api/titles/{IdCoder.Encode(11)}");
        live.StatusCode.ShouldBe(HttpStatusCode.OK);
        using var draft = await consumer.GetAsync($"/api/titles/{IdCoder.Encode(68)}");
        draft.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        using var denied = await consumer.PostAsync($"/api/releases/{IdCoder.Encode(releases[68])}/manifest", null);
        denied.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        using var allowed = await consumer.PostAsync($"/api/releases/{IdCoder.Encode(releases[11])}/manifest", null);
        allowed.EnsureSuccessStatusCode();
        var manifest = (await allowed.Content.ReadFromJsonAsync<ConsumerReleaseManifest>(
            ConsumerDeliveryEndpointsTests.ConsumerJsonOptions)).ShouldNotBeNull();
        manifest.TitleId.ShouldBe(IdCoder.Encode(11));
        manifest.Items.Count.ShouldBe(2);
        manifest.Items.ShouldAllBe(item => item.IsAvailable && item.ContentGrant != null);
    }

    private static string Preview(string path, LibraryPreviewStats stats, string view, Shelf? shelf = null) =>
        $"{path}/preview?view={view}&observationId={Uri.EscapeDataString(stats.ObservationId)}" +
        (shelf is null ? "" : $"&collectionId={shelf.PublicId}");

    private static async Task<IReadOnlyList<T>> ReadPagesAsync<T>(HttpClient client, string path, int count)
    {
        const int limit = 7;
        var items = new List<T>();
        var cursors = new HashSet<string>(StringComparer.Ordinal);
        string first = QueryHelpers.AddQueryString(path, "limit", limit.ToString(System.Globalization.CultureInfo.InvariantCulture));
        string next = first;
        while (true)
        {
            string json = await client.GetStringAsync(next);
            json.ShouldNotContain(PrivateNote);
            var page = JsonSerializer.Deserialize<Page<T>>(json, ConsumerDeliveryEndpointsTests.ConsumerJsonOptions).ShouldNotBeNull();
            page.Items.Count.ShouldBe(Math.Min(count - items.Count, limit));
            items.AddRange(page.Items);
            page.HasNextPage.ShouldBe(items.Count < count);
            if (!page.HasNextPage)
            {
                page.NextCursor.ShouldBeNull();
                return items;
            }
            string cursor = page.NextCursor.ShouldNotBeNull();
            cursor.ShouldNotBeNullOrWhiteSpace();
            cursors.Add(cursor).ShouldBeTrue();
            next = QueryHelpers.AddQueryString(first, "cursor", cursor);
        }
    }

    private sealed record LibraryState(long Generation, string Configuration, int? Assignment, int Jobs, int Sessions, int Titles, int Releases);

    private static async Task<LibraryState> ReadStateAsync(DeliveryFixture fixture, int libraryId, Guid userId)
    {
        await using var db = fixture.CreateSetupDbContext();
        var library = await db.Libraries.SingleAsync(l => l.Id == libraryId);
        return new LibraryState(library.MaterializationGeneration, library.ConfigurationJson,
            await db.Users.Where(user => user.Id == userId).Select(user => user.LibraryId).SingleAsync(),
            await db.Jobs.CountAsync(), await db.PlaySessions.CountAsync(),
            await db.MaterializedLibraryTitles.CountAsync(), await db.MaterializedLibraryReleases.CountAsync());
    }
}
