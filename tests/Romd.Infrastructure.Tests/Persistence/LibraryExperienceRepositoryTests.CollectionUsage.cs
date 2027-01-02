using Microsoft.EntityFrameworkCore;
using Romd.Application.Common.Ids;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class LibraryExperienceRepositoryTests
{
    [Fact]
    public async Task CollectionPlacements_OverlappingAccessAndPublishedOnlyShelf_ReturnsOneRowPerLibrary()
    {
        var seed = await SeedAsync();
        await using var context = CreateContext();
        context.LibraryCollectionSources.Add(new() { LibraryId = seed.First, CollectionId = seed.Collection });
        context.Bundles.Add(new BundleEntity
        {
            Name = "Essentials",
            Members = [new() { CollectionId = seed.Collection }],
            Libraries = [
                new() { LibraryId = seed.First },
                new() { LibraryId = seed.Second, SkippedCollectionIds = [seed.Collection] }
            ]
        });
        context.PublishedLibraryShelves.Add(new()
        {
            LibraryId = seed.Second,
            CollectionId = seed.Collection,
            Name = "Earlier name",
            IsFeatured = true
        });
        int title = await context.CollectionItems.Select(x => x.TitleId).FirstAsync();
        context.PublishedLibraryShelfItems.Add(new() { LibraryId = seed.Second, CollectionId = seed.Collection, TitleId = title });
        await context.SaveChangesAsync();

        var repository = new LibraryExperienceRepository(context);
        var page = (await repository.GetCollectionPlacementsPageAsync(seed.Collection, null, 1, default)).Value;
        var first = page.Items.Single();
        first.LibraryId.ShouldBe(IdCoder.Encode(seed.First));
        first.Direct.ShouldBeTrue();
        first.BundleNames.ShouldBe(["Essentials"]);
        first.HasShelf.ShouldBeFalse();
        first.LiveVisibleCount.ShouldBe(1);
        page.HasNextPage.ShouldBeTrue();
        var last = (await repository.GetCollectionPlacementsPageAsync(seed.Collection, page.NextCursor, 1, default)).Value;
        last.HasNextPage.ShouldBeFalse();
        var second = last.Items.Single();
        second.LibraryId.ShouldBe(IdCoder.Encode(seed.Second));
        second.Direct.ShouldBeFalse();
        second.BundleNames.ShouldBeEmpty();
        second.HasShelf.ShouldBeFalse();
        second.PublishedFeatured.ShouldBeTrue();
        second.PublishedShelf.ShouldBeTrue();
        second.PendingChanges.ShouldBeTrue();
        second.LiveVisibleCount.ShouldBe(1);
    }
}
