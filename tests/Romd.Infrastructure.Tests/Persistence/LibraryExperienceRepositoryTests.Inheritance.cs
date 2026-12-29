using Microsoft.EntityFrameworkCore;
using Romd.Application.Common.Ids;
using Romd.Domain.Libraries;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Libraries;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class LibraryExperienceRepositoryTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Inheritance_DraftReviewAndPublication_RespectSourceAndLocalOverrides(bool allowMissing)
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        var rules = new LibraryConfiguration
        {
            SourceLibraryId = 1,
            ContentRatingPolicy = new() { MaxMinimumAge = 10 },
            IncludeTitleIds = [3, 4, 5],
            ExcludeTitleIds = [6],
            ShowMissingGames = allowMissing
        };
        await SeedLibraryBranchAsync(rules);
        await using var db = CreateContext();
        var provider = new MaterializationDataProvider(db);
        var evaluator = EvaluationService(db, provider, batchSize: 2);
        var page = (await evaluator.EvaluateAsync(2, rules, "all", null, 0, default)).Value;
        page.MatchingCount.ShouldBe(2);
        page.SavedCount.ShouldBe(2);
        page.Page.Items.Where(i => i.IsEligible).Select(i => DecodeEvaluationId(i.Id)).ShouldBe([2, 3]);
        page.Page.Items.Select(i => i.Reason).ShouldBe(new string?[]
        {
            "ContentRating", null, null, "Untracked", "ContentRating", "ManualExclude", "OutsideSourceLibrary", "Untracked"
        });
        (await evaluator.GetTitleVisibilityAsync(2, 7, default)).Value.Reason.ShouldBe("OutsideSourceLibrary");
        var child = (await new LibraryRepository(db).GetByIdAsync(2)).ShouldNotBeNull();
        var review = await evaluator.ReviewPublicationAsync(2, child.MaterializationRevision, default);
        review.Value.ProjectedGames.ShouldBe(2);
        var candidates = await provider.GetCandidatesAsync(rules);
        candidates.Single(t => t.TitleId == 2).SourceMemberId.ShouldBe(1);
        candidates.Single(t => t.TitleId == 3).SourceMemberId.ShouldBeNull();
        MaterializedLibraryProjectionBuilder.Build(2, candidates, rules).Titles.Select(t => t.TitleId).Order().ShouldBe([2, 3]);

        var picks = rules with { TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly, IncludeTitleIds = [2, 3] };
        var handpicked = await evaluator.EvaluateAsync(2, picks, "all", null, 0, default);
        handpicked.Value.MatchingCount.ShouldBe(1);
        handpicked.Value.RemovedCount.ShouldBe(1);
        handpicked.Value.Page.Items.Single(x => x.Id == IdCoder.Encode(3)).Reason.ShouldBe("OutsideSourceLibrary");
        (await provider.GetCandidatesAsync(picks)).Select(t => t.TitleId).ShouldBe([2]);
        var fromCatalog = await evaluator.EvaluateAsync(2, rules with { SourceLibraryId = null }, "added", null, 0, default);
        fromCatalog.Value.Page.Items.Select(x => DecodeEvaluationId(x.Id)).ShouldBe([7]);
    }

    [Fact]
    public async Task Inheritance_ReviewLoadsOnlySourceAdditionsAndPreviouslyPublishedGames()
    {
        await SeedEvaluationTitlesAsync(1000);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1, IncludeTitleIds = [3] });
        await using var db = CreateContext();
        // Game 2 was removed from the parent and still needs a removal explanation.
        await db.MaterializedLibraryTitles.Where(t => t.LibraryId == 1 && t.TitleId == 2).ExecuteDeleteAsync();
        var child = (await new LibraryRepository(db).GetByIdAsync(2)).ShouldNotBeNull();
        var observed = new ObservedMaterializationCandidates(new MaterializationDataProvider(db));
        var evaluator = EvaluationService(db, observed, batchSize: 2);
        var review = await evaluator.ReviewPublicationAsync(2, child.MaterializationRevision, default);
        review.IsError.ShouldBeFalse();
        // The removal is explained from title metadata. Do not probe its releases.
        observed.ReviewTitleIds.ShouldBe([1, 3, 6]);
        review.Value.RemovedExamples.Single().Id.ShouldBe(IdCoder.Encode(2));
        review.Value.RemovedExamples.Single().Reason.ShouldBe("OutsideSourceLibrary");
    }

    [Fact]
    public async Task Inheritance_SourceValidation_RejectsMissingUnpublishedAndCircularSources()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1 });
        await using var db = CreateContext();
        var repo = new LibraryRepository(db);
        (await repo.CanUseSourceAsync(2, 1, LibrarySourceMode.Published, default)).ShouldBeTrue();
        (await repo.CanUseSourceAsync(1, 1, LibrarySourceMode.Published, default)).ShouldBeFalse();
        (await repo.CanUseSourceAsync(1, 3, LibrarySourceMode.Published, default)).ShouldBeFalse();
        (await repo.CanUseSourceAsync(2, 3, LibrarySourceMode.Published, default)).ShouldBeFalse();
        (await repo.CanUseSourceAsync(2, 99, LibrarySourceMode.Published, default)).ShouldBeFalse();
        (await repo.HasDerivedLibrariesAsync(1, default)).ShouldBeTrue();
        await db.Libraries.Where(l => l.Id == 1).ExecuteUpdateAsync(s => s.SetProperty(l => l.LastMaterializedAt, (DateTimeOffset?)null));
        (await repo.CanUseSourceAsync(null, 1, LibrarySourceMode.Published, default)).ShouldBeFalse();
        var child = (await repo.GetByIdAsync(2)).ShouldNotBeNull();
        var evaluator = EvaluationService(db, new MaterializationDataProvider(db));
        (await evaluator.ReviewPublicationAsync(2, child.MaterializationRevision, default))
            .FirstError.Code.ShouldBe("Libraries.SourceUnavailable");
    }

    [Fact]
    public async Task Inheritance_LinkingAChild_BlocksPublicationOnlyForItsProposedParentUntilCommit()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1 });
        await using var editor = CreateContext();
        await using var worker = CreateContext();
        await using var transaction = await editor.Database.BeginTransactionAsync();
        await new LibraryRepository(editor).LockLibraryGraphAsync(1, default);

        Task<List<int>> AvailableForActivationAsync() => worker.Database.SqlQueryRaw<int>("""
            SELECT "Id" AS "Value" FROM romd."Libraries" ORDER BY "Id" FOR NO KEY UPDATE SKIP LOCKED
            """).ToListAsync();

        (await AvailableForActivationAsync()).ShouldBe([2, 3]);
        await transaction.CommitAsync();
        (await AvailableForActivationAsync()).ShouldBe([1, 2, 3]);
    }

    [Theory]
    [InlineData(LibrarySourceMode.Published)]
    [InlineData(LibrarySourceMode.LiveRules)]
    public async Task Inheritance_ParentSwapsSameCount_ExpiresThroughLiveEdgesOnly(LibrarySourceMode mode)
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1 }, mode);
        await using var db = CreateContext();
        var repo = new LibraryRepository(db);
        var child = (await repo.GetByIdAsync(2)).ShouldNotBeNull();
        var provider = new MaterializationDataProvider(db);
        var evaluator = EvaluationService(db, provider);
        var first = await evaluator.EvaluateAsync(2, child.Configuration, "all", null, 0, default, limit: 1);
        var cursor = first.Value.Page.NextCursor.ShouldNotBeNull();

        async Task PublishAsync(int[] ids)
        {
            var policy = LibraryConfiguration.AllOwnedTitles with
            {
                TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly,
                IncludeTitleIds = ids
            };
            var token = (await repo.GetByIdAsync(1)).ShouldNotBeNull().MaterializationRevision;
            var projection = MaterializedLibraryProjectionBuilder.Build(1, await provider.GetCandidatesAsync(policy), policy);
            await using var transaction = await db.Database.BeginTransactionAsync();
            (await repo.StageMaterializedProjectionsAndActivateAsync(1, projection, ids.Length, token)).ShouldBeTrue();
            await transaction.CommitAsync();
        }

        await PublishAsync([1, 2, 6]);
        (await repo.GetByIdAsync(2)).ShouldNotBeNull().MaterializationRevision.ShouldBe(child.MaterializationRevision);
        await PublishAsync([1, 3, 6]);
        var changed = (await repo.GetByIdAsync(2)).ShouldNotBeNull();
        changed.NeedsMaterialization.ShouldBeTrue();
        changed.MaterializationRevision.ShouldNotBe(child.MaterializationRevision);
        (await repo.GetByIdAsync(3)).ShouldNotBeNull().NeedsMaterialization.ShouldBe(mode == LibrarySourceMode.LiveRules);
        (await db.MaterializedLibraryTitles.Where(t => t.LibraryId == 2).Select(t => t.TitleId).ToArrayAsync()).ShouldBe([2]);
        (await evaluator.ReviewPublicationAsync(2, child.MaterializationRevision, default)).FirstError.Code
            .ShouldBe("Libraries.PublicationReviewExpired");
        (await evaluator.EvaluateAsync(2, child.Configuration, "all", null, 0, default, cursor, 1))
            .FirstError.Code.ShouldBe("Libraries.InvalidCursor");
    }

    [Fact]
    public async Task Inheritance_ShelfOverrides_FollowAdditionsAndPreserveLocalChoicesAcrossLevels()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1, InheritCollections = true });
        await using var db = CreateContext();
        db.Collections.AddRange(Enumerable.Range(1, 5).Select(id => new CollectionEntity
        {
            Id = id,
            Name = $"Shelf {id}",
            CreatedAt = DateTimeOffset.UtcNow
        }));
        await db.SaveChangesAsync();
        var repo = new LibraryExperienceRepository(db);
        await SetAsync(1, [(1, true), (2, false), (3, true)]);
        var copies = await repo.GetAttachmentsAsync(3, default);
        copies.Select(s => DecodeEvaluationId(s.CollectionId)).ShouldBe([1, 2, 3]);
        copies.ShouldAllBe(s => s.IsInherited);
        await SetAsync(2, [(3, false), (1, true), (4, true)]);
        await SetAsync(1, [(2, true), (1, false), (3, true), (5, true)]);
        var child = await repo.GetAttachmentsAsync(2, default);
        child.Select(s => DecodeEvaluationId(s.CollectionId)).ShouldBe([3, 1, 4, 5]);
        child.Select(s => s.IsInherited).ShouldBe([true, true, false, true]);
        child.Select(s => s.IsFeatured).ShouldBe([false, true, true, true]);
        (await repo.GetAttachmentsAsync(3, default)).Select(s => s.CollectionId).ShouldBe(child.Select(s => s.CollectionId));
        await SetAsync(1, [(2, false), (5, true)]);
        (await repo.GetAttachmentsAsync(2, default)).Select(s => DecodeEvaluationId(s.CollectionId)).ShouldBe([4, 5]);
        await SetAsync(2, [(2, true), (5, true), (4, true)]);
        (await repo.GetAttachmentsAsync(2, default)).First().IsInherited.ShouldBeTrue();
        (await repo.GetAttachmentsAsync(1, default)).Select(s => s.IsFeatured).ShouldBe([false, true]);
    }

    private async Task SeedLibraryBranchAsync(LibraryConfiguration childPolicy,
        LibrarySourceMode grandchildMode = LibrarySourceMode.Published)
    {
        await using var db = CreateContext();
        var now = DateTimeOffset.UtcNow;
        await db.Libraries.Where(l => l.Id == 1).ExecuteUpdateAsync(u => u
            .SetProperty(l => l.LastMaterializedAt, now).SetProperty(l => l.MaterializationGeneration, 1));
        foreach (int id in new[] { 2, 3 })
        {
            var config = id == 2 ? childPolicy : new LibraryConfiguration
            {
                SourceLibraryId = 2,
                SourceMode = grandchildMode,
                InheritCollections = true
            };
            var library = LibraryEntity.FromDomain(Library.CreateNew($"Derived {id}", config, now));
            library.Id = id;
            library.NeedsMaterialization = false;
            library.LastMaterializedAt = now;
            db.Libraries.Add(library);
        }
        foreach (var (libraryId, titleId) in new[] { (1, 1), (1, 2), (1, 6), (2, 2) })
        {
            db.MaterializedLibraryTitles.Add(new()
            {
                LibraryId = libraryId,
                TitleId = titleId,
                PlatformId = 1,
                IsVisible = true,
                IsOwned = true,
                Availability = "Playable"
            });
        }
        await db.SaveChangesAsync();
    }
}
