using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Libraries;
using Romd.Infrastructure.Libraries;
using Romd.Infrastructure.Realtime;
using Romd.Persistence;
using Romd.PostgreSql.TestSupport;
using LibraryPreviewStatsView = Romd.Contracts.Management.Libraries.LibraryPreviewStatsView;
using Romd.Domain.Libraries;
using Romd.Persistence.Libraries;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;
using LibraryPreviewView = Romd.Contracts.Management.Libraries.LibraryPreviewView;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class LibraryExperienceRepositoryTests
{
    [Fact]
    public async Task Builder_MergeDoesNotWaitForEditorWhileItMayHoldLibraryRows()
    {
        await using var editor = CreateContext();
        await using var merge = CreateContext();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        await using var edit = await editor.Database.BeginTransactionAsync(deadline.Token);
        await new LibraryRepository(editor).LockLibraryGraphAsync(null, deadline.Token);
        await using var tx = await merge.Database.BeginTransactionAsync(deadline.Token);
        var tracking = new TrackedTitleRepository(merge, TimeProvider.System);
        var error = await Record.ExceptionAsync(() => tracking.ConsolidateAsync(1, 2, deadline.Token));
        PostgreSqlTransactionConflicts.Classify(error).ShouldBe(TransactionConflict.LockTimeout, error?.ToString());
    }

    [Fact]
    public async Task Builder_TrackingLocksDraftBeforeConcurrentCollectionAddition()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await using var db = CreateContext();
        db.Collections.Add(new() { Id = 4, Name = "Growing", CreatedAt = DateTimeOffset.UtcNow });
        await db.SaveChangesAsync();
        await SeedLibraryBranchAsync(new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            SourceCollectionIds = [4]
        });
        await using var editor = CreateContext();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var tracking = await db.Database.BeginTransactionAsync(deadline.Token);
        (await new TrackedTitleRepository(db, TimeProvider.System).UntrackAsync(3, deadline.Token)).ShouldBeTrue();
        editor.CollectionItems.Add(new() { CollectionId = 4, TitleId = 3, AddedAt = DateTimeOffset.UtcNow });
        var (pending, waited) = await database.StartWaitingForALockAsync(editor, ct => editor.SaveChangesAsync(ct), deadline.Token);
        await tracking.CommitAsync(deadline.Token);
        (await pending).ShouldBe(1);
        waited.ShouldBeTrue();
    }

    [Fact]
    public async Task Builder_TrackingChangeOutsideOldScope_HoldsConfigurationWriterUntilCommit()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await SeedLibraryBranchAsync(new LibraryConfiguration { TitleSelectionMode = LibraryTitleSelectionMode.Builder });
        await using var db = CreateContext();
        await using var editor = CreateContext();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var tracking = await db.Database.BeginTransactionAsync(deadline.Token);
        await new TrackedTitleRepository(db, TimeProvider.System).UntrackAsync(3, deadline.Token);
        await using var edit = await editor.Database.BeginTransactionAsync(deadline.Token);
        var repo = new LibraryRepository(editor);
        var (pending, waited) = await database.StartWaitingForALockAsync(editor, async ct =>
        {
            await repo.LockLibraryGraphAsync(null, ct);
            return await editor.TrackedTitles.AnyAsync(t => t.TitleId == 3, ct);
        }, deadline.Token);
        await tracking.CommitAsync(deadline.Token);
        (await pending).ShouldBeFalse();
        waited.ShouldBeTrue();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Builder_MovingParentBetweenLimitAndRequiredInput_PreservesMembership(bool reverse)
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        var limit = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            IncludeMatchingGames = true,
            SourceLibraryId = 1
        };
        var required = limit with
        {
            SourceLibraryId = null,
            LibraryInputs = [new(1, LibrarySourceMode.Published, LibraryInputRole.Require)]
        };
        await SeedLibraryBranchAsync(reverse ? required : limit);
        await using var db = CreateContext();
        var evaluator = EvaluationService(db, new MaterializationDataProvider(db), batchSize: 2);
        var result = (await evaluator.EvaluateAsync(2, reverse ? limit : required, "all", null, 0, default)).Value;
        result.SavedCount.ShouldBeGreaterThan(0);
        result.AddedCount.ShouldBe(0);
        result.RemovedCount.ShouldBe(0);
    }

    [Fact]
    public async Task Builder_LiveSubtractionNeedsOwnershipAndHonorsPublishedAndLiveVersionsOfOneInput()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        var policy = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            ShowMissingGames = true,
            LibraryInputs = [
                new(1, LibrarySourceMode.Published, LibraryInputRole.Include),
                new(1, LibrarySourceMode.LiveRules, LibraryInputRole.Exclude)
            ],
            IncludeTitleIds = [3]
        };
        await SeedLibraryBranchAsync(policy, LibrarySourceMode.LiveRules);
        await using var db = CreateContext();
        // Title 3 has two provider assertions (games 5 and 6). Neither has an owned file.
        await db.DatRoms.Where(r => r.DatGameId == 5 || r.DatGameId == 6).ExecuteUpdateAsync(u => u.SetProperty(r => r.RomFileId, (int?)null));
        var provider = new MaterializationDataProvider(db);
        var evaluator = EvaluationService(db, provider, batchSize: 2);
        var result = (await evaluator.EvaluateAsync(2, policy, "all", null, 0, default)).Value;
        var candidates = (await provider.GetSourceCandidatesAsync(2, policy, default)).ShouldNotBeNull();
        var projection = MaterializedLibraryProjectionBuilder.Build(2, candidates, policy);
        var actual = result.Page.Items.Where(i => i.IsEligible).Select(i => DecodeEvaluationId(i.Id)).Order().ToArray();
        actual.ShouldContain(3);
        actual.ShouldNotContain(6);
        projection.Titles.Select(t => t.TitleId).Order().ShouldBe(actual);
        result.SavedCount.ShouldBe(actual.Length);
        result.AddedCount.ShouldBe(0);
        result.RemovedCount.ShouldBe(0);

        var repo = new LibraryRepository(db);
        var token = (await repo.GetByIdAsync(3)).ShouldNotBeNull().MaterializationRevision;
        (await repo.CanUseSourceAsync(1, 3, LibrarySourceMode.Published, default)).ShouldBeFalse();
        await EditAncestorAsync(new LibraryConfiguration { ExcludeTitleIds = [6] });
        (await repo.GetByIdAsync(3)).ShouldNotBeNull().MaterializationRevision.ShouldNotBe(token);
        var next = (await evaluator.EvaluateAsync(2, policy, "matching", null, 0, default)).Value;
        next.Page.Items.Select(i => DecodeEvaluationId(i.Id)).ShouldContain(6);
    }

    [Fact]
    public async Task LiveRules_ChangingOnlyMode_ComparesSavedMembershipAndChecksParentOwnership()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        var published = new LibraryConfiguration { SourceLibraryId = 1, ShowMissingGames = true };
        await SeedLibraryBranchAsync(published);
        await using var db = CreateContext();
        await db.DatRoms.Where(r => r.DatGameId == 3).ExecuteUpdateAsync(u => u.SetProperty(r => r.RomFileId, (int?)null));
        var provider = new MaterializationDataProvider(db);
        var evaluator = EvaluationService(db, provider, batchSize: 2);
        var live = published with { SourceMode = LibrarySourceMode.LiveRules };
        var result = (await evaluator.EvaluateAsync(2, live, "all", null, 0, default)).Value;
        result.SavedCount.ShouldBe(3);
        result.AddedCount.ShouldBe(2);
        result.RemovedCount.ShouldBe(2);
        result.Page.Items.Where(i => i.IsEligible).Select(i => DecodeEvaluationId(i.Id)).ShouldBe([3, 6, 7]);
        var candidates = await provider.GetCandidatesAsync(live);
        MaterializedLibraryProjectionBuilder.Build(2, candidates, live).Titles.Select(t => t.TitleId).Order().ShouldBe([3, 6, 7]);
    }

    [Theory]
    [InlineData(LibrarySourceMode.Published)]
    [InlineData(LibrarySourceMode.LiveRules)]
    public async Task LiveRules_UnpublishedParent_ExpiresReviewsAndActivationOnlyAlongLiveBranches(LibrarySourceMode mode)
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        var policy = new LibraryConfiguration { SourceLibraryId = 1, SourceMode = LibrarySourceMode.LiveRules };
        await SeedLibraryBranchAsync(policy, mode);
        await using var db = CreateContext();
        await db.Libraries.Where(l => l.Id == 1).ExecuteUpdateAsync(u => u.SetProperty(l => l.LastMaterializedAt, (DateTimeOffset?)null));
        await db.MaterializedLibraryTitles.Where(t => t.LibraryId == 1).ExecuteDeleteAsync();
        var repo = new LibraryRepository(db);
        (await repo.CanUseSourceAsync(2, 1, LibrarySourceMode.LiveRules, default)).ShouldBeTrue();
        (await repo.CanUseSourceAsync(2, 1, LibrarySourceMode.Published, default)).ShouldBeFalse();
        var provider = new MaterializationDataProvider(db);
        var evaluator = EvaluationService(db, provider, batchSize: 2);
        var child = (await repo.GetByIdAsync(2)).ShouldNotBeNull();
        var grandchild = (await repo.GetByIdAsync(3)).ShouldNotBeNull();
        var stats = (await AudienceStats(db, evaluator).HandleAsync(new(2))).Value;
        stats.LiveCount.ShouldBe(1);
        stats.Draft.ShouldNotBeNull().VisibleCount.ShouldBe(4);
        var pages = AudiencePages(db, evaluator);
        var draft = await pages.HandleAsync(new(2, null, View: LibraryPreviewView.Draft, ObservationId: stats.ObservationId));
        draft.Value.Items.Count.ShouldBe(4);
        (await evaluator.GetTitleVisibilityAsync(2, 7, default)).Value.Reason.ShouldBeNull();
        (await evaluator.ReviewPublicationAsync(2, child.MaterializationRevision, default)).Value.ProjectedGames.ShouldBe(4);
        (await provider.GetSourceCandidatesAsync(2, policy with { SourceMode = LibrarySourceMode.Published }, default)).ShouldBeNull();
        var candidates = (await provider.GetSourceCandidatesAsync(2, policy, default)).ShouldNotBeNull();
        var projection = MaterializedLibraryProjectionBuilder.Build(2, candidates, policy);
        projection.Titles.Select(t => t.TitleId).Order().ShouldBe([2, 3, 6, 7]);

        await EditAncestorAsync(new LibraryConfiguration { ExcludeTitleIds = [7] });

        (await repo.GetByIdAsync(2)).ShouldNotBeNull().MaterializationRevision.ShouldNotBe(child.MaterializationRevision);
        var current = (await repo.GetByIdAsync(3)).ShouldNotBeNull();
        (current.MaterializationRevision != grandchild.MaterializationRevision).ShouldBe(mode == LibrarySourceMode.LiveRules);
        (await pages.HandleAsync(new(2, null, View: LibraryPreviewView.Draft, ObservationId: stats.ObservationId)))
            .FirstError.Code.ShouldBe("Libraries.PreviewExpired");
        (await evaluator.GetTitleVisibilityAsync(2, 7, default)).Value.Reason.ShouldBe("OutsideSourceLibrary");
        await using var tx = await db.Database.BeginTransactionAsync();
        (await repo.FlagReviewedPublicationAsync(2, child.MaterializationRevision, default)).ShouldBeFalse();
        (await repo.StageMaterializedProjectionsAndActivateAsync(2, projection, 4, child.MaterializationRevision)).ShouldBeFalse();
        (await db.MaterializedLibraryTitles.Where(t => t.LibraryId == 2).Select(t => t.TitleId).ToArrayAsync()).ShouldBe([2]);
    }

    [Fact]
    public async Task LiveRules_MixedChain_UsesPublishedBoundaryAndAppliesAdditionsAtEachLevel()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1, IncludeTitleIds = [3] }, LibrarySourceMode.LiveRules);
        await using var db = CreateContext();
        var provider = new MaterializationDataProvider(db);
        var evaluator = EvaluationService(db, provider, batchSize: 2);
        var rules = new LibraryConfiguration { SourceLibraryId = 2, SourceMode = LibrarySourceMode.LiveRules, IncludeTitleIds = [7] };
        var picks = rules with { TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly, IncludeTitleIds = [1, 3, 7] };
        var comparison = (await evaluator.EvaluateAsync(3, picks, "all", null, 0, default)).Value;
        comparison.Page.Items.Where(i => i.IsEligible).Select(i => DecodeEvaluationId(i.Id)).ShouldBe([1, 3]);
        var projection = MaterializedLibraryProjectionBuilder.Build(3, await provider.GetCandidatesAsync(rules), rules);
        projection.Titles.Select(t => t.TitleId).Order().ShouldBe([1, 2, 3, 6, 7]);
        await EditAncestorAsync(new LibraryConfiguration { ExcludeTitleIds = [2] });
        (await new LibraryRepository(db).GetByIdAsync(3)).ShouldNotBeNull().NeedsMaterialization.ShouldBeFalse();
        (await AudienceStats(db, evaluator).HandleAsync(new(3))).Value.Draft.ShouldNotBeNull().VisibleCount.ShouldBe(4);
    }

    [Fact]
    public async Task LiveRules_TrackingChangeExpiresChildThatLocallyAllowsUntrackedTitles()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1, SourceMode = LibrarySourceMode.LiveRules, IncludeUntrackedTitles = true });
        await EditAncestorAsync(new LibraryConfiguration());
        await using var db = CreateContext();
        var repo = new LibraryRepository(db);
        var child = (await repo.GetByIdAsync(2)).ShouldNotBeNull();
        (await new TrackedTitleRepository(db, TimeProvider.System).UntrackAsync(2)).ShouldBeTrue();
        (await repo.GetByIdAsync(2)).ShouldNotBeNull().MaterializationRevision.ShouldNotBe(child.MaterializationRevision);
    }

    [Fact]
    public async Task LiveRules_BroadSource_OnlyProbesHandpicksAndKeepsLocalRatingReason()
    {
        await SeedEvaluationTitlesAsync(1000);
        await SeedDuplicateEvaluationSourcesAsync(8);
        var policy = new LibraryConfiguration
        {
            SourceLibraryId = 1,
            SourceMode = LibrarySourceMode.LiveRules,
            TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly,
            IncludeTitleIds = [1, 2],
            ContentRatingPolicy = new() { MaxMinimumAge = 10 }
        };
        await SeedLibraryBranchAsync(policy);
        await EditAncestorAsync(LibraryConfiguration.AllOwnedTitles);
        await using var db = CreateContext();
        var observed = new ObservedMaterializationCandidates(new MaterializationDataProvider(db));
        var evaluator = EvaluationService(db, observed, batchSize: 100);
        var page = (await evaluator.EvaluateAsync(2, policy, "all", null, 0, default)).Value;
        page.Page.Items[0].Reason.ShouldBe("ContentRating");
        page.MatchingCount.ShouldBe(1);
        observed.ReviewTitleIds.ShouldBe([1, 2]);
    }

    [Fact]
    public async Task LiveRules_UnsavedChangeOfMode_BindsCursorToTheProposedAncestor()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        var policy = new LibraryConfiguration { SourceLibraryId = 1 };
        await SeedLibraryBranchAsync(policy);
        await using var db = CreateContext();
        var evaluator = EvaluationService(db, new MaterializationDataProvider(db));
        var proposed = policy with { SourceMode = LibrarySourceMode.LiveRules };
        var first = await evaluator.EvaluateAsync(2, proposed, "all", null, 0, default, limit: 1);
        var cursor = first.Value.Page.NextCursor.ShouldNotBeNull();
        await EditAncestorAsync(new LibraryConfiguration { ExcludeTitleIds = [7] });
        (await new LibraryRepository(db).GetByIdAsync(2)).ShouldNotBeNull().NeedsMaterialization.ShouldBeFalse();
        (await evaluator.EvaluateAsync(2, proposed, "all", null, 0, default, cursor, 1))
            .FirstError.Code.ShouldBe("Libraries.InvalidCursor");
    }

    [Fact]
    public async Task LiveRules_WorkerPublishesUnpublishedSource_ThenPreservesAccessWhenSourceUnavailable()
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1, SourceMode = LibrarySourceMode.LiveRules });
        await using var db = CreateContext();
        await db.Libraries.Where(l => l.Id == 1).ExecuteUpdateAsync(u => u.SetProperty(l => l.LastMaterializedAt, (DateTimeOffset?)null));
        await db.MaterializedLibraryTitles.Where(t => t.LibraryId == 1).ExecuteDeleteAsync();
        var provider = new MaterializationDataProvider(db);
        var catalog = Substitute.For<ICatalogProjectionService>();
        catalog.GetPlatformIdsNeedingRebuildAsync(Arg.Any<CancellationToken>()).Returns(Array.Empty<int>());
        var worker = new LibraryMaterializationService(new LibraryRepository(db), provider, catalog,
            new AdminRealtimeOutbox(db, TimeProvider.System), new EfUnitOfWork(db), NullLogger<LibraryMaterializationService>.Instance);
        (await worker.MaterializeAsync(2)).Outcome.ShouldBe(MaterializationOutcome.Materialized);
        (await db.Libraries.SingleAsync(l => l.Id == 1)).LastMaterializedAt.ShouldBeNull();
        var evaluator = EvaluationService(db, provider);
        var stats = AudienceStats(db, evaluator);
        var active = (await stats.HandleAsync(new(2, LibraryPreviewStatsView.Live))).Value;
        active.LiveCount.ShouldBe(4);

        await db.Libraries.Where(l => l.Id == 1).ExecuteUpdateAsync(u => u.SetProperty(l => l.ConfigurationState, "Invalid"));
        (await worker.MaterializeAsync(2)).Outcome.ShouldBe(MaterializationOutcome.Deferred);
        (await stats.HandleAsync(new(2))).FirstError.Code.ShouldBe("Libraries.SourceUnavailable");
        var stillLive = (await stats.HandleAsync(new(2, LibraryPreviewStatsView.Live))).Value;
        stillLive.ObservationId.ShouldBe(active.ObservationId);
        var page = await AudiencePages(db, evaluator).HandleAsync(
            new(2, null, View: LibraryPreviewView.Live, ObservationId: active.ObservationId));
        page.Value.Items.Count.ShouldBe(4);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task LiveRules_ConcurrentAncestorSave_RejectsOverlappingGrandchildPublication(bool accepting)
    {
        await SeedEvaluationTitlesAsync(8);
        await SeedDuplicateEvaluationSourcesAsync(8);
        await SeedLibraryBranchAsync(new() { SourceLibraryId = 1, SourceMode = LibrarySourceMode.LiveRules }, LibrarySourceMode.LiveRules);
        await using var db = CreateContext();
        var repo = new LibraryRepository(db);
        var grandchild = (await repo.GetByIdAsync(3)).ShouldNotBeNull();
        var policy = grandchild.Configuration;
        var provider = new MaterializationDataProvider(db);
        var candidates = (await provider.GetSourceCandidatesAsync(3, policy, default)).ShouldNotBeNull();
        var projection = MaterializedLibraryProjectionBuilder.Build(3, candidates, policy);
        var token = grandchild.MaterializationRevision;

        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var writer = CreateContext();
        await using var edit = await writer.Database.BeginTransactionAsync(deadline.Token);
        await StageAncestorEditAsync(writer, new LibraryConfiguration { ExcludeTitleIds = [7] });
        await using var publishing = await db.Database.BeginTransactionAsync(deadline.Token);
        var (pending, waited) = await database.StartWaitingForALockAsync(db, ct => accepting
            ? repo.FlagReviewedPublicationAsync(3, token, ct)
            : repo.StageMaterializedProjectionsAndActivateAsync(3, projection, projection.Titles.Count, token, ct), deadline.Token);
        Exception? failure = null;
        try
        {
            await edit.CommitAsync(deadline.Token);
            waited.ShouldBeTrue();
            (await pending).ShouldBeFalse();
            (await db.MaterializedLibraryTitles.AnyAsync(t => t.LibraryId == 3, deadline.Token)).ShouldBeFalse();
        }
        catch (Exception ex)
        {
            failure = ex;
        }
        finally
        {
            await PostgreSqlLockQueue.CancelAndJoinAsync(deadline, failure, pending);
        }
    }

    private async Task EditAncestorAsync(LibraryConfiguration configuration)
    {
        await using var writer = CreateContext();
        await using var tx = await writer.Database.BeginTransactionAsync();
        await StageAncestorEditAsync(writer, configuration);
        await tx.CommitAsync();
    }

    private static async Task StageAncestorEditAsync(RomdDbContext writer, LibraryConfiguration configuration)
    {
        var repo = new LibraryRepository(writer);
        await repo.LockLibraryGraphAsync(configuration.SourceLibraryId, default);
        var library = (await repo.GetByIdAsync(1)).ShouldNotBeNull();
        var previous = library.Configuration;
        library.UpdateConfiguration(library.Name, configuration, DateTimeOffset.UtcNow);
        await repo.UpdateStagedAsync(library);
        await writer.SaveChangesAsync();
        await repo.InvalidateLiveDependentsAsync(1, previous, configuration, default);
    }
}
