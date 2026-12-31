using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Romd.Admin.Application.Curation.Queries.CaptureCatalogGames;
using Romd.Application.Common.Ids;
using Romd.Contracts.Common.Models;
using Romd.Contracts.Management.Libraries;
using Romd.Contracts.Management.Models;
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
    [Fact]
    public async Task CaptureCatalogGames_MatchesCatalogAcrossPagesAndBindsActorScopeAndExactMembership()
    {
        const string path = "/api/game-selections/catalog/preview";
        await using var fixture = await DeliveryFixture.CreateAsync();
        await using var host = fixture.CreateAdminHost();
        var actor = Guid.NewGuid();
        await SeedAsync(fixture, actor);
        using var admin = host.CreateClient().WithTestUser(actor, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        await using var db = fixture.CreateSetupDbContext();
        await db.TrackedTitles.Where(t => t.TitleId == 2).ExecuteDeleteAsync();
        await db.Titles.Where(t => t.Id <= 34).ExecuteUpdateAsync(set => set
            .SetProperty(t => t.Genre, "Racing").SetProperty(t => t.HasLocalPayload, t => t.Id != 3));
        db.TitleLookupNames.Add(new TitleLookupNameEntity { TitleId = 1, Name = "Kart", SearchDocument = "kart" });
        await db.SaveChangesAsync();

        async Task<CatalogGameCapture> Check(CatalogSelectionScope scope, string query, bool canFollow)
        {
            using var response = await admin.PostAsJsonAsync(path, new CaptureCatalogGamesRequest(scope), json);
            response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            var capture = (await response.Content.ReadFromJsonAsync<CatalogGameCapture>(json)).ShouldNotBeNull();
            capture.CanKeepUpdated.ShouldBe(canFollow);
            (capture.Reason is null).ShouldBe(canFollow);
            var ids = new List<string>();
            string? cursor = null;
            do
            {
                var page = (await admin.GetFromJsonAsync<Page<CatalogTitle>>($"/api/catalog?limit=20&{query}" +
                    (cursor is null ? "" : $"&cursor={Uri.EscapeDataString(cursor)}"), json)).ShouldNotBeNull();
                ids.AddRange(page.Items.Select(item => item.Id));
                cursor = page.NextCursor;
            } while (cursor is not null);
            capture.Count.ShouldBe(ids.Count);
            await using var services = host.Services.CreateAsyncScope();
            var service = services.ServiceProvider.GetRequiredService<CatalogCaptureService>();
            var result = await service.CaptureAsync(scope, actor, default);
            result.IsError.ShouldBeFalse();
            result.Value.Capture.ShouldBe(capture);
            result.Value.Ids.Select(IdCoder.Encode).ShouldBe(ids);
            (result.Value.Rule is not null).ShouldBe(canFollow);
            return capture;
        }

        var snes = new CatalogSelectionScope(SystemKey: "snes");
        var original = await Check(snes, "systemKey=snes", true);
        original.Count.ShouldBe(34);
        var racers = await Check(snes with { Genre = "Racing" }, "systemKey=snes&genre=Racing", true);
        racers.Count.ShouldBe(original.Count);
        racers.MatchKey.ShouldNotBe(original.MatchKey);
        (await Check(snes with { Query = "Kart" }, "systemKey=snes&query=Kart", false)).Count.ShouldBe(1);
        (await Check(snes with { LocalFilesOnly = true }, "systemKey=snes&localFilesOnly=true", true)).Count.ShouldBe(33);
        var tracked = snes with { Tracked = "tracked" };
        var first = await Check(tracked, "systemKey=snes&tracked=tracked", false);
        first.Count.ShouldBe(33);
        await Check(tracked with { ReleaseReview = "missing", ReleaseCompleteness = "complete" },
            "systemKey=snes&tracked=tracked&releaseReview=missing&releaseCompleteness=complete", false);
        await Check(snes with { EnrichmentStatus = "Completed", ArtworkStatus = "Poster" },
            "systemKey=snes&enrichmentStatus=Completed&artworkStatus=Poster", false);
        await db.TrackedTitles.Where(t => t.TitleId == 1).ExecuteDeleteAsync();
        var now = fixture.TimeProvider.GetUtcNow();
        db.TrackedTitles.Add(new TrackedTitleEntity { TitleId = 2, CreatedAt = now, UpdatedAt = now });
        await db.SaveChangesAsync();
        var swapped = await Check(tracked, "systemKey=snes&tracked=tracked", false);
        swapped.Count.ShouldBe(first.Count);
        swapped.MatchKey.ShouldNotBe(first.MatchKey);

        using var other = host.CreateClient().WithTestUser(Guid.NewGuid(), "other@localhost", [RomdRoleType.Admin]);
        using var differentActor = await other.PostAsJsonAsync(path, new CaptureCatalogGamesRequest(snes), json);
        (await differentActor.Content.ReadFromJsonAsync<CatalogGameCapture>(json)).ShouldNotBeNull().MatchKey.ShouldNotBe(original.MatchKey);
        using var editor = host.CreateClient().WithTestUser(Guid.NewGuid(), "editor@localhost", [RomdRoleType.Contributor]);
        using var denied = await editor.PostAsJsonAsync(path, new CaptureCatalogGamesRequest(snes), json);
        denied.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        using var rejected = await admin.PostAsJsonAsync(path, new CaptureCatalogGamesRequest(new(
            SystemKey: "unknown-system", Enrichment: ["Settled", "Blocked"], Tracked: "Tracked", ReleaseReview: "invalid")), json);
        using var problem = await ProblemEnvelope.ReadAsync(rejected, 400, "Catalog.InvalidQuery");
        problem.RootElement.GetProperty("errors").EnumerateObject().Select(p => p.Name)
            .ShouldBe(["systemKey", "enrichment", "tracked", "releaseReview"], ignoreOrder: true);
    }
}
