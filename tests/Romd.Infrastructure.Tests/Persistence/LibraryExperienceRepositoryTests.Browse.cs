using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Contracts.Management.Libraries;
using Romd.Persistence;
using Romd.Persistence.Libraries;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class LibraryExperienceRepositoryTests
{
    [Fact]
    public async Task BrowseLibrary_FiltersPublishedOwnedBeforePagingAndSharesCountScope()
    {
        await SeedAudienceAsync();
        await using var db = CreateContext();
        await db.Titles.Where(t => t.Id == 2 || t.Id == 6).ExecuteUpdateAsync(u => u.SetProperty(t => t.Genre, "Racing"));
        db.TitleLookupNames.Add(new() { TitleId = 2, Name = "Speed Race", SearchDocument = "speed race" });
        await db.SaveChangesAsync();
        var evaluator = EvaluationService(db, new MaterializationDataProvider(db));
        var snapshots = new EfReadSnapshotTransactionFactory(db);
        var pages = new BrowseLibraryQueryHandler(evaluator, snapshots, NullLogger<BrowseLibraryQueryHandler>.Instance);
        var counts = new CountLibraryTitlesQueryHandler(evaluator, snapshots, NullLogger<CountLibraryTitlesQueryHandler>.Instance);

        await Check(new(1), LibraryBrowseOrder.Name, [1, 2, 5, 8]);
        await Check(new(1), LibraryBrowseOrder.System, [1, 2, 5, 8]);
        await Check(new(1, 40), LibraryBrowseOrder.Shelf, [5, 2, 8]);
        await Check(new(1, Coverage: LibraryCoverage.Multiple), LibraryBrowseOrder.Name, [2]);
        await Check(new(1, Query: "speed ra", SystemId: 1, Genre: "Racing"), LibraryBrowseOrder.Name, [2]);
        await Check(new(1, Genre: "Racing"), LibraryBrowseOrder.Name, [2]);
        await Check(new(1, SystemId: 999), LibraryBrowseOrder.Name, []);
        await db.LibraryCollections.Where(s => s.CollectionId == 30).ExecuteDeleteAsync();
        await db.MaterializedLibraryTitles.Where(t => t.TitleId == 1).ExecuteUpdateAsync(u => u.SetProperty(t => t.IsPlayable, false));
        await Check(new(1, Coverage: LibraryCoverage.Uncovered, Completeness: LibraryCompleteness.Incomplete), LibraryBrowseOrder.Name, []);
        await PublishSeedAsync(db, 1);
        await Check(new(1, Coverage: LibraryCoverage.Uncovered, Completeness: LibraryCompleteness.Incomplete), LibraryBrowseOrder.Name, [1]);
        (await pages.HandleAsync(new(new(1, 50)))).FirstError.Code.ShouldBe("Collections.NotFound");
        (await counts.HandleAsync(new(new(999)))).FirstError.Code.ShouldBe("Libraries.NotFound");

        async Task Check(LibraryBrowseFilters filters, LibraryBrowseOrder order, int[] expected)
        {
            var count = (await counts.HandleAsync(new(filters))).Value;
            count.Count.ShouldBe(expected.Length);
            var ids = new List<int>();
            string? cursor = null;
            do
            {
                var result = (await pages.HandleAsync(new(filters, order, cursor, 1))).Value;
                result.ObservationId.ShouldBe(count.ObservationId);
                result.Titles.Items.Count.ShouldBeLessThanOrEqualTo(1);
                ids.AddRange(result.Titles.Items.Select(t => DecodeEvaluationId(t.Id)));
                cursor = result.Titles.NextCursor;
                ids.Count.ShouldBeLessThanOrEqualTo(expected.Length);
            } while (cursor is not null);
            ids.ShouldBe(expected);
        }
    }

    [Fact]
    public async Task BrowseLibrary_CursorRejectsScopeChangesAndCommittedEditsButSurvivesRollback()
    {
        await SeedAudienceAsync();
        await using var db = CreateContext();
        var evaluator = EvaluationService(db, new MaterializationDataProvider(db));
        var pages = new BrowseLibraryQueryHandler(evaluator, new EfReadSnapshotTransactionFactory(db),
            NullLogger<BrowseLibraryQueryHandler>.Instance);
        var first = new BrowseLibraryQuery(new(1), Limit: 1);
        var next = first with { Cursor = (await pages.HandleAsync(first)).Value.Titles.NextCursor.ShouldNotBeNull() };
        (await pages.HandleAsync(next with { Filters = new(1, 40) })).FirstError.Code.ShouldBe("Pagination.InvalidCursor");
        (await pages.HandleAsync(next with { Order = LibraryBrowseOrder.System })).FirstError.Code.ShouldBe("Pagination.InvalidCursor");
        await using var writer = CreateContext();
        await using (var tx = await writer.Database.BeginTransactionAsync())
        {
            await writer.CollectionItems.Where(i => i.CollectionId == 40).ExecuteDeleteAsync();
            await tx.RollbackAsync();
        }
        (await pages.HandleAsync(next)).IsError.ShouldBeFalse();
        await writer.Titles.Where(t => t.Id < 0).ExecuteUpdateAsync(u => u.SetProperty(t => t.Name, "No match"));
        (await pages.HandleAsync(next)).IsError.ShouldBeFalse();
        await writer.Titles.Where(t => t.Id == 8).ExecuteUpdateAsync(u => u.SetProperty(t => t.Name, "A"));
        (await pages.HandleAsync(next)).FirstError.Code.ShouldBe("Libraries.BrowseExpired");
        var renewed = first with { Cursor = (await pages.HandleAsync(first)).Value.Titles.NextCursor.ShouldNotBeNull() };
        await writer.CollectionItems.Where(i => i.CollectionId == 40 && i.TitleId == 5)
            .ExecuteUpdateAsync(u => u.SetProperty(i => i.SortOrder, 10));
        (await pages.HandleAsync(renewed)).IsError.ShouldBeFalse();
        await PublishSeedAsync(writer, 1);
        (await pages.HandleAsync(renewed)).FirstError.Code.ShouldBe("Libraries.BrowseExpired");

        var ranked = first with { Order = LibraryBrowseOrder.System };
        var bySystem = (await pages.HandleAsync(ranked)).Value;
        await writer.Platforms.Where(p => p.Id == 1).ExecuteUpdateAsync(u => u.SetProperty(p => p.NameOverride, "Zed"));
        (await pages.HandleAsync(ranked with { Cursor = bySystem.Titles.NextCursor })).FirstError.Code.ShouldBe("Libraries.BrowseExpired");

        var racers = new BrowseLibraryQuery(new(1, Genre: "Racing"));
        await writer.Titles.Where(t => t.Id == 2).ExecuteUpdateAsync(u => u.SetProperty(t => t.Genre, "Racing"));
        var before = (await pages.HandleAsync(racers)).Value;
        await writer.Titles.Where(t => t.Id == 2 || t.Id == 8).ExecuteUpdateAsync(u =>
            u.SetProperty(t => t.Genre, t => t.Id == 2 ? "Puzzle" : "Racing"));
        var after = (await pages.HandleAsync(racers)).Value;
        after.Titles.Items.Count.ShouldBe(before.Titles.Items.Count);
        after.ObservationId.ShouldNotBe(before.ObservationId);
    }
}
