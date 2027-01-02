using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Storage;
using Romd.Domain.Hashing;
using Romd.Domain.Jobs;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Identity;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed class FreshBaselineSchemaTests
{
    [Fact]
    public async Task Provision_EmptyDatabaseAndRepeatedStartup_HasImmutableBaselineAndAdditiveMigrations()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await database.ProvisionAsync();
        await database.ProvisionAsync();
        await using var db = database.CreateContext();
        (await db.Database.GetAppliedMigrationsAsync()).ShouldBe([
            "20261031050000_FreshMediaBaseline", "20261102000000_PspUmdObservations", "20261109000000_SaturnCdObservations",
            "20261117000000_JobDispatchExpiryIndex",
            "20261118000000_SystemHardwareMetadata",
            "20261118194850_SignInMessage",
            "20261120162632_MediaCollection",
            "20261121030000_ImportOutcomeReasons",
            "20261121040529_ServerImportInbox",
            "20261121060000_RemoveServerImportFileHistory",
            "20261121200000_LibraryPublicationOutcome",
            "20261123000000_DatParentDeclarations",
            "20261123010000_ActiveDatProviderIdentity",
            "20261123020000_HashBackedDatProviderIdentity",
            "20261123030000_ProvisionalSteamGridDbPosters",
            "20261123040000_ProvisionalProviderArtwork",
            "20261123050000_ProvisionalTitleMetadata",
            "20261123162217_ConsumerWebAppRegistrations",
            "20261124000000_DatParentProviderIdentity",
            "20261124010000_ArtworkPlatformAliasEvidence",
            "20261124015000_ProvisionalArtworkPlatformAliasEvidence",
            "20261124020000_TitleMergeRedirects",
            "20261124201434_TitleLookupNames",
            "20261126001626_SystemConsoleArtwork",
            "20261126042256_SystemControllerArtwork",
            "20261127024621_PlayLaterEntries",
            "20261128152745_ProfileAppearance",
            "20261128200000_RomLookupIndexes",
            "20261130030920_BulkEnrichmentUnresolvedTitles",
            "20261130120000_MediaFactRepresentationIndexes",
            "20261201000000_SetBasedProviderIdentityFingerprints",
            "20261201195234_ImportSourceIndex",
            "20261202000000_TitleIdentityFingerprints",
            "20261202010000_ProviderIdentityFingerprintRefreshJobs",
            "20261202020000_UseFreshProviderIdentityFingerprints",
            "20261202030000_LibraryMaterializationClaims",
            "20261202070000_ImportSourceLooseTrackingCoverage",
            "20261202080000_PathImportRescan",
            "20261202090000_ImportSourceCdProof",
            "20261202170510_RecoverImportSourceCdReceipts", "20261229022417_LibraryInheritance", "20261229162757_LibraryCollectionSources", "20261229213456_UnifiedLibraryInputs", "20261230010000_LibraryBrowseVersions", "20261230190854_CatalogSelectionRules", "20261231004717_CuratedCollections", "20261231013000_SmartCollections", "20261231124406_CatalogSelectionReceipts", "20261231124553_CollectionBundles", "20261231204853_LibraryComposition", "20261231205900_InitializePublishedLibraries", "20261231210200_SerializeLibraryAllowanceReview", "20261231222700_BatchCollectionMembershipChanges", "20270101044404_AdditionalLibraryMemberships", "20270101135050_PinVfsConnections", "20270101184002_LibraryLiveCuration", "20270101194424_RemoveSavedLibraryViews"
        ]);
        (await db.Database.GetPendingMigrationsAsync()).ShouldBeEmpty();
        db.Database.HasPendingModelChanges().ShouldBeFalse();
        PostgreSqlConfiguration.ExpectedSchemaVersion.ShouldBe(128);
        (await db.Database.SqlQueryRaw<int>("SELECT version AS \"Value\" FROM romd.romd_schema").SingleAsync()).ShouldBe(128);
        (await new Romd.Persistence.Identity.SignInMessageReader(db).GetMessageAsync(default)).ShouldBeEmpty();
        (await db.Database.SqlQueryRaw<string>("""
            SELECT c.relname AS "Value" FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'romd' AND c.relname IN
                ('RomFiles','RomRepresentations','RomVerifications','RomChdIntegrities','RomPs2BootEvidence','RomCdFileSets',
                    'ConvergenceAttempts','RomConvergenceSources','RomConvergenceOutcomes','RomConvergenceBulkItems',
                    'RomCdConvergenceSources','RomCdConvergenceIntents','RomChdReverificationSources','RomChdReverificationItems',
                    'RomPs2ReferenceReevaluationRequests')
            """).ToArrayAsync()).ShouldBeEmpty();
    }

    [Fact]
    public async Task Provision_ExistingCollections_DefaultsToCuratedWithoutChangingSavedChoices()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync("20261230190854_CatalogSelectionRules");
        const string saved = """{"Filters":[{"PlatformId":1,"Genre":"Racing","LocalFilesOnly":false}],"Skipped":[3]}""";
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."Collections" ("Id", "Name", "CreatedAt", "CreatedByUserId", "CatalogRulesJson", "IsSystem")
            VALUES (1, 'Manual', 0, {Guid.Empty}, NULL, false),
                   (2, 'Suggestions', 0, {Guid.Empty}, {saved}, false),
                   (3, 'System', 0, {Guid.Empty}, NULL, true);
            """);
        db.Platforms.Add(new PlatformEntity { Id = 1, Name = "Test", ShortName = "test" });
        db.Titles.AddRange(Enumerable.Range(1, 3).Select(id => new TitleEntity
        {
            Id = id,
            PlatformId = 1,
            Name = $"Title {id}",
            NormalizedName = $"title {id}",
            EnrichmentStatus = "None"
        }));
        // Seed using only columns available before published shelf snapshots were introduced.
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."Libraries" ("Id", "Name", "ConfigurationJson", "NeedsMaterialization",
                "ItemCount", "CreatedAt", "CreatedByUserId")
            VALUES (1, 'Test', {"{}"}, false, 0, 0, {Guid.Empty});
            """);
        await db.SaveChangesAsync();
        db.LibraryCollections.Add(new LibraryCollectionEntity { CollectionId = 2, LibraryId = 1, IsFeatured = true });
        db.CollectionItems.AddRange(
            new CollectionItemEntity { CollectionId = 1, TitleId = 1, Note = "Manual" },
            new CollectionItemEntity { CollectionId = 2, TitleId = 2, FollowsRule = true },
            new CollectionItemEntity { CollectionId = 2, TitleId = 1, SortOrder = 1, Note = "Keep" });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        await database.ProvisionAsync();
        var rows = await db.Collections.Include(c => c.Items).OrderBy(c => c.Id).ToArrayAsync();
        rows.ShouldAllBe(c => c.Behavior == Romd.Domain.Collections.CollectionBehavior.Curated);
        rows[0].Items.Single().Note.ShouldBe("Manual");
        rows[1].CatalogRulesJson.ShouldBe(saved);
        var items = rows[1].Items.OrderBy(i => i.SortOrder).ToArray();
        items.Select(i => i.TitleId).ShouldBe([2, 1]);
        items[0].FollowsRule.ShouldBeTrue();
        items[1].FollowsRule.ShouldBeFalse();
        items[1].Note.ShouldBe("Keep");
        rows[2].IsSystem.ShouldBeTrue();
        (await db.LibraryCollections.SingleAsync()).IsFeatured.ShouldBeTrue();
    }

    [Fact]
    public async Task Provision_ExistingTitleMergeRedirects_AddsLookupNamesAndPreservesRedirects()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync("20261124020000_TitleMergeRedirects");
        // Seed with the historical column set before running the current model against the upgraded database.
        await db.Database.ExecuteSqlRawAsync("""
            INSERT INTO romd."Platforms" ("Id", "Name", "ShortName", "CreatedAt", "CreatedByUserId",
                "BaseMonochrome", "Retired", "HasDescriptionOverride", "HasArtworkOverride")
            VALUES (1, 'Test system', 'test', 0, '00000000-0000-0000-0000-000000000000',
                FALSE, FALSE, FALSE, FALSE);
            """);
        db.Titles.Add(new TitleEntity { Id = 1, PlatformId = 1, Name = "Surviving title", NormalizedName = "surviving title", EnrichmentStatus = "None" });
        db.TitleMergeRedirects.Add(new TitleMergeRedirectEntity { SourceTitleId = 2, TargetTitleId = 1 });
        await db.SaveChangesAsync();
        (await db.Database.GetPendingMigrationsAsync()).ShouldBe([
            "20261124201434_TitleLookupNames",
            "20261126001626_SystemConsoleArtwork",
            "20261126042256_SystemControllerArtwork",
            "20261127024621_PlayLaterEntries",
            "20261128152745_ProfileAppearance",
            "20261128200000_RomLookupIndexes",
            "20261130030920_BulkEnrichmentUnresolvedTitles",
            "20261130120000_MediaFactRepresentationIndexes",
            "20261201000000_SetBasedProviderIdentityFingerprints",
            "20261201195234_ImportSourceIndex",
            "20261202000000_TitleIdentityFingerprints",
            "20261202010000_ProviderIdentityFingerprintRefreshJobs",
            "20261202020000_UseFreshProviderIdentityFingerprints",
            "20261202030000_LibraryMaterializationClaims",
            "20261202070000_ImportSourceLooseTrackingCoverage",
            "20261202080000_PathImportRescan",
            "20261202090000_ImportSourceCdProof",
            "20261202170510_RecoverImportSourceCdReceipts", "20261229022417_LibraryInheritance", "20261229162757_LibraryCollectionSources", "20261229213456_UnifiedLibraryInputs", "20261230010000_LibraryBrowseVersions", "20261230190854_CatalogSelectionRules", "20261231004717_CuratedCollections", "20261231013000_SmartCollections", "20261231124406_CatalogSelectionReceipts", "20261231124553_CollectionBundles", "20261231204853_LibraryComposition", "20261231205900_InitializePublishedLibraries", "20261231210200_SerializeLibraryAllowanceReview", "20261231222700_BatchCollectionMembershipChanges", "20270101044404_AdditionalLibraryMemberships", "20270101135050_PinVfsConnections", "20270101184002_LibraryLiveCuration", "20270101194424_RemoveSavedLibraryViews"
        ]);

        await database.ProvisionAsync();

        var redirect = await db.TitleMergeRedirects.SingleAsync();
        (redirect.SourceTitleId, redirect.TargetTitleId).ShouldBe((2, 1));
        db.TitleLookupNames.Add(new TitleLookupNameEntity { TitleId = 1, Name = "Earlier title", SearchDocument = "earlier title" });
        await db.SaveChangesAsync();
        (await db.TitleLookupNames.SingleAsync()).Name.ShouldBe("Earlier title");
        var system = await db.Platforms.SingleAsync(x => x.Id == 1);
        system.Name.ShouldBe("Test system");
        system.BaseConsoleArtworkHash.ShouldBeNull();
        system.ConsoleArtworkOverrideHash.ShouldBeNull();
        system.BaseControllerArtworkHash.ShouldBeNull();
        system.ControllerArtworkOverrideHash.ShouldBeNull();
        (await db.Database.SqlQueryRaw<int>("SELECT version AS \"Value\" FROM romd.romd_schema").SingleAsync()).ShouldBe(128);
    }

    [Fact]
    public async Task Provision_PreMembershipAccounts_PinsOnlyAssignedConnectionsAndKeepsExistingAccess()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync("20261231222700_BatchCollectionMembershipChanges");
        var library = new LibraryEntity { Name = "Family" };
        db.Libraries.Add(library);
        await db.SaveChangesAsync();
        var member = RomdUser.Create("member", "member@example.com");
        member.LibraryId = library.Id;
        var waiting = RomdUser.Create("waiting", "waiting@example.com");
        db.Users.AddRange(member, waiting);
        await db.SaveChangesAsync();
        foreach (var user in new[] { member, waiting })
        {
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO romd."VfsConnections"
                    ("Id", "UserId", "Name", "Format", "PasswordVerifier", "AccountStamp", "CreatedAt", "CredentialUpdatedAt")
                VALUES ({Guid.NewGuid()}, {user.Id}, 'Existing mount', 'stored', {new byte[32]}, 'original', 0, 0)
                """);
        }

        await database.ProvisionAsync();
        await database.ProvisionAsync();

        await using var upgraded = database.CreateContext();
        var users = await upgraded.Users.AsNoTracking().ToDictionaryAsync(row => row.Id);
        users[member.Id].LibraryId.ShouldBe(library.Id);
        users[waiting.Id].LibraryId.ShouldBeNull();
        (await upgraded.AdditionalLibraryMemberships.AnyAsync()).ShouldBeFalse();
        var mounts = await upgraded.VfsConnections.AsNoTracking().ToDictionaryAsync(row => row.UserId);
        mounts[member.Id].LibraryId.ShouldBe(library.Id);
        mounts[waiting.Id].LibraryId.ShouldBeNull();
        mounts[member.Id].AccountStamp.ShouldBe("original");
        mounts[member.Id].RevokedAt.ShouldBeNull();
        (await upgraded.Database.GetPendingMigrationsAsync()).ShouldBeEmpty();
    }

    [Fact]
    public async Task Provision_ExistingLibrary_KeepsIssuedReviewRevisionUntilNextAdditiveChange()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync("20261202020000_UseFreshProviderIdentityFingerprints");
        var issuedRevision = Guid.NewGuid();
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."Libraries" ("Id", "Name", "ConfigurationJson", "NeedsMaterialization",
                "ItemCount", "CreatedAt", "CreatedByUserId", "MaterializationRevision")
            VALUES (1, 'Existing library', {"{}"}, false, 0, 0, {Guid.Empty}, {issuedRevision});
            """);

        await database.ProvisionAsync();

        var repository = new LibraryRepository(db);
        (await repository.ClaimMaterializationRevisionAsync(1, default)).Value.ShouldBe(issuedRevision);
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            (await repository.FlagReviewedPublicationAsync(1, issuedRevision, default)).ShouldBeTrue();
            await transaction.RollbackAsync();
        }
        await repository.MarkUpdatesAvailableByPlatformAsync(1);
        (await repository.GetByIdAsync(1))!.MaterializationRevision.ShouldNotBe(issuedRevision);
    }

    [Theory]
    [InlineData("20261109000000_SaturnCdObservations")]
    [InlineData("20261202030000_LibraryMaterializationClaims")]
    [InlineData("20261202070000_ImportSourceLooseTrackingCoverage")]
    [InlineData("20261202080000_PathImportRescan")]
    public async Task Provision_ExistingDispatch_PreservesDueWorkAndDefaultsToRegularImport(string previousMigration)
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync(previousMigration);
        if (previousMigration == "20261202030000_LibraryMaterializationClaims")
            (await db.Database.GetPendingMigrationsAsync()).ShouldBe([
                "20261202070000_ImportSourceLooseTrackingCoverage", "20261202080000_PathImportRescan", "20261202090000_ImportSourceCdProof", "20261202170510_RecoverImportSourceCdReceipts", "20261229022417_LibraryInheritance", "20261229162757_LibraryCollectionSources", "20261229213456_UnifiedLibraryInputs", "20261230010000_LibraryBrowseVersions", "20261230190854_CatalogSelectionRules", "20261231004717_CuratedCollections", "20261231013000_SmartCollections", "20261231124406_CatalogSelectionReceipts", "20261231124553_CollectionBundles", "20261231204853_LibraryComposition", "20261231205900_InitializePublishedLibraries", "20261231210200_SerializeLibraryAllowanceReview", "20261231222700_BatchCollectionMembershipChanges", "20270101044404_AdditionalLibraryMemberships", "20270101135050_PinVfsConnections", "20270101184002_LibraryLiveCuration", "20270101194424_RemoveSavedLibraryViews"]);
        if (previousMigration == "20261202070000_ImportSourceLooseTrackingCoverage")
            (await db.Database.GetPendingMigrationsAsync()).ShouldBe(["20261202080000_PathImportRescan", "20261202090000_ImportSourceCdProof", "20261202170510_RecoverImportSourceCdReceipts", "20261229022417_LibraryInheritance", "20261229162757_LibraryCollectionSources", "20261229213456_UnifiedLibraryInputs", "20261230010000_LibraryBrowseVersions", "20261230190854_CatalogSelectionRules", "20261231004717_CuratedCollections", "20261231013000_SmartCollections", "20261231124406_CatalogSelectionReceipts", "20261231124553_CollectionBundles", "20261231204853_LibraryComposition", "20261231205900_InitializePublishedLibraries", "20261231210200_SerializeLibraryAllowanceReview", "20261231222700_BatchCollectionMembershipChanges", "20270101044404_AdditionalLibraryMemberships", "20270101135050_PinVfsConnections", "20270101184002_LibraryLiveCuration", "20270101194424_RemoveSavedLibraryViews"]);
        if (previousMigration == "20261202080000_PathImportRescan")
            (await db.Database.GetPendingMigrationsAsync()).ShouldBe(["20261202090000_ImportSourceCdProof", "20261202170510_RecoverImportSourceCdReceipts", "20261229022417_LibraryInheritance", "20261229162757_LibraryCollectionSources", "20261229213456_UnifiedLibraryInputs", "20261230010000_LibraryBrowseVersions", "20261230190854_CatalogSelectionRules", "20261231004717_CuratedCollections", "20261231013000_SmartCollections", "20261231124406_CatalogSelectionReceipts", "20261231124553_CollectionBundles", "20261231204853_LibraryComposition", "20261231205900_InitializePublishedLibraries", "20261231210200_SerializeLibraryAllowanceReview", "20261231222700_BatchCollectionMembershipChanges", "20270101044404_AdditionalLibraryMemberships", "20270101135050_PinVfsConnections", "20270101184002_LibraryLiveCuration", "20270101194424_RemoveSavedLibraryViews"]);
        var job = UploadJob.Create("queued.zip", DateTimeOffset.UnixEpoch);
        string source = Path.GetFullPath("queued-copy-import");
        // Write the historical upload shape before the new flag exists.
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."Jobs" ("Id", "CorrelationId", "JobType", "SourceFilename", "Phase", "ErrorsJson",
                "LastAttemptErrorTruncated", "IsArchived", "UpdatedAt", "CreatedAt", "DeferralCount",
                "DatsDiscovered", "DatsProcessed", "DatsSucceeded", "RomsDiscovered", "RomsProcessed",
                "RomsIngested", "RomsDeduplicated", "RomsRejected", "MaxParallelRoms",
                "AllowUnidentified", "ArchiveOnly", "TrackedOnly", "ImportMove", "ImportSourcePath")
            VALUES ({job.Id}, {job.CorrelationId}, 'upload', {job.SourceFilename}, 'Pending', '[]',
                FALSE, FALSE, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, FALSE, FALSE, FALSE, FALSE, {source})
            """);
        db.JobDispatches.Add(new JobDispatchEntity
        {
            JobId = job.Id,
            JobType = "upload",
            CreatedAtUtc = job.CreatedAt,
            AvailableAtUtc = job.CreatedAt,
        });
        await db.SaveChangesAsync();

        await database.ProvisionAsync();

        string index = await db.Database.SqlQueryRaw<string>("""
            SELECT indexdef AS "Value" FROM pg_indexes
            WHERE schemaname = 'romd' AND indexname = 'IX_Jobs_ExecutionLeaseRecovery'
            """).SingleAsync();
        index.ShouldContain("""("ExecutionLeaseExpiresAtUtc", "Id")""");
        index.ShouldContain("\"CompletedAt\" IS NULL");
        index.ShouldContain("\"ExecutionFenceToken\" IS NOT NULL");
        (await new JobDispatchRepository(db, TimeProvider.System).GetAvailableAsync(25, default)).ShouldBe([job.Id]);
        var upgraded = (await db.Set<UploadJobEntity>().SingleAsync(row => row.Id == job.Id)).ToDomain();
        upgraded.ImportSourcePath.ShouldBe(source);
        upgraded.ImportRescan.ShouldBeFalse();
        (await db.Database.SqlQueryRaw<int>("SELECT version AS \"Value\" FROM romd.romd_schema").SingleAsync()).ShouldBe(128);
    }

    [Fact]
    public async Task Provision_ExistingCdReceipts_BackfillsProofAndClearsOnlyPromotionRetryAge()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync("20261202090000_ImportSourceCdProof");
        const string proofBusy = "The CD source proof is waiting for its current catalog binding.";
        var busy = SeedUpload(proofBusy);
        var stillIngesting = SeedUpload("The upload outcome could not be read.");
        var receipt = JobItem.ForRom(busy.Id, "disc.chd", 43, RomIngestOutcome.Ingested, null,
            [1], null, null, DateTimeOffset.UnixEpoch, archiveOnly: false).WithUploadIdentity();
        db.JobItems.Add(JobItemEntity.FromDomain(receipt));
        var witness = Sha256.FromSpan(Convert.FromHexString(new string('1', 64)));
        db.Set<ImportSourceCdReceiptEntity>().Add(new()
        {
            JobItemId = receipt.Id,
            SourceWitness = witness,
            CdSource = """{"proof": "legacy"}"""
        });
        await db.SaveChangesAsync();

        await database.ProvisionAsync();

        var upgraded = await db.Set<UploadJobEntity>().ToDictionaryAsync(row => row.Id);
        upgraded[busy.Id].Phase.ShouldBe("IngestingRoms");
        upgraded[busy.Id].FirstDeferralAt.ShouldBeNull();
        upgraded[busy.Id].DeferralCount.ShouldBe(0);
        upgraded[stillIngesting.Id].FirstDeferralAt.ShouldBe(DateTimeOffset.UnixEpoch);
        upgraded[stillIngesting.Id].DeferralCount.ShouldBe(1);
        var pending = await db.Set<ImportSourceCdRecoveryEntity>().SingleAsync();
        pending.SourceWitness.ShouldBe(witness);
        pending.JobId.ShouldBe(busy.Id);
        pending.ArchiveOnly.ShouldBeFalse();
        pending.CdSource.ShouldContain("legacy");

        UploadJob SeedUpload(string reason)
        {
            var job = UploadJob.Create("disc.chd", DateTimeOffset.UnixEpoch);
            job.Start("past-delivery", startedAt: DateTimeOffset.UnixEpoch);
            job.BeginClassification();
            job.SetDiscoveredFiles(dats: 0, roms: 1);
            job.BeginDatIngestion();
            job.BeginRomIngestion();
            job.RecordDeferral(reason, DateTimeOffset.UnixEpoch);
            db.Jobs.Add(UploadJobEntity.FromDomain(job));
            return job;
        }
    }

    [Fact]
    public async Task Provision_ExistingProfileAppearance_AddsNonUniqueRomLookupIndexesUsedByLookups()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync("20261128152745_ProfileAppearance");

        await database.ProvisionAsync();

        string[] indexes = await db.Database.SqlQueryRaw<string>("""
            SELECT indexdef AS "Value" FROM pg_indexes
            WHERE schemaname = 'romd' AND indexname IN ('IX_Roms_Sha1', 'IX_Roms_PreferredOutputId', 'IX_RepresentationOutputs_RomId')
            ORDER BY indexname
            """).ToArrayAsync();
        indexes.ShouldBe([
            """CREATE INDEX "IX_RepresentationOutputs_RomId" ON romd."RepresentationOutputs" USING btree ("RomId")""",
            """CREATE INDEX "IX_Roms_PreferredOutputId" ON romd."Roms" USING btree ("PreferredOutputId")""",
            """CREATE INDEX "IX_Roms_Sha1" ON romd."Roms" USING btree ("Sha1")"""
        ]);
        (await ExplainWithoutSequentialScansAsync(db, """SELECT "Id" FROM romd."Roms" WHERE "Sha1" = '\x0102030405060708090a0b0c0d0e0f1011121314'::bytea"""))
            .ShouldContain("IX_Roms_Sha1");
        (await ExplainWithoutSequentialScansAsync(db, """SELECT "Id" FROM romd."Roms" WHERE "PreferredOutputId" = 1"""))
            .ShouldContain("IX_Roms_PreferredOutputId");
        (await ExplainWithoutSequentialScansAsync(db, """SELECT "Id" FROM romd."RepresentationOutputs" WHERE "RomId" = 1"""))
            .ShouldContain("IX_RepresentationOutputs_RomId");
    }

    [Fact]
    public async Task Provision_ExistingBulkEnrichmentUnresolvedTitles_AddsNonUniqueRepresentationIndexesUsedByMediaFactReads()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync("20261130030920_BulkEnrichmentUnresolvedTitles");

        await database.ProvisionAsync();

        string[] indexes = await db.Database.SqlQueryRaw<string>("""
            SELECT indexdef AS "Value" FROM pg_indexes
            WHERE schemaname = 'romd' AND indexname IN ('IX_Verifications_RepresentationId', 'IX_VerificationOutputs_RepresentationId',
                'IX_RepresentationCreations_RepresentationId', 'IX_CdEncodingObservations_RepresentationId')
            ORDER BY indexname
            """).ToArrayAsync();
        indexes.ShouldBe([
            """CREATE INDEX "IX_CdEncodingObservations_RepresentationId" ON romd."CdEncodingObservations" USING btree ("RepresentationId")""",
            """CREATE INDEX "IX_RepresentationCreations_RepresentationId" ON romd."RepresentationCreations" USING btree ("RepresentationId")""",
            """CREATE INDEX "IX_VerificationOutputs_RepresentationId" ON romd."VerificationOutputs" USING btree ("RepresentationId")""",
            """CREATE INDEX "IX_Verifications_RepresentationId" ON romd."Verifications" USING btree ("RepresentationId")"""
        ]);
        (await ExplainWithoutSequentialScansAsync(db, """SELECT * FROM romd."Verifications" WHERE "RepresentationId" = ANY ('{1}'::integer[]) ORDER BY "ObservedAtUtcTicks","Id" """))
            .ShouldContain("IX_Verifications_RepresentationId");
        (await ExplainWithoutSequentialScansAsync(db, """SELECT * FROM romd."VerificationOutputs" WHERE "RepresentationId" = ANY ('{1}'::integer[])"""))
            .ShouldContain("IX_VerificationOutputs_RepresentationId");
        (await ExplainWithoutSequentialScansAsync(db, """SELECT * FROM romd."RepresentationCreations" WHERE "RepresentationId" = ANY ('{1}'::integer[]) ORDER BY "ComparedAtUtcTicks","Id" """))
            .ShouldContain("IX_RepresentationCreations_RepresentationId");
        (await ExplainWithoutSequentialScansAsync(db, """SELECT * FROM romd."CdEncodingObservations" WHERE "RepresentationId" = ANY ('{1}'::integer[])"""))
            .ShouldContain("IX_CdEncodingObservations_RepresentationId");
    }

    private static async Task<string> ExplainWithoutSequentialScansAsync(RomdDbContext db, string query)
    {
        await using var transaction = await db.Database.BeginTransactionAsync();
        await db.Database.ExecuteSqlRawAsync("SET LOCAL enable_seqscan = off");
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.Transaction = transaction.GetDbTransaction();
        command.CommandText = $"EXPLAIN {query}";
        await using var reader = await command.ExecuteReaderAsync();
        var plan = new List<string>();
        while (await reader.ReadAsync())
            plan.Add(reader.GetString(0));
        return string.Join('\n', plan);
    }

    [Fact]
    public async Task Provision_PreviousSchemaVersion_SeedsAnEmptySignInMessage()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync("20261118000000_SystemHardwareMetadata");

        await database.ProvisionAsync();

        (await new Romd.Persistence.Identity.SignInMessageReader(db).GetMessageAsync(default)).ShouldBeEmpty();
        (await db.Database.SqlQueryRaw<int>("SELECT version AS \"Value\" FROM romd.romd_schema").SingleAsync()).ShouldBe(PostgreSqlConfiguration.ExpectedSchemaVersion);
    }

    [Fact]
    public async Task Provision_PreviousSchemaVersion_AddsMediaPlacementColumnsAndConstraints()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync("20261118194850_SignInMessage");

        await database.ProvisionAsync();

        (await db.Database.SqlQueryRaw<string>("""
            SELECT column_name AS "Value" FROM information_schema.columns
            WHERE table_schema = 'romd' AND table_name = 'TitleMedia'
              AND column_name IN ('CatalogReleaseId','Region','Language','IsPreferred','ProviderAssetId')
            ORDER BY column_name
            """).ToArrayAsync()).ShouldBe(["CatalogReleaseId", "IsPreferred", "Language", "ProviderAssetId", "Region"]);
        (await db.Database.SqlQueryRaw<string>("""
            SELECT conname::text AS "Value" FROM pg_constraint
            WHERE conname IN ('CK_TitleMedia_PreferredPackaging', 'FK_TitleMedia_CatalogReleases_CatalogReleaseId')
            ORDER BY conname
            """).ToArrayAsync()).ShouldBe(["CK_TitleMedia_PreferredPackaging", "FK_TitleMedia_CatalogReleases_CatalogReleaseId"]);
        (await db.Database.SqlQueryRaw<int>("SELECT version AS \"Value\" FROM romd.romd_schema").SingleAsync()).ShouldBe(PostgreSqlConfiguration.ExpectedSchemaVersion);
    }

    [Fact]
    public async Task Provision_PreviousDatProjection_PreservesExistingRelationshipDeclarations()
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.GetService<IMigrator>().MigrateAsync("20261121200000_LibraryPublicationOutcome");
        db.Files.Add(new FileEntityPersistence { Id = 1, Sha256 = Sha256.Parse(new string('a', 64)), Size = 10, SizeOnDisk = 10 });
        db.DatFiles.Add(new DatFileEntity
        {
            Id = 1,
            Source = new DatSourceEntity
            {
                CatalogSource = new CatalogSourceEntity { Id = 1, Kind = "Dat", Status = "Active" }
            },
            Name = "Legacy DAT",
            Description = "Legacy DAT",
            Type = "NoIntro",
            OriginalFilename = "legacy.dat",
            FileId = 1,
            GameCount = 1
        });
        db.SourceEntries.Add(new SourceEntryEntity { Id = 1, CatalogSourceId = 1, EntryKey = "Clone", Name = "Clone" });
        await db.SaveChangesAsync();
        await db.Database.ExecuteSqlRawAsync("""
            INSERT INTO romd."DatGames"
                ("DatFileId", "SourceEntryId", "Name", "SearchDocument", "CloneOf", "RomOf", "CreatedAt", "CreatedByUserId")
            VALUES (1, 1, 'Clone', 'Clone', 'Parent', 'BIOS', 0, '00000000-0000-0000-0000-000000000000')
            """);

        await database.ProvisionAsync();

        var game = (await db.DatGames.SingleAsync()).ToDomain();
        game.CloneOf.ShouldBe("Parent");
        game.RomOf.ShouldBe("BIOS");
        game.DeclaredId.ShouldBeNull();
        game.CloneOfId.ShouldBeNull();
    }

    [Theory]
    [InlineData("20260903203657_PostgreSqlBaseline")]
    [InlineData("20261030010000_FreshMediaBaseline")]
    [InlineData("20261030020000_FreshMediaBaseline")]
    [InlineData("20261030030000_FreshMediaBaseline")]
    [InlineData("20261030040000_FreshMediaBaseline")]
    public async Task Provision_UnsupportedReceipt_RefusesWithoutChangingObjectsDataOrHistory(string receipt)
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.ExecuteSqlRawAsync("""
            CREATE SCHEMA romd;
            CREATE TABLE public."KeepMe" ("Value" text NOT NULL);
            INSERT INTO public."KeepMe" VALUES ('unchanged');
            CREATE TABLE romd."__EFMigrationsHistory" ("MigrationId" varchar(150) PRIMARY KEY,"ProductVersion" varchar(32) NOT NULL);
            INSERT INTO romd."__EFMigrationsHistory" VALUES ('20260903203657_PostgreSqlBaseline','10.0.13');
            """);
        await db.Database.ExecuteSqlAsync($"UPDATE romd.\"__EFMigrationsHistory\" SET \"MigrationId\" = {receipt}");
        string before = await SnapshotAsync(db);
        var history = (await db.Database.GetAppliedMigrationsAsync()).ToArray();
        var error = await Should.ThrowAsync<InvalidOperationException>(() => database.ProvisionAsync());
        error.Message.ShouldContain("unsupported ROMD schema");
        (await SnapshotAsync(db)).ShouldBe(before);
        (await db.Database.GetAppliedMigrationsAsync()).ShouldBe(history);
    }

    [Theory]
    [InlineData("table")]
    [InlineData("function")]
    [InlineData("enum")]
    public async Task Provision_UnversionedApplicationObjects_RefusesBeforeCreatingHistory(string kind)
    {
        await using var database = PostgreSqlTestDatabase.CreateEmpty();
        await using var db = database.CreateContext();
        await db.Database.ExecuteSqlRawAsync("""
            CREATE SCHEMA romd;
            CREATE TABLE public."KeepMe" ("Value" text NOT NULL);
            INSERT INTO public."KeepMe" VALUES ('unchanged');
            """);
        await db.Database.ExecuteSqlRawAsync(kind switch
        {
            "table" => "CREATE TABLE romd.legacy (value integer)",
            "function" => "CREATE FUNCTION romd.legacy() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
            "enum" => "CREATE TYPE romd.legacy AS ENUM ('existing')",
            _ => throw new ArgumentOutOfRangeException(nameof(kind))
        });
        string before = await SnapshotAsync(db);
        var error = await Should.ThrowAsync<InvalidOperationException>(() => database.ProvisionAsync());
        error.Message.ShouldContain("No schema changes were applied");
        (await SnapshotAsync(db)).ShouldBe(before);
        (await db.Database.GetAppliedMigrationsAsync()).ShouldBeEmpty();
    }

    [Fact]
    public async Task FreshMetadata_HasRequiredTaxonomyKeysNullableItemOutcomeAndCurrentEnrichmentContract()
    {
        await using var database = PostgreSqlTestDatabase.Create();
        await using var db = database.CreateContext();
        var requiredKeys = await db.Database.SqlQueryRaw<string>("""
            SELECT table_name AS "Value" FROM information_schema.columns WHERE table_schema = 'romd'
                AND table_name IN ('Regions','GameLanguages') AND column_name = 'CanonicalKey' AND is_nullable = 'NO'
            ORDER BY table_name
            """).ToArrayAsync();
        requiredKeys.ShouldBe(["GameLanguages", "Regions"]);
        (await db.Database.SqlQueryRaw<string>("""
            SELECT concat_ws(' | ',data_type,character_maximum_length,is_nullable) AS "Value" FROM information_schema.columns
            WHERE table_schema = 'romd' AND table_name = 'ArtworkCompletionItems' AND column_name = 'MetadataOutcome'
            """).SingleAsync()).ShouldBe("character varying | 20 | YES");
        var signatures = await db.Database.SqlQueryRaw<string>("""
            SELECT pg_get_function_result(p.oid) AS "Value" FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'romd' AND p.proname = 'enrichment_requirement_facts_set'
            """).ToArrayAsync();
        signatures.ShouldHaveSingleItem().ShouldBe("TABLE(\"TitleId\" integer, \"Kind\" integer, \"Subject\" text, \"Satisfied\" boolean, \"RequiresDecision\" boolean, \"Blocked\" boolean, \"Processing\" boolean, \"Cause\" text, \"SatisfiedBy\" text)");
    }

    private static Task<string> SnapshotAsync(RomdDbContext db) => db.Database.SqlQueryRaw<string>("""
        SELECT jsonb_build_object(
            'objects',(SELECT jsonb_agg(jsonb_build_array(c.relname,c.relkind) ORDER BY c.relname,c.relkind)
                FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'romd'),
            'functions',(SELECT jsonb_agg(pg_get_functiondef(p.oid) ORDER BY p.oid::regprocedure::text)
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'romd'),
            'types',(SELECT jsonb_agg(t.typname ORDER BY t.typname)
                FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'romd'),
            'data',(SELECT jsonb_agg(to_jsonb(k)) FROM public."KeepMe" k))::text AS "Value"
        """).SingleAsync();
}
