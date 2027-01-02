using Romd.Infrastructure.Tests.Helpers;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Libraries;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed class TrackingLibraryInvalidationTests : IDisposable
{
    private readonly PostgreSqlTestDatabase database = PostgreSqlTestDatabase.Create();

    [Fact]
    public async Task TrackBatch_OffSystemAllowanceAndAllTitles_RotateReviewRevisions()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        var all = new LibraryConfiguration { TitleSelectionMode = LibraryTitleSelectionMode.Builder, IncludeAllTitles = true };
        var restricted = all with { AllowedPlatformIds = [2] };
        foreach (var config in new[] { all, restricted, restricted with { IncludeTitleIds = [1] } })
        {
            var id = config == all ? 6 : config == restricted ? 7 : 8;
            db.Libraries.Add(new LibraryEntity
            {
                Id = id,
                Name = $"Builder {id}",
                ConfigurationJson = JsonSerializer.Serialize(config),
                CreatedAt = DateTimeOffset.UtcNow
            });
        }
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await db.Libraries.Where(l => l.Id >= 6).ToDictionaryAsync(l => l.Id, l => l.MaterializationRevision);
        await new TrackedTitleRepository(db, TimeProvider.System).TrackAsync(1);
        var after = await db.Libraries.Where(l => l.Id >= 6).ToDictionaryAsync(l => l.Id, l => l.MaterializationRevision);
        after[6].ShouldNotBe(before[6]);
        after[7].ShouldBe(before[7]);
        after[8].ShouldNotBe(before[8]);
        await new LibraryRepository(db).MarkUpdatesAvailableByPlatformAsync(1);
        var updated = await db.Libraries.Where(l => l.Id >= 6).ToDictionaryAsync(l => l.Id, l => l.MaterializationRevision);
        updated[6].ShouldNotBe(after[6]);
        updated[7].ShouldBe(after[7]);
        updated[8].ShouldNotBe(after[8]);
    }

    [Fact]
    public async Task TrackBatch_ScopeAndNoOps_MarksUpdatesWithoutRevokingAccessOrScheduling()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        var before = await db.Libraries.ToDictionaryAsync(l => l.Id, l => l.MaterializationRevision);
        var repository = new TrackedTitleRepository(db, TimeProvider.System);

        (await repository.TrackByTitleIdsAsync([1, 2, 1])).ShouldBe(2);
        var after = await db.Libraries.OrderBy(l => l.Id).ToListAsync();
        after.Where(l => l.ToDomain().NeedsRefresh).Select(l => l.Id).ShouldBe([1, 3]);
        after.Where(l => !l.ToDomain().NeedsRefresh).ShouldAllBe(l => l.MaterializationRevision == before[l.Id]);
        (await db.Jobs.OfType<MaterializationJobEntity>().CountAsync()).ShouldBe(0);
        after.ShouldAllBe(l => !l.NeedsMaterialization);
        var revision = after[0].MaterializationRevision;

        (await repository.TrackByTitleIdsAsync([1, 2])).ShouldBe(0);
        db.CatalogReleases.Add(new CatalogReleaseEntity
        {
            Id = 1,
            CatalogTitleId = 1,
            PlatformId = 1,
            Fingerprint = "pin-test",
            Name = "Pinned release"
        });
        await db.SaveChangesAsync();
        await repository.TrackAsync(1, 1);
        (await repository.GetAsync(1))!.PinnedCatalogReleaseId.ShouldBe(1);
        (await db.Libraries.SingleAsync(l => l.Id == 1)).MaterializationRevision.ShouldBe(revision);

        (await repository.UntrackByTitleIdsAsync([1])).ShouldBe(1);
        (await db.Libraries.SingleAsync(l => l.Id == 1)).MaterializationRevision.ShouldNotBe(revision);
        (await db.Jobs.OfType<MaterializationJobEntity>().CountAsync()).ShouldBe(0);
        var afterUntrack = (await db.Libraries.SingleAsync(l => l.Id == 1)).MaterializationRevision;
        (await repository.UntrackByTitleIdsAsync([1])).ShouldBe(0);
        (await db.Libraries.SingleAsync(l => l.Id == 1)).MaterializationRevision.ShouldBe(afterUntrack);
    }

    [Fact]
    public async Task MarkUpdatesAvailableByPlatform_CurrentConfigurations_FlagsOnlyValidLibrariesInScope()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        var now = DateTimeOffset.UtcNow;
        db.Libraries.AddRange(
            new LibraryEntity
            {
                Id = 6,
                Name = "Invalid state",
                ConfigurationJson = JsonSerializer.Serialize(new LibraryConfiguration()),
                ConfigurationState = nameof(LibraryConfigurationState.Invalid),
                CreatedAt = now,
                LastMaterializedAt = now,
                UpdatedAt = now
            },
            new LibraryEntity
            {
                Id = 7,
                Name = "Unparseable",
                ConfigurationJson = "{not json",
                CreatedAt = now,
                LastMaterializedAt = now,
                UpdatedAt = now
            });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var before = await db.Libraries.ToDictionaryAsync(l => l.Id, l => l.MaterializationRevision);

        await new LibraryRepository(db).MarkUpdatesAvailableByPlatformAsync(1);

        var flagged = (await db.Libraries.OrderBy(l => l.Id).ToListAsync())
            .Where(l => l.MaterializationRevision != before[l.Id])
            .ToList();
        // Platform scope, empty scope, include-only and title exclusions match the domain read.
        flagged.Select(l => l.Id).ShouldBe([1, 2, 3, 5]);
        flagged.ShouldAllBe(l => l.ToDomain().NeedsRefresh && !l.NeedsMaterialization);
    }

    [Fact]
    public async Task MarkUpdatesAvailableByPlatform_PendingBatchAvoidsRowWritesUntilClaim()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        var libraries = new LibraryRepository(db);
        var initial = await ReadLibraryAsync();
        initial.HasUnclaimedMaterializationUpdates.ShouldBeFalse();

        await libraries.MarkUpdatesAvailableByPlatformAsync(1);
        var pending = await ReadLibraryAsync();
        pending.MaterializationRevision.ShouldNotBe(initial.MaterializationRevision);
        pending.HasUnclaimedMaterializationUpdates.ShouldBeTrue();
        pending.NeedsMaterialization.ShouldBeFalse();
        string pendingTuple = await ReadTupleAsync();

        await libraries.MarkUpdatesAvailableByPlatformAsync(1);
        (await ReadTupleAsync()).ShouldBe(pendingTuple);
        (await ReadLibraryAsync()).MaterializationRevision.ShouldBe(pending.MaterializationRevision);

        (await libraries.ClaimMaterializationRevisionAsync(1, default)).Value.ShouldBe(pending.MaterializationRevision);
        var claimed = await ReadLibraryAsync();
        claimed.HasUnclaimedMaterializationUpdates.ShouldBeFalse();
        claimed.UpdatedAt.ShouldBe(pending.UpdatedAt);

        await libraries.MarkUpdatesAvailableByPlatformAsync(1);
        var newPending = await ReadLibraryAsync();
        newPending.MaterializationRevision.ShouldNotBe(pending.MaterializationRevision);
        newPending.HasUnclaimedMaterializationUpdates.ShouldBeTrue();

        await libraries.FlagForRematerializationByPlatformAsync(1);
        var narrowed = await ReadLibraryAsync();
        narrowed.MaterializationRevision.ShouldNotBe(newPending.MaterializationRevision);
        narrowed.NeedsMaterialization.ShouldBeTrue();
        narrowed.HasUnclaimedMaterializationUpdates.ShouldBeTrue();

        Task<LibraryEntity> ReadLibraryAsync() => db.Libraries.AsNoTracking().SingleAsync(library => library.Id == 1);
        Task<string> ReadTupleAsync() => db.Database.SqlQuery<string>(
            $"""SELECT ctid::text AS "Value" FROM romd."Libraries" WHERE "Id" = {1}""").SingleAsync();
    }

    [Fact]
    public async Task StageRomIngest_MultipleLinkedPlatformsAndNewTracking_UpdatesTheirUnionOnce()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        var tracking = new TrackedTitleRepository(db, TimeProvider.System);

        (await StageAsync()).ShouldBe(5);
        (await db.Libraries.AllAsync(library => library.HasUnclaimedMaterializationUpdates)).ShouldBeTrue();
        (await db.TrackedTitles.OrderBy(title => title.TitleId).Select(title => title.TitleId).ToArrayAsync()).ShouldBe([1, 3]);
        var firstTuples = await ReadTuplesAsync();

        long repeatedWrites = await StageAsync();
        (await ReadTuplesAsync()).ShouldBe(firstTuples);
        repeatedWrites.ShouldBe(0);

        async Task<long> StageAsync()
        {
            await using var transaction = await db.Database.BeginTransactionAsync();
            long before = await ReadWritesAsync();
            await tracking.StageRomIngestAsync([2, 1, 2], [1, 3]);
            long after = await ReadWritesAsync();
            await transaction.CommitAsync();
            return after - before;
        }

        Task<long> ReadWritesAsync() => db.Database.SqlQueryRaw<long>("""
            SELECT n_tup_upd AS "Value" FROM pg_stat_xact_user_tables WHERE relid = 'romd."Libraries"'::regclass
            """).SingleAsync();

        Task<string[]> ReadTuplesAsync() => db.Database.SqlQueryRaw<string>("""
            SELECT ctid::text AS "Value" FROM romd."Libraries" ORDER BY "Id"
            """).ToArrayAsync();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ClearDefaultAsync_ClockBehindPublication_PreservesRefreshWithOrWithoutUnclaimedBatch(bool claimed)
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        var published = DateTimeOffset.UtcNow.AddHours(1);
        await db.Libraries.Where(library => library.Id == 1).ExecuteUpdateAsync(update => update
            .SetProperty(library => library.IsDefault, true)
            .SetProperty(library => library.LastMaterializedAt, published)
            .SetProperty(library => library.UpdatedAt, published));
        var libraries = new LibraryRepository(db);
        await libraries.MarkUpdatesAvailableByPlatformAsync(1);
        if (claimed)
            (await libraries.ClaimMaterializationRevisionAsync(1, default)).IsError.ShouldBeFalse();
        var refresh = (await libraries.GetByIdAsync(1))!;
        refresh.NeedsRefresh.ShouldBeTrue();

        await libraries.ClearDefaultAsync();

        var cleared = await db.Libraries.SingleAsync(library => library.Id == 1);
        cleared.IsDefault.ShouldBeFalse();
        cleared.HasUnclaimedMaterializationUpdates.ShouldBe(!claimed);
        cleared.UpdatedAt.ShouldBe(refresh.UpdatedAt);
        cleared.ToDomain().NeedsRefresh.ShouldBeTrue();
        cleared.NeedsMaterialization.ShouldBeFalse();
    }

    [Fact]
    public async Task ClaimMaterializationRevision_SkippedAdditiveWriterBlocksOnlyMatchingScopes()
    {
        await using var writer = database.CreateContext();
        await using var reader = database.CreateContext();
        await SeedAsync(writer);
        var writerLibraries = new LibraryRepository(writer);
        var readerLibraries = new LibraryRepository(reader);
        await writerLibraries.MarkUpdatesAvailableByPlatformAsync(1);
        await writerLibraries.MarkUpdatesAvailableByPlatformAsync(2);
        var pending = (await readerLibraries.GetByIdAsync(1))!.MaterializationRevision;
        var disjoint = (await readerLibraries.GetByIdAsync(4))!.MaterializationRevision;

        await using (var transaction = await writer.Database.BeginTransactionAsync())
        {
            await writerLibraries.MarkUpdatesAvailableByPlatformAsync(1);
            (await IsClaimBusyAsync(reader, 1)).ShouldBeTrue();
            (await IsClaimBusyAsync(reader, 2)).ShouldBeTrue("An all-platform library includes the writer's platform.");
            (await IsClaimBusyAsync(reader, 3)).ShouldBeTrue("A handpicked library ignores its configured platform filter.");
            (await readerLibraries.ClaimMaterializationRevisionAsync(4, default)).Value.ShouldBe(disjoint);
            (await reader.Libraries.AsNoTracking().SingleAsync(library => library.Id == 4))
                .HasUnclaimedMaterializationUpdates.ShouldBeFalse();
            (await reader.Libraries.AsNoTracking().SingleAsync(library => library.Id == 1))
                .HasUnclaimedMaterializationUpdates.ShouldBeTrue();
            await transaction.CommitAsync();
        }

        (await readerLibraries.ClaimMaterializationRevisionAsync(1, default)).Value.ShouldBe(pending);
        (await reader.Libraries.AsNoTracking().SingleAsync(library => library.Id == 1))
            .HasUnclaimedMaterializationUpdates.ShouldBeFalse();
    }

    [Fact]
    public async Task ClaimMaterializationRevision_ConfigurationExpandsWhileWriterHasNoTargets_WaitsForNewInput()
    {
        await using var writer = database.CreateContext();
        await using var reader = database.CreateContext();
        await SeedAsync(writer);
        await writer.Libraries.Where(library => library.Id != 1).ExecuteDeleteAsync();
        var writerLibraries = new LibraryRepository(writer);
        var readerLibraries = new LibraryRepository(reader);
        var original = (await readerLibraries.GetByIdAsync(1))!;

        await using var transaction = await writer.Database.BeginTransactionAsync();
        writer.Titles.Add(new TitleEntity
        {
            Id = 9,
            Name = "Pending title",
            NormalizedName = "pending title",
            PlatformId = 2,
            EnrichmentStatus = "None",
            CreatedAt = DateTimeOffset.UtcNow
        });
        await writer.SaveChangesAsync();
        await writerLibraries.MarkUpdatesAvailableByPlatformAsync(2);
        (await writerLibraries.GetByIdAsync(1))!.MaterializationRevision.ShouldBe(original.MaterializationRevision);
        (await IsClaimBusyAsync(reader, 1)).ShouldBeFalse("The open writer currently has no eligible library.");

        var expanded = original.Configuration with { AllowedPlatformIds = [1, 2] };
        original.UpdateConfiguration(original.Name, expanded, DateTimeOffset.UtcNow);
        await readerLibraries.UpdateStagedAsync(original);
        await reader.SaveChangesAsync();
        var clean = await reader.Libraries.AsNoTracking().SingleAsync(library => library.Id == 1);
        clean.HasUnclaimedMaterializationUpdates.ShouldBeFalse();
        (await IsClaimBusyAsync(reader, 1)).ShouldBeTrue(
            "The expanded policy includes an open writer even when the current revision has no pending batch.");
        (await reader.Titles.AnyAsync(title => title.Id == 9)).ShouldBeFalse();

        await transaction.CommitAsync();
        (await readerLibraries.ClaimMaterializationRevisionAsync(1, default)).Value.ShouldBe(clean.MaterializationRevision);
        (await reader.Titles.AnyAsync(title => title.Id == 9)).ShouldBeTrue();
    }

    private static Task<bool> IsClaimBusyAsync(RomdDbContext db, int libraryId) =>
        db.Database.SqlQuery<bool>(
            $"""SELECT "Busy" AS "Value" FROM romd.claim_library_materialization_revision({libraryId})""").SingleAsync();

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ClaimMaterializationRevision_FirstOffSystemAllowance_WaitsForOpenPlatformWriter(bool revoke)
    {
        await using var writer = database.CreateContext();
        await using var curator = database.CreateContext();
        await SeedAsync(writer);
        await writer.Libraries.Where(l => l.Id != 1).ExecuteDeleteAsync();
        var family = new LibraryConfiguration
        {
            TitleSelectionMode = LibraryTitleSelectionMode.Builder,
            AllowedPlatformIds = [1],
            ContentRatingPolicy = new() { MaxMinimumAge = 7 }
        };
        var policy = JsonSerializer.Serialize(family);
        await writer.Libraries.ExecuteUpdateAsync(set => set.SetProperty(l => l.ConfigurationJson, policy));
        writer.TitleContentRatings.Add(new TitleContentRatingEntity
        {
            TitleId = 3,
            Board = (int)RatingBoard.Pegi,
            Code = "PEGI 12",
            MinimumAge = 12,
            Designation = (int)RatingDesignation.Rated,
            SourceId = "user",
            CreatedAt = DateTimeOffset.UtcNow
        });
        await writer.SaveChangesAsync();

        var changes = new LibraryRepository(writer);
        var reviews = new LibraryRepository(curator);
        await using var pending = await writer.Database.BeginTransactionAsync();
        // The writer checks platform 2 before changing its title. No library uses it yet.
        if (revoke)
            await changes.FlagForRematerializationByPlatformAsync(2);
        else
            await changes.MarkUpdatesAvailableByPlatformAsync(2);
        (await IsClaimBusyAsync(curator, 1)).ShouldBeFalse();

        var library = (await reviews.GetByIdAsync(1)).ShouldNotBeNull();
        library.UpdateConfiguration(library.Name, family with { IncludeTitleIds = [3] }, DateTimeOffset.UtcNow);
        await reviews.UpdateStagedAsync(library);
        await curator.SaveChangesAsync();
        var expanded = (await reviews.GetByIdAsync(1)).ShouldNotBeNull();
        var before = await LibraryExceptionPublication.ReviewAsync(curator, expanded, default);
        before.Exceptions.Single().MinimumAge.ShouldBe(12);
        (await IsClaimBusyAsync(curator, 1)).ShouldBeTrue();
        // A caller may know the draft revision without having claimed it via the review endpoint.
        await using (var direct = await curator.Database.BeginTransactionAsync())
        {
            (await reviews.FlagReviewedPublicationAsync(1, expanded.MaterializationRevision, default)).ShouldBeFalse();
            await direct.RollbackAsync();
        }

        if (revoke)
            await writer.TitleContentRatings.Where(r => r.TitleId == 3).ExecuteUpdateAsync(set =>
                set.SetProperty(r => r.MinimumAge, 18).SetProperty(r => r.Code, "PEGI 18"));
        await pending.CommitAsync();
        var revision = (await reviews.ClaimMaterializationRevisionAsync(1, default)).Value;
        revision.ShouldBe(expanded.MaterializationRevision);
        var after = await LibraryExceptionPublication.ReviewAsync(curator, expanded, default);
        after.Exceptions.Single().MinimumAge.ShouldBe(revoke ? 18 : 12);
        if (revoke)
            after.ExceptionReviewId.ShouldNotBe(before.ExceptionReviewId);
        await using var confirmed = await curator.Database.BeginTransactionAsync();
        (await reviews.FlagReviewedPublicationAsync(1, revision, default)).ShouldBeTrue();
        await confirmed.CommitAsync();
    }

    [Fact]
    public async Task Track_InCallerTransaction_RollbackRestoresMembershipFlagsAndJobs()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            await new TrackedTitleRepository(db, TimeProvider.System).TrackAsync(1);
            (await db.Jobs.CountAsync()).ShouldBe(0);
            await transaction.RollbackAsync();
        }
        (await db.TrackedTitles.CountAsync()).ShouldBe(0);
        (await db.Libraries.AnyAsync(l => l.NeedsMaterialization)).ShouldBeFalse();
        (await db.Jobs.CountAsync()).ShouldBe(0);
    }

    [Fact]
    public async Task Track_JobAcceptanceUnavailable_StillMarksUpdatesWithoutCreatingJobs()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        await db.Database.ExecuteSqlRawAsync("""
            ALTER TABLE romd."Jobs" ADD CONSTRAINT "RejectTestJob" CHECK ("JobType" <> 'materialization');
            """);
        await new TrackedTitleRepository(db, TimeProvider.System).TrackAsync(1);
        (await db.TrackedTitles.CountAsync()).ShouldBe(1);
        (await db.Libraries.SingleAsync(l => l.Id == 1)).ToDomain().NeedsRefresh.ShouldBeTrue();
        (await db.Libraries.AnyAsync(l => l.NeedsMaterialization)).ShouldBeFalse();
        (await db.Jobs.CountAsync()).ShouldBe(0);
    }

    [Fact]
    public async Task Untrack_DuringRebuild_RejectsOldProjectionActivation()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        var tracking = new TrackedTitleRepository(db, TimeProvider.System);
        await tracking.TrackAsync(1);
        var token = (await db.Libraries.SingleAsync(l => l.Id == 1)).MaterializationRevision;
        await tracking.UntrackAsync(1);
        (await new LibraryRepository(db).PublishProjectionAsync(db,
            1, new MaterializedLibraryProjection([], []), 0, token)).ShouldBeFalse();
        (await db.Libraries.SingleAsync(l => l.Id == 1)).NeedsMaterialization.ShouldBeTrue();
    }

    [Fact]
    public async Task TrackPlatform_OptInAndHandpickedScope_RespectsCurrentPolicy()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        var tracking = new TrackedTitleRepository(db, TimeProvider.System);
        (await tracking.TrackByPlatformAsync(2)).ShouldBe(1);
        var affected = await db.Libraries.Where(l => l.UpdatedAt > l.LastMaterializedAt).Select(l => l.Id).ToListAsync();
        affected.ShouldBe([4]);
        (await tracking.UntrackByPlatformAsync(2)).ShouldBe(1);
        (await db.Jobs.CountAsync()).ShouldBe(0);
    }

    [Fact]
    public async Task Track_ConcurrentConfigurationUpdate_UsesCommittedPolicy()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        await using var writer = database.CreateContext();
        await using var transaction = await writer.Database.BeginTransactionAsync();
        // Hold the library row while tracking reaches invalidation. PostgreSQL must recheck
        // the policy after the lock wait instead of applying a stale C# configuration read.
        await writer.Libraries.Where(l => l.Id == 1).ExecuteUpdateAsync(s => s.SetProperty(
            l => l.ConfigurationJson, JsonSerializer.Serialize(new LibraryConfiguration { IncludeUntrackedTitles = true })));
        var track = new TrackedTitleRepository(db, TimeProvider.System).TrackAsync(1);
        await transaction.CommitAsync();
        await track;
        (await db.Libraries.SingleAsync(l => l.Id == 1)).ToDomain().NeedsRefresh.ShouldBeFalse();
        (await db.Jobs.OfType<MaterializationJobEntity>().AnyAsync(j => j.LibraryId == 1)).ShouldBeFalse();
    }

    [Fact]
    public async Task UploadUpdates_KeepPublishedAccess_ExplicitRefreshPublishes_RevocationsKeepPublishedSnapshot()
    {
        await using var db = database.CreateContext();
        await SeedAsync(db);
        var userId = Guid.NewGuid();
        db.Users.Add(new Romd.Persistence.Identity.RomdUser
        {
            Id = userId,
            UserName = "reader",
            NormalizedUserName = "READER",
            LibraryId = 1,
            CreatedAt = DateTimeOffset.UtcNow
        });
        await db.SaveChangesAsync();
        var libraries = new LibraryRepository(db);
        var exports = new ExportAuthorizationReader(db);
        var tracking = new TrackedTitleRepository(db, TimeProvider.System);
        var scope = new Romd.Consumer.Application.Libraries.ConsumerLibraryScope(userId);
        var published = (await libraries.GetByIdAsync(1))!;

        for (int titleId = 1; titleId <= 2; titleId++)
        {
            await libraries.MarkUpdatesAvailableByPlatformAsync(1);
            await tracking.TrackByTitleIdsAsync([titleId]);
            var pending = (await libraries.GetByIdAsync(1))!;
            pending.NeedsRefresh.ShouldBeTrue();
            pending.NeedsMaterialization.ShouldBeFalse();
            pending.LastMaterializedAt.ShouldBe(published.LastMaterializedAt);
            pending.MaterializationGeneration.ShouldBe(published.MaterializationGeneration);
            (await libraries.GetCurrentContextAsync(scope)).ShouldBeOfType<
                Romd.Consumer.Application.Libraries.ConsumerLibraryReadResult<
                    Romd.Consumer.Application.Libraries.ConsumerLibraryContextReadModel>.Found>();
            (await exports.GetEffectiveLibraryScopeAsync(userId)).ShouldNotBeNull();
            (await db.Jobs.AnyAsync()).ShouldBeFalse();
        }

        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            var requested = (await libraries.FlagForRematerializationAsync(1))!;
            requested.NeedsMaterialization.ShouldBeFalse();
            requested.NeedsRefresh.ShouldBeTrue();
            await transaction.CommitAsync();
        }
        var pendingToken = (await libraries.ClaimMaterializationRevisionAsync(1, default)).Value;
        // A concurrent upload must reject the old snapshot rather than falsely publish it.
        await libraries.MarkUpdatesAvailableByPlatformAsync(1);
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            (await libraries.FlagReviewedPublicationAsync(1, pendingToken, default)).ShouldBeFalse();
            await transaction.CommitAsync();
        }
        (await libraries.PublishProjectionAsync(db,
            1, new MaterializedLibraryProjection([], []), 0, pendingToken)).ShouldBeFalse();
        (await libraries.GetByIdAsync(1))!.NeedsRefresh.ShouldBeTrue();
        var currentToken = (await libraries.ClaimMaterializationRevisionAsync(1, default)).Value;
        (await libraries.PublishProjectionAsync(db,
            1, new MaterializedLibraryProjection([], []), 0, currentToken)).ShouldBeTrue();
        (await libraries.GetByIdAsync(1))!.NeedsRefresh.ShouldBeFalse();

        await tracking.UntrackByTitleIdsAsync([1]);
        // Further additive uploads must never clear a pending access revocation.
        await libraries.MarkUpdatesAvailableByPlatformAsync(1);
        await tracking.TrackByTitleIdsAsync([1]);
        (await libraries.GetByIdAsync(1))!.NeedsMaterialization.ShouldBeTrue();
        // A pending revocation waits for the explicit refresh; consumers keep the published snapshot meanwhile.
        (await libraries.GetCurrentContextAsync(scope)).ShouldBeOfType<
            Romd.Consumer.Application.Libraries.ConsumerLibraryReadResult<
                Romd.Consumer.Application.Libraries.ConsumerLibraryContextReadModel>.Found>();
        (await exports.GetEffectiveLibraryScopeAsync(userId)).ShouldNotBeNull();
        (await db.Jobs.AnyAsync()).ShouldBeFalse();
    }

    private static async Task SeedAsync(RomdDbContext db)
    {
        var now = DateTimeOffset.UtcNow;
        for (int id = 1; id <= 2; id++)
            db.Platforms.Add(new PlatformEntity
            {
                Id = id,
                Name = $"Platform {id}",
                ShortName = $"p{id}",
                Ownership = Romd.Domain.ReferenceData.ReferenceOwnership.Romd,
                CanonicalKey = $"p{id}",
                BaseName = $"Platform {id}",
                BaseCompactLabel = $"P{id}",
                BuiltInVersion = 1,
                CreatedAt = now
            });
        for (int id = 1; id <= 3; id++)
            db.Titles.Add(new TitleEntity
            {
                Id = id,
                Name = $"Title {id}",
                NormalizedName = $"title {id}",
                PlatformId = id == 3 ? 2 : 1,
                EnrichmentStatus = "None",
                CreatedAt = now
            });
        var policies = new[] {
            new LibraryConfiguration { AllowedPlatformIds = [1] },
            new LibraryConfiguration { IncludeUntrackedTitles = true },
            // Include-only ignores platform scope, just like the domain builder.
            new LibraryConfiguration { TitleSelectionMode = LibraryTitleSelectionMode.IncludeOnly,
                IncludeTitleIds = [1], AllowedPlatformIds = [2] },
            new LibraryConfiguration { AllowedPlatformIds = [2] },
            new LibraryConfiguration { ExcludeTitleIds = [1, 2, 3] }
        };
        for (int i = 0; i < policies.Length; i++)
            db.Libraries.Add(new LibraryEntity
            {
                Id = i + 1,
                Name = $"Library {i + 1}",
                ConfigurationJson = JsonSerializer.Serialize(policies[i]),
                CreatedAt = now,
                LastMaterializedAt = now,
                UpdatedAt = now,
                NeedsMaterialization = false
            });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
    }

    public void Dispose() => database.Dispose();
}
