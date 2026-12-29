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

namespace Romd.Hosting.IntegrationTests.Endpoints;

public sealed partial class EssentialsLibraryEndpointsTests
{
    [Fact]
    public async Task Preview_T11LosesEligibilityFilesOrShelf_ExplainsTheExactAffectedGame()
    {
        await using var fixture = await ConsumerDeliveryEndpointsTests.ConsumerDeliveryFixture.CreateAsync();
        var adminId = Guid.NewGuid();
        await SeedAsync(fixture, adminId);
        await using var host = fixture.CreateAdminHost();
        using var admin = host.CreateClient().WithTestUser(adminId, "curator@localhost", [RomdRoleType.Admin]);
        var json = host.Services.GetRequiredService<IOptions<JsonOptions>>().Value.SerializerOptions;
        var library = await CreateEssentialsAsync(admin, json);
        var baseline = library.Configuration.ShouldNotBeNull();
        string path = $"/api/libraries/{library.Id}";
        string t11 = IdCoder.Encode(11);
        var family = Shelves[1];
        await using var db = fixture.CreateSetupDbContext();
        AssertUnpublishedStats(await StatsAsync());

        await WithoutAsync(await db.TrackedTitles.SingleAsync(t => t.TitleId == 11), "Untracked");
        await WithoutAsync(await db.TitleSourceLinks.SingleAsync(l => l.TitleId == 11), "NoLinkedRelease");

        var rating = await db.TitleContentRatings.AsTracking().SingleAsync(r => r.TitleId == 11);
        rating.MinimumAge = 16;
        rating.Code = "PEGI 16";
        await db.SaveChangesAsync();
        var blocked = await HiddenAsync("ContentRating");
        blocked.RatingBoard.ShouldBe("Pegi");
        blocked.RatingAge.ShouldBe(16);
        rating.MinimumAge = 7;
        rating.Code = "PEGI 7";
        await db.SaveChangesAsync();
        var unknown = await WithoutAsync(rating, "UnknownRatingNeedsReview");
        unknown.RatingBoard.ShouldBeNull();
        unknown.RatingAge.ShouldBeNull();

        var game = await db.DatGames.AsTracking().Include(g => g.Roms).SingleAsync(g => g.Id == 11);
        await SaveRulesAsync(baseline with { ExcludedDatIds = [IdCoder.Encode(game.DatFileId)] });
        await HiddenAsync("ExcludedDat");
        await SaveRulesAsync(baseline);

        game.Roms.Count.ShouldBe(2);
        var first = game.Roms[0];
        var second = game.Roms[1];
        var firstId = first.RomFileId;
        var secondId = second.RomFileId;
        first.RomFileId = second.RomFileId = null;
        await db.SaveChangesAsync();
        await HiddenAsync("MissingRom");
        await SaveRulesAsync(baseline with { ShowMissingGames = true });
        await HiddenAsync("MissingRom", eligible: true);
        await SaveRulesAsync(baseline);

        first.RomFileId = firstId;
        await db.SaveChangesAsync();
        var partial = await StatsAsync();
        var incomplete = partial.Draft.ShouldNotBeNull();
        incomplete.SelectedCount.ShouldBe(67);
        incomplete.VisibleCount.ShouldBe(67);
        incomplete.PlayableCount.ShouldBe(66);
        incomplete.IncompleteCount.ShouldBe(1);
        incomplete.HiddenCount.ShouldBe(0);
        partial.Collections[1].DraftCount.ShouldBe(10);
        var affected = (await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, partial, "Incomplete"), 1)).Single();
        affected.Id.ShouldBe(t11);
        affected.IsOwned.ShouldBeTrue();
        affected.IsPlayable.ShouldBeFalse();
        var shelf = await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, partial, "Draft", family), 10);
        shelf.Single(t => t.Id == t11).IsPlayable.ShouldBeFalse();

        second.RomFileId = secondId;
        await db.SaveChangesAsync();
        var membership = await db.CollectionItems.SingleAsync(i => i.CollectionId == family.Id && i.TitleId == 11);
        db.CollectionItems.Remove(membership);
        await db.SaveChangesAsync();
        var detached = await StatsAsync();
        var uncovered = detached.Draft.ShouldNotBeNull();
        uncovered.SelectedCount.ShouldBe(67);
        uncovered.VisibleCount.ShouldBe(67);
        uncovered.PlayableCount.ShouldBe(67);
        uncovered.UncoveredCount.ShouldBe(1);
        detached.Collections[1].TotalCount.ShouldBe(9);
        detached.Collections[1].DraftCount.ShouldBe(9);
        var orphan = (await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, detached, "Uncovered"), 1)).Single();
        orphan.Id.ShouldBe(t11);
        orphan.AttachedCollectionCount.ShouldBe(0);
        db.CollectionItems.Add(membership);
        await db.SaveChangesAsync();
        AssertUnpublishedStats(await StatsAsync());

        async Task<LibraryPreviewStats> StatsAsync() =>
            (await admin.GetFromJsonAsync<LibraryPreviewStats>($"{path}/preview/stats", json)).ShouldNotBeNull();

        async Task SaveRulesAsync(LibraryConfiguration configuration)
        {
            using var saved = await admin.PatchAsJsonAsync(path, new UpdateLibraryRequest(library.Name, configuration), json);
            saved.EnsureSuccessStatusCode();
        }

        async Task<LibraryTitleVisibility> WithoutAsync<T>(T row, string reason) where T : class
        {
            db.Remove(row);
            await db.SaveChangesAsync();
            var visibility = await HiddenAsync(reason);
            db.Add(row);
            await db.SaveChangesAsync();
            return visibility;
        }

        async Task<LibraryTitleVisibility> HiddenAsync(string reason, bool eligible = false)
        {
            var stats = await StatsAsync();
            var health = stats.Draft.ShouldNotBeNull();
            health.SelectedCount.ShouldBe(67);
            health.VisibleCount.ShouldBe(66);
            health.PlayableCount.ShouldBe(66);
            health.HiddenCount.ShouldBe(1);
            health.HiddenReasons.ShouldHaveSingleItem().ShouldBe(new LibraryEvaluationReason(reason, 1));
            health.UntrackedCount.ShouldBe(reason == "Untracked" ? 1 : 0);
            stats.Collections[1].TotalCount.ShouldBe(10);
            stats.Collections[1].DraftCount.ShouldBe(9);
            var hidden = (await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, stats, "Hidden") + $"&reason={reason}", 1)).Single();
            hidden.Id.ShouldBe(t11);
            hidden.IsSelected.ShouldBe(true);
            hidden.IsEligible.ShouldBe(eligible);
            hidden.IsOwned.ShouldBeFalse();
            hidden.Reason.ShouldBe(reason);
            var onShelf = await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, stats, "HiddenOnShelf", family), 1);
            onShelf.Single().Id.ShouldBe(t11);
            if (reason == "Untracked")
            {
                var untracked = await ReadPagesAsync<LibraryPreviewTitle>(admin, Preview(path, stats, "Untracked"), 1);
                untracked.Single().Id.ShouldBe(t11);
            }
            var detail = (await admin.GetFromJsonAsync<LibraryTitleVisibility>($"{path}/titles/{t11}/visibility")).ShouldNotBeNull();
            detail.Reason.ShouldBe(reason);
            detail.IsEligible.ShouldBe(eligible);
            detail.IsOwned.ShouldBeFalse();
            return detail;
        }
    }
}
