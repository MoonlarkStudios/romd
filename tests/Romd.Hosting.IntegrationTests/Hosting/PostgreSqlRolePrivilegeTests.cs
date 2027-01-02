using Romd.PostgreSql.TestSupport;
using Romd.Admin.Application.Source.Rom;
using Romd.Application.Common.Content;
using Romd.Persistence.MediaFacts;
using Hangfire;
using Hangfire.PostgreSql;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Npgsql;
using OpenIddict.EntityFrameworkCore;
using Romd.Admin.Application.Enrichment;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Hashing;
using Romd.Admin.Application.Source.Rom.Compressed;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Admin.Application.Storage.Files;
using Romd.Domain.Catalog;
using Romd.Domain.Hashing;
using Romd.Domain.Jobs;
using Romd.Domain.Libraries;
using Romd.Domain.Source.Rom;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Readiness;
using Romd.Infrastructure.Storage;
using Romd.Persistence;
using Romd.Persistence.Catalog;
using Romd.Persistence.Enrichment;
using Romd.Persistence.Entities;
using Romd.Persistence.Identity;
using Romd.Persistence.MetadataProviders;
using Romd.Persistence.Repositories;
using Romd.Persistence.Repositories.Reconciliation;
using Shouldly;
using Xunit;
using static Romd.Hosting.IntegrationTests.Hosting.HangfirePostgreSqlTestSupport;

namespace Romd.Hosting.IntegrationTests.Hosting;

/// <summary>
///     Runs deploy/postgres/init/10-romd-roles.sh in a real PostgreSQL 18 and proves the grant
///     model behaviourally: the worker provisions both schemas as romd_provisioner with romd_owner
///     owning every object, runtime roles get DML only and none of them can rewrite a published
///     schema version or the migration history, the consumer can read nothing but the published
///     Hangfire schema version, holds the exact application allow-list, and an admin
///     enqueue is executed by a worker under the runtime credentials.
/// </summary>
public sealed class PostgreSqlRolePrivilegeTests
{
    private const string InsufficientPrivilege = "42501";

    [Fact]
    public async Task RoleBootstrap_ProvisionerOwnsSchema_RuntimeRolesAreDmlOnly_AdminEnqueueRunsOnWorker()
    {
        await using RomdPostgreSqlContainer postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();

        await ProvisionAsync(postgres.ProvisionerConnectionString);

        await AssertHangfireObjectsOwnedByRomdOwnerAsync(postgres.BootstrapConnectionString);
        foreach (string runtime in postgres.RuntimeConnectionStrings)
        {
            await AssertCannotCreateAlterOrDropAsync(runtime);
        }

        await AssertConsumerReadsPublishedVersionOnlyAsync(postgres);
        await AssertReadinessProbeSeesPublishedVersionAsync(postgres.AdminConnectionString);
        await AssertReadinessProbeSeesPublishedVersionAsync(postgres.ConsumerConnectionString);
        await AssertAdminEnqueueIsExecutedByWorkerAsync(postgres);

        await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);
        await AssertApplicationObjectsOwnedByRomdOwnerAsync(postgres.BootstrapConnectionString);
        await AssertApplicationSchemaVersionReadableByEveryRuntimeRoleAsync(postgres);
        await AssertRomdSchemaDefaultsKeepConsumerReadOnlyAsync(postgres);
        await AssertWorkerAndAdminHaveApplicationDmlAsync(postgres);
        await AssertConsumerHoldsExactApplicationAllowListAsync(postgres.ConsumerConnectionString);
        await AssertSelectionReceiptsAreAppendOnlyAsync(postgres);
        await AssertMetadataProviderSettingsAreManagementOnlyAsync(postgres);
        await AssertConsumerWebAppProvisioningBoundaryAsync(postgres);
        await AssertDiscReferenceAdmissionIsWorkerOnlyAsync(postgres);
        await AssertMeasurementPublicationIsWorkerOnlyAsync(postgres);
        await AssertWorkerAndAdminCanAssessEnrichmentAsync(postgres);
        await AssertLibraryClaimsAreManagementOnlyAsync(postgres);
    }

    [Fact]
    public async Task LibraryClaims_ProvisioningCurrentRestore_ReappliesManagementPrivileges()
    {
        await using var postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
        await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);
        await using var schema = RuntimeContext(postgres.ProvisionerConnectionString);
        var history = (await schema.Database.GetAppliedMigrationsAsync()).ToArray();
        (await schema.Database.GetPendingMigrationsAsync()).ShouldBeEmpty();

        // A supported restore skips object ACLs, so functions get PostgreSQL's default PUBLIC EXECUTE.
        const string functions = """
            romd.mark_platform_library_materialization_changed(integer, boolean, bigint),
            romd.claim_library_materialization_revision(integer),
            romd.lock_platform_library_materialization_inputs(integer[])
            """;
        await ExecuteAsync(postgres.ProvisionerConnectionString, $"""
            REVOKE ALL ON FUNCTION {functions} FROM romd_admin, romd_worker;
            GRANT EXECUTE ON FUNCTION {functions} TO PUBLIC;
            """);
        const string consumerGrants = """
            SELECT has_function_privilege('romd.mark_platform_library_materialization_changed(integer, boolean, bigint)', 'EXECUTE')
              OR has_function_privilege('romd.claim_library_materialization_revision(integer)', 'EXECUTE')
              OR has_function_privilege('romd.lock_platform_library_materialization_inputs(integer[])', 'EXECUTE')
            """;
        Convert.ToBoolean(await ScalarAsync(postgres.ConsumerConnectionString, consumerGrants)).ShouldBeTrue();

        await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);

        (await schema.Database.GetAppliedMigrationsAsync()).ShouldBe(history);
        await AssertApplicationSchemaVersionReadableByEveryRuntimeRoleAsync(postgres);
        Convert.ToBoolean(await ScalarAsync(postgres.ConsumerConnectionString, consumerGrants)).ShouldBeFalse();
        await AssertLibraryClaimsAreManagementOnlyAsync(postgres);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FingerprintCache_AdminMutatesInputs_OnlyWorkerCanRefresh(bool restored)
    {
        await using var postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
        await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);
        if (restored)
        {
            await using var schema = RuntimeContext(postgres.ProvisionerConnectionString);
            var history = (await schema.Database.GetAppliedMigrationsAsync()).ToArray();
            (await schema.Database.GetPendingMigrationsAsync()).ShouldBeEmpty();
            // pg_restore --no-privileges creates these objects using romd_owner's default ACLs.
            await ExecuteAsync(postgres.ProvisionerConnectionString, """
                GRANT SELECT, INSERT, UPDATE, DELETE
                    ON romd."TitleIdentityFingerprints", romd."TitleIdentityFingerprintInvalidations",
                       romd."FreshTitleIdentityFingerprints" TO romd_admin, romd_worker;
                GRANT EXECUTE ON FUNCTION romd.title_identity_try_lock_refresh() TO PUBLIC;

                -- A repeat provision also replaces stray object and column grants.
                GRANT UPDATE ("Fingerprint") ON romd."TitleIdentityFingerprints" TO romd_consumer;
                GRANT UPDATE ("Fingerprint") ON romd."FreshTitleIdentityFingerprints" TO PUBLIC;
                GRANT UPDATE ("WriterXid") ON romd."TitleIdentityFingerprintInvalidations" TO romd_admin;
                GRANT EXECUTE ON FUNCTION romd.title_identity_try_lock_refresh() TO romd_admin, romd_consumer;
                """);
            Convert.ToBoolean(await ScalarAsync(postgres.AdminConnectionString, """
                SELECT has_table_privilege('romd."TitleIdentityFingerprints"', 'UPDATE')
                    AND has_function_privilege('romd.title_identity_try_lock_refresh()', 'EXECUTE')
                """)).ShouldBeTrue();
            Convert.ToBoolean(await ScalarAsync(postgres.ConsumerConnectionString, """
                SELECT has_column_privilege('romd."TitleIdentityFingerprints"', 'Fingerprint', 'UPDATE')
                """)).ShouldBeTrue();

            await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);

            (await schema.Database.GetAppliedMigrationsAsync()).ShouldBe(history);
            await AssertApplicationSchemaVersionReadableByEveryRuntimeRoleAsync(postgres);
        }
        await using var admin = RuntimeContext(postgres.AdminConnectionString);
        var platform = new PlatformEntity { Name = "Fingerprint probe", ShortName = "fingerprint-probe" };
        admin.Platforms.Add(platform);
        await admin.SaveChangesAsync();
        var title = new TitleEntity
        {
            PlatformId = platform.Id,
            Name = "Fingerprint probe",
            NormalizedName = "fingerprint probe",
            EnrichmentStatus = "None",
            CreatedAt = DateTimeOffset.UtcNow
        };
        admin.Titles.Add(title);
        await admin.SaveChangesAsync();

        const string cache = """romd."TitleIdentityFingerprints" """;
        const string invalidations = """romd."TitleIdentityFingerprintInvalidations" """;
        const string fresh = """romd."FreshTitleIdentityFingerprints" """;
        const string refreshLock = "SELECT romd.title_identity_try_lock_refresh()";
        foreach (string reader in new[] { postgres.AdminConnectionString, postgres.ConsumerConnectionString })
        {
            await AssertDeniedAsync(reader, $"""UPDATE {cache} SET "Fingerprint" = 'forged'""");
            await AssertDeniedAsync(reader, $"""
                INSERT INTO {cache} ("TitleId", "PolicyVersion", "Fingerprint", "HasDatMatches")
                VALUES ({title.Id}, 'forged', 'forged', false)
                """);
            await AssertDeniedAsync(reader, $"DELETE FROM {cache}");
            await AssertDeniedAsync(reader, $"DELETE FROM {invalidations}");
            await AssertDeniedAsync(reader, $"""UPDATE {invalidations} SET "WriterXid" = pg_current_xact_id()""");
            await AssertDeniedAsync(reader, $"""UPDATE {fresh} SET "Fingerprint" = 'forged'""");
            await AssertDeniedAsync(reader, refreshLock);
        }
        await AssertDeniedAsync(postgres.ConsumerConnectionString, $"""
            INSERT INTO {invalidations} ("TitleId", "WriterXid") VALUES ({title.Id}, pg_current_xact_id())
            """);
        await AssertDeniedAsync(postgres.ConsumerConnectionString, $"""
            INSERT INTO {cache} ("TitleId") VALUES ({title.Id})
            """);

        await AssertDeniedAsync(postgres.WorkerConnectionString, $"DELETE FROM {cache}");
        await AssertDeniedAsync(postgres.WorkerConnectionString, $"""UPDATE {cache} SET "TitleId" = "TitleId" """);
        await AssertDeniedAsync(postgres.WorkerConnectionString, $"""
            INSERT INTO {cache} ("TitleId", "PolicyVersion", "Fingerprint", "HasDatMatches")
            VALUES ({title.Id}, 'forged', 'forged', false)
            """);
        await using var worker = RuntimeContext(postgres.WorkerConnectionString);
        string consumer = postgres.ConsumerConnectionString;
        string fingerprintSql = $"SELECT romd.provider_identity_fingerprint({title.Id}, '{ProviderIdentityPolicy.Version}')";
        string original = Convert.ToString(await ScalarAsync(consumer, fingerprintSql)).ShouldNotBeNull();
        await RefreshAsync(worker, title.Id);
        Convert.ToString(await ScalarAsync(consumer, $"""SELECT "Fingerprint" FROM {fresh}""")).ShouldBe(original);

        await admin.Titles.Where(value => value.Id == title.Id)
            .ExecuteUpdateAsync(update => update.SetProperty(value => value.Name, "Renamed fingerprint probe"));
        Convert.ToInt32(await ScalarAsync(consumer, $"SELECT count(*) FROM {invalidations}")).ShouldBe(1);
        Convert.ToInt32(await ScalarAsync(consumer, $"SELECT count(*) FROM {fresh}")).ShouldBe(0);
        string updated = Convert.ToString(await ScalarAsync(consumer, fingerprintSql)).ShouldNotBeNull();
        updated.ShouldNotBe(original);
        await RefreshAsync(worker, title.Id);
        Convert.ToInt32(await ScalarAsync(consumer, $"SELECT count(*) FROM {invalidations}")).ShouldBe(0);
        Convert.ToString(await ScalarAsync(consumer, $"""SELECT "Fingerprint" FROM {fresh}""")).ShouldBe(updated);

        (await admin.Titles.Where(value => value.Id == title.Id).ExecuteDeleteAsync()).ShouldBe(1);
        Convert.ToInt32(await ScalarAsync(consumer, $"SELECT count(*) FROM {cache}")).ShouldBe(0);
        await using var systemDelete = await admin.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
        (await admin.Platforms.Where(value => value.Id == platform.Id).ExecuteDeleteAsync()).ShouldBe(1);
        await systemDelete.CommitAsync();

        static async Task RefreshAsync(RomdDbContext db, int titleId)
        {
            await using var transaction = await db.Database.BeginTransactionAsync();
            var batch = (await new ProviderIdentityFingerprintRefreshStore(db).TryRefreshStagedAsync(0, 1, default)).ShouldNotBeNull();
            batch.LastTitleId.ShouldBe(titleId);
            batch.RefreshedTitles.ShouldBe(1);
            await transaction.CommitAsync();
        }
    }

    [Fact]
    public async Task LibraryPublication_WorkerRoleCanStageTemporaryTables_CommitDropsThem()
    {
        await using var postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
        await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);
        await using var worker = RuntimeContext(postgres.WorkerConnectionString);
        await worker.Database.OpenConnectionAsync();
        var library = LibraryEntity.FromDomain(Library.CreateNew("Worker publication", new(), now: DateTimeOffset.UnixEpoch));
        worker.Libraries.Add(library);
        await worker.SaveChangesAsync();

        const string stagingTableCount = """
            SELECT (to_regclass('pg_temp.romd_publication_titles') IS NOT NULL)::int
                + (to_regclass('pg_temp.romd_publication_releases') IS NOT NULL)::int AS "Value"
            """;
        await using (var transaction = await worker.Database.BeginTransactionAsync())
        {
            var repository = new LibraryRepository(worker);
            (await repository.StageMaterializedProjectionsAndActivateAsync(
                library.Id, new MaterializedLibraryProjection([], []), 0, library.MaterializationRevision)).ShouldBeTrue();
            (await worker.Database.SqlQueryRaw<int>(stagingTableCount).SingleAsync()).ShouldBe(2);
            await transaction.CommitAsync();
        }

        (await worker.Database.SqlQueryRaw<int>(stagingTableCount).SingleAsync()).ShouldBe(0);
        (await worker.Libraries.Select(row => row.MaterializationGeneration).SingleAsync()).ShouldBe(1);
    }

    [Fact]
    public async Task DiscReference_WorkerRetainsExactRawBody_ReferenceFactsRemainImmutable()
    {
        await using RomdPostgreSqlContainer postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
        await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);
        Convert.ToString(await ScalarAsync(postgres.WorkerConnectionString, "SELECT current_user")).ShouldBe("romd_worker");

        // Exact synthetic raw custody only; no external-reference or media qualification.
        const string referenceId = "11111111-2222-3333-4444-555555555555";
        const string referenceTable = "romd.\"RomDiscMediaReferences\"";
        await ExecuteAsync(postgres.WorkerConnectionString, """
            INSERT INTO romd."RomDiscMediaReferences"
                ("Id", "System", "Media", "FileCount", "LogicalBytes", "Sha1", "Md5", "Crc32",
                 "RawReferenceBytes", "RawReferenceSha256", "ReferenceSource", "ParserProfile",
                 "AcceptedSourceProvenance", "RetrievedAtUtcTicks", "RawBody")
            VALUES ('11111111-2222-3333-4444-555555555555', 'PlayStation2', 'Dvd5', 1, 131072,
                decode(repeat('01',20),'hex'), decode(repeat('02',16),'hex'), 4294967295,
                3, sha256(decode('0100ff','hex')), 'https://example.test/reference/42',
                'synthetic-reference/v1', 'role-test/v1', 621355968000001234, decode('0100ff','hex'))
            """);
        string referenceBefore = Convert.ToString(await ScalarAsync(postgres.WorkerConnectionString,
            $"SELECT to_jsonb(reference)::text FROM {referenceTable} reference WHERE \"Id\" = '{referenceId}'")).ShouldNotBeNull();
        Convert.ToInt32(await ScalarAsync(postgres.WorkerConnectionString, """
            SELECT count(*) FROM romd."RomDiscMediaReferences"
            WHERE "Id" = '11111111-2222-3333-4444-555555555555' AND "Crc32" = 4294967295
                AND "LogicalBytes" = 131072 AND "RawReferenceBytes" = 3
                AND "RawBody" = decode('0100ff','hex') AND "RawReferenceSha256" = sha256("RawBody")
            """)).ShouldBe(1);
        foreach ((string runtime, string role) in new[]
                 {
                     (postgres.WorkerConnectionString, "romd_worker"),
                     (postgres.AdminConnectionString, "romd_admin"),
                     (postgres.ConsumerConnectionString, "romd_consumer")
                 })
        {
            Convert.ToString(await ScalarAsync(runtime, "SELECT current_user")).ShouldBe(role);
            foreach (string privilege in new[] { "SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER" })
                Convert.ToBoolean(await ScalarAsync(runtime,
                        $"SELECT has_table_privilege(current_user, '{referenceTable}', '{privilege}')"))
                    .ShouldBe(role == "romd_worker" && (privilege is "SELECT" or "INSERT"), $"{role} {privilege}");
            Convert.ToBoolean(await ScalarAsync(runtime, """
                SELECT count(*) = 15 AND bool_and(
                    has_column_privilege(current_user, 'romd."RomDiscMediaReferences"', attribute.attname, 'SELECT') = (current_user = 'romd_worker')
                    AND has_column_privilege(current_user, 'romd."RomDiscMediaReferences"', attribute.attname, 'INSERT') = (current_user = 'romd_worker')
                    AND has_column_privilege(current_user, 'romd."RomDiscMediaReferences"', attribute.attname, 'UPDATE')
                        = (current_user = 'romd_worker' AND attribute.attname = 'Id'))
                FROM pg_attribute attribute WHERE attribute.attrelid = 'romd."RomDiscMediaReferences"'::regclass
                    AND attribute.attnum > 0 AND NOT attribute.attisdropped
                """)).ShouldBeTrue($"{role} exact column privileges");
            if (role == "romd_worker")
                continue;
            await AssertDeniedAsync(runtime, $"SELECT \"Id\" FROM {referenceTable} WHERE \"Id\" = '{referenceId}' FOR SHARE");
            await AssertDeniedAsync(runtime, $"UPDATE {referenceTable} SET \"Id\" = \"Id\" WHERE \"Id\" = '{referenceId}'");
        }
        var immutable = await Should.ThrowAsync<PostgresException>(() => ExecuteAsync(postgres.WorkerConnectionString,
            $"UPDATE {referenceTable} SET \"Id\" = \"Id\" WHERE \"Id\" = '{referenceId}'"));
        immutable.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
        immutable.MessageText.ShouldBe("Retained disc references are immutable");
        await AssertDeniedAsync(postgres.WorkerConnectionString, $"UPDATE {referenceTable} SET \"FileCount\" = 2 WHERE \"Id\" = '{referenceId}'");
        await AssertDeniedAsync(postgres.WorkerConnectionString, $"DELETE FROM {referenceTable} WHERE \"Id\" = '{referenceId}'");
        await AssertDeniedAsync(postgres.WorkerConnectionString, $"ALTER TABLE {referenceTable} DISABLE TRIGGER rom_disc_reference_guard");
        Convert.ToString(await ScalarAsync(postgres.WorkerConnectionString,
            $"SELECT to_jsonb(reference)::text FROM {referenceTable} reference WHERE \"Id\" = '{referenceId}'")).ShouldBe(referenceBefore);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LogicalObservation_WorkerPublishesImmutableFacts_SourceCollectionRetainsThemUntilRomDeletion(bool chd)
    {
        await using RomdPostgreSqlContainer postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
        await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);
        var identity = new RomLogicalIdentity(131072, Sha256.Parse(new string('a', 64)), Sha1.Parse(new string('d', 40)),
            Md5.Parse(new string('e', 32)), Crc32.FromUInt32(0));
        var observedAt = DateTimeOffset.UnixEpoch.AddTicks(1234);
        var overall = Sha1.Parse(new string('f', 40));
        var container = MediaFactFixtures.Chd(identity.Size, 16384, 2048, [0x7a6c6962, 0x6c7a6d61, 0x68756666, 0x7a737464],
            identity.Sha1, overall, [new(0x44564420, 1, new byte[] { 0 })]);
        var originalProof = MediaFactFixtures.WholeMeasurement(Guid.NewGuid(), identity.Sha256, identity.Size, identity,
            RomContainerFacts.Identity.Instance, new RomDecoderIdentity.Managed("role-fixture-hasher/v1"), "identity/v1",
            "role-fixture-verifier/v1", observedAt, null, null);
        var chdProof = MediaFactFixtures.WholeMeasurement(Guid.NewGuid(), Sha256.Parse(new string('b', 64)), 4096, identity,
            container, new RomDecoderIdentity.Native(new("linux-arm64", overall, 1)), "chd-logical/v1",
            "role-fixture-verifier/v1", observedAt, identity.Sha1, overall);
        int romId, sourceRepresentationId, sourceOutputId, keeperOutputId;
        Guid sourceProofId;
        var boot = MediaFactFixtures.Ps2Boot(identity.Size, "role-fixture-boot/v1");
        var observation = MediaFactFixtures.ObservePs2(Guid.NewGuid(), identity, new byte[32], boot,
            "logical-inspection/v1", boot.InspectorBuild, observedAt.AddTicks(43));
        await using (var worker = RuntimeContext(postgres.WorkerConnectionString))
        {
            var original = new FileEntityPersistence { Sha256 = identity.Sha256, Size = identity.Size, SizeOnDisk = identity.Size };
            var artifact = new FileEntityPersistence { Sha256 = chdProof.ArtifactSha256, Size = 4096, SizeOnDisk = 4096 };
            worker.Files.AddRange(original, artifact);
            await worker.SaveChangesAsync();
            await using var transaction = await worker.Database.BeginTransactionAsync();
            var published = await worker.CreatePreferredMeasuredWholeAsync("role-probe.iso", original.Id,
                RomContainerFacts.Identity.Instance, originalProof, Guid.NewGuid(), observedAt, CancellationToken.None);
            romId = published.RomId;
            var encoded = await worker.StageMeasuredWholeAsync(artifact.Id, container, chdProof,
                new(RomOutputSelector.Whole.Instance, romId, false), CancellationToken.None);
            var source = chd ? encoded : published.Graph;
            var keeper = chd ? published.Graph : encoded;
            sourceRepresentationId = source.Id;
            sourceOutputId = source.Outputs.Single().Id;
            sourceProofId = source.Verifications.Single().Id;
            keeperOutputId = keeper.Outputs.Single().Id;
            (await MediaTestServices.CreateObservationStore(worker).StageAsync(romId,
                new(source.Id, sourceOutputId, source.FileId, sourceProofId), observation)).IsError.ShouldBeFalse();
            Convert.ToInt32(await ScalarAsync(postgres.WorkerConnectionString,
                """SELECT count(*) FROM romd."LogicalInspections" """)).ShouldBe(0);
            await transaction.CommitAsync();
        }
        foreach (string table in new[] { "LogicalInspections", "Ps2BootObservations" })
        {
            string qualified = $"romd.\"{table}\"";
            foreach (string runtime in postgres.RuntimeConnectionStrings)
            {
                Convert.ToInt32(await ScalarAsync(runtime, $"SELECT count(*) FROM {qualified}")).ShouldBe(1);
                await AssertDeniedAsync(runtime, $"TRUNCATE {qualified}");
            }
            foreach (string runtime in new[] { postgres.AdminConnectionString, postgres.ConsumerConnectionString })
            {
                await AssertDeniedAsync(runtime, $"INSERT INTO {qualified} SELECT * FROM {qualified}");
                await AssertDeniedAsync(runtime, $"DELETE FROM {qualified}");
            }
        }
        var immutable = await Should.ThrowAsync<PostgresException>(() => ExecuteAsync(postgres.WorkerConnectionString,
            """UPDATE romd."Ps2BootObservations" SET "EntryPoint" = "EntryPoint" + 4"""));
        immutable.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
        await using (var worker = RuntimeContext(postgres.WorkerConnectionString))
        await using (var transaction = await worker.Database.BeginTransactionAsync())
        {
            var repository = MediaTestServices.CreateRomRepository(worker);
            await repository.LockRepresentationSetAsync(romId);
            await repository.SetPreferredRepresentationStagedAsync(romId, keeperOutputId);
            await repository.ReleaseRepresentationsStagedAsync(romId, [sourceOutputId]);
            await transaction.CommitAsync();
        }
        Convert.ToBoolean(await ScalarAsync(postgres.WorkerConnectionString,
            $"SELECT romd.delete_unowned_media_representation({sourceRepresentationId})")).ShouldBeTrue();
        await using (var observer = RuntimeContext(postgres.WorkerConnectionString))
        {
            var content = (await MediaTestServices.CreateContentCatalog(observer).FindByRomIdAsync(romId)).ShouldNotBeNull();
            var retained = content.Inspections.ShouldHaveSingleItem();
            retained.SameObservation(observation).ShouldBeTrue();
            retained.Identity.Crc32.IsEmpty.ShouldBeFalse();
            retained.Layout.ShouldBe(boot);
            (await observer.Verifications.AnyAsync(row => row.Id == sourceProofId)).ShouldBeFalse();
        }
        await using (var admin = RuntimeContext(postgres.AdminConnectionString))
            await MediaTestServices.CreateRomRepository(admin).DeleteAsync(romId);
        Convert.ToInt32(await ScalarAsync(postgres.WorkerConnectionString,
            """SELECT count(*) FROM romd."LogicalInspections" """)).ShouldBe(0);
        Convert.ToInt32(await ScalarAsync(postgres.WorkerConnectionString,
            """SELECT count(*) FROM romd."Ps2BootObservations" """)).ShouldBe(0);
        await using var final = RuntimeContext(postgres.WorkerConnectionString);
        (await final.Files.CountAsync()).ShouldBe(2); // Graph cleanup does not delete CAS ledger rows.
    }

    [Fact]
    public async Task ReconciliationExecutionTables_WorkerOwnsDml_ApiRolesCannotManufactureCustodyOrOutcomes()
    {
        await using var postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
        await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);
        await AssertApplicationSchemaVersionReadableByEveryRuntimeRoleAsync(postgres);
        string[] tables = ["MediaReconciliationAttempts","MediaReconciliationInputs","MediaReconciliationPins",
            "MediaReconciliationFailures","MediaReconciliationOutcomes","MediaReconciliationSelectionItems"];
        string[] privileges = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
        foreach (string name in tables)
        {
            string table = $"romd.\"{name}\"";
            foreach ((string connection, string role) in new[]
            {
                (postgres.WorkerConnectionString,"romd_worker"),(postgres.AdminConnectionString,"romd_admin"),
                (postgres.ConsumerConnectionString,"romd_consumer")
            })
            {
                Convert.ToString(await ScalarAsync(connection, "SELECT current_user")).ShouldBe(role);
                foreach (string privilege in privileges)
                    Convert.ToBoolean(await ScalarAsync(connection, $"SELECT has_table_privilege(current_user, '{table}', '{privilege}')"))
                        .ShouldBe(privilege == "SELECT" || role == "romd_worker" && privilege is "INSERT" or "UPDATE" or "DELETE", $"{role} {name} {privilege}");
                if (role != "romd_worker")
                {
                    await AssertDeniedAsync(connection, $"INSERT INTO {table} (\"JobId\") SELECT NULL::uuid WHERE false".Replace("(\"JobId\")", name == "MediaReconciliationSelectionItems" ? "(\"SelectionJobId\")" : "(\"JobId\")", StringComparison.Ordinal));
                    await AssertDeniedAsync(connection, $"DELETE FROM {table} WHERE false");
                }
                await AssertDeniedAsync(connection, $"TRUNCATE {table}");
                await AssertDeniedAsync(connection, $"ALTER TABLE {table} ADD COLUMN forbidden integer");
                await AssertDeniedAsync(connection, $"DROP TABLE {table}");
            }
            Convert.ToInt32(await ScalarAsync(postgres.BootstrapConnectionString, $"""
                SELECT count(*) FROM pg_class relation JOIN pg_namespace n ON n.oid = relation.relnamespace
                CROSS JOIN LATERAL aclexplode(COALESCE(relation.relacl,acldefault('r',relation.relowner))) acl
                WHERE n.nspname = 'romd' AND relation.relname = '{name}' AND acl.grantee = 0
                """)).ShouldBe(0);
            Convert.ToInt32(await ScalarAsync(postgres.WorkerConnectionString, $"SELECT count(*) FROM {table}")).ShouldBe(0);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ImportSourceIndex_MigratedOrProvisioned_OnlyWorkerHasAccessAndAdminRomDeleteCascades(bool provision)
    {
        await using var postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
        var options = new DbContextOptionsBuilder<RomdDbContext>();
        PostgreSqlConfiguration.Configure(options, postgres.ProvisionerConnectionString);
        options.UseOpenIddict();
        await using (var db = new RomdDbContext(options.Options))
            await db.Database.MigrateAsync();
        if (provision)
        {
            // Prove startup removes privileges that have changed since the migration.
            await ExecuteAsync(postgres.BootstrapConnectionString, """
                GRANT SELECT ON romd."ImportSourceEntries", romd."ImportSourceEntryRoms", romd."ImportSourceCdReceipts",
                    romd."ImportSourceCdRecoveries" TO romd_admin, romd_consumer;
                """);
            Convert.ToInt32(await ScalarAsync(postgres.AdminConnectionString, """SELECT count(*) FROM romd."ImportSourceEntries" """))
                .ShouldBe(0);
            await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);
        }
        string[] privileges = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
        foreach (string name in new[] { "ImportSourceEntries", "ImportSourceEntryRoms", "ImportSourceCdReceipts", "ImportSourceCdRecoveries" })
        {
            string table = $"romd.\"{name}\"";
            foreach ((string connection, string role) in new[]
            {
                (postgres.WorkerConnectionString, "romd_worker"), (postgres.AdminConnectionString, "romd_admin"),
                (postgres.ConsumerConnectionString, "romd_consumer")
            })
            {
                Convert.ToString(await ScalarAsync(connection, "SELECT current_user")).ShouldBe(role);
                foreach (string privilege in privileges)
                    Convert.ToBoolean(await ScalarAsync(connection, $"SELECT has_table_privilege(current_user, '{table}', '{privilege}')"))
                        .ShouldBe(role == "romd_worker" && privilege is "SELECT" or "INSERT" or "UPDATE" or "DELETE", $"{role} {name} {privilege}");
                if (role != "romd_worker")
                {
                    await AssertDeniedAsync(connection, $"SELECT count(*) FROM {table}");
                    await AssertDeniedAsync(connection, $"DELETE FROM {table} WHERE false");
                }
                await AssertDeniedAsync(connection, $"TRUNCATE {table}");
                await AssertDeniedAsync(connection, $"ALTER TABLE {table} ADD COLUMN forbidden integer");
                await AssertDeniedAsync(connection, $"DROP TABLE {table}");
            }
        }
        // The index reads only a logical ROM's Id, so these rows skip the media fact graph.
        await ExecuteAsync(postgres.BootstrapConnectionString, """
            SET session_replication_role = replica;
            INSERT INTO romd."Roms" ("Id","OriginalFilename","ContentSha256","ContentSize","Sha1","Md5","Crc32","CreatedAt","CreatedByUserId")
            SELECT n,'game-'||n||'.rom',sha256(('content-'||n)::bytea),1,substring(sha256(('sha1-'||n)::bytea) for 20),decode(md5('md5-'||n),'hex'),int4send(n),0,'00000000-0000-0000-0000-000000000000'::uuid
            FROM generate_series(1,2) n;
            SET session_replication_role = DEFAULT;
            """);
        var fingerprint = ImportSourceFingerprint.From(1, DateTime.UnixEpoch.AddDays(1), 17, 7, 9, inodesAreStable: true).ShouldNotBeNull();
        ImportSourceProbe[] probes = [new("/imports/pack.zip", fingerprint), new("/imports/loose.sfc", fingerprint)];
        await using var worker = RuntimeContext(postgres.WorkerConnectionString);
        var index = new ImportSourceIndex(worker);

        // Recording holds a key-share lock on each ROM, which needs the worker's own grants on Roms.
        await index.RecordAsync(Guid.NewGuid(),
        [
            new("/imports/pack.zip", "imports/pack.zip", fingerprint, [new("pack/a.sfc", 1), new("pack/b.sfc", 2)], true),
            new("/imports/loose.sfc", "imports/loose.sfc", fingerprint, [ImportSourceMember.LooseFile(2)], true)
        ], default);
        (await index.FindUnchangedAsync(probes, default)).Count.ShouldBe(2);

        // The admin host deletes ROMs and holds nothing on the index; the cascade runs as the table owner.
        await ExecuteAsync(postgres.AdminConnectionString, "DELETE FROM romd.\"Roms\" WHERE \"Id\" = 1");

        (await index.FindUnchangedAsync(probes, default)).Keys.ShouldBe(["/imports/loose.sfc"]);
        Convert.ToInt32(await ScalarAsync(postgres.WorkerConnectionString, "SELECT count(*) FROM romd.\"ImportSourceEntryRoms\"")).ShouldBe(2);
    }

    [Fact]
    public async Task CatalogCdLayoutBindings_WorkerPublishesImmutableBindings_ApiRolesOnlyRead()
    {
        await using var postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
        await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);
        await AssertApplicationSchemaVersionReadableByEveryRuntimeRoleAsync(postgres);
        const string table = "romd.\"CatalogCdLayoutBindings\"";
        foreach ((string connection, string role) in new[]
        {
            (postgres.WorkerConnectionString, "romd_worker"), (postgres.AdminConnectionString, "romd_admin"),
            (postgres.ConsumerConnectionString, "romd_consumer")
        })
        {
            foreach (string privilege in new[] { "SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER" })
                Convert.ToBoolean(await ScalarAsync(connection, $"SELECT has_table_privilege(current_user, '{table}', '{privilege}')"))
                    .ShouldBe(privilege == "SELECT" || role == "romd_worker" && privilege is "INSERT" or "DELETE", $"{role} {privilege}");
            Convert.ToBoolean(await ScalarAsync(connection, $"SELECT has_column_privilege(current_user, '{table}', 'Id', 'UPDATE')"))
                .ShouldBe(role == "romd_worker", $"{role} binding row lock");
            foreach (string privilege in new[] { "SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER" })
                Convert.ToBoolean(await ScalarAsync(connection, $"""SELECT has_table_privilege(current_user,'romd."CurrentCatalogCdLayoutBindings"','{privilege}')"""))
                    .ShouldBe(privilege == "SELECT", $"{role} current-layout view {privilege}");
            await AssertDeniedAsync(connection, $"UPDATE {table} SET \"GeneratorProfile\" = 'forged' WHERE false");
            await AssertDeniedAsync(connection, $"TRUNCATE {table}");
            await AssertDeniedAsync(connection, $"ALTER TABLE {table} ADD COLUMN forbidden integer");
            await AssertDeniedAsync(connection, $"DROP TABLE {table}");
            if (role != "romd_worker")
            {
                await AssertDeniedAsync(connection, $"SELECT 1 FROM {table} FOR NO KEY UPDATE");
                await AssertDeniedAsync(connection, $"INSERT INTO {table} (\"Id\") SELECT 0 WHERE false");
                await AssertDeniedAsync(connection, $"DELETE FROM {table} WHERE false");
            }
            Convert.ToInt32(await ScalarAsync(connection, $"SELECT count(*) FROM {table}")).ShouldBe(0);
        }
    }

    [Fact]
    public async Task CatalogCdLayoutBindings_RuntimeRoles_PublishReadAndCascadeWithinTheirAuthorizedBoundaries()
    {
        await using var postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
        await ProvisionApplicationSchemaAsync(postgres.ProvisionerConnectionString);
        var bin = MediaFactFixtures.Identity(new byte[4 * 2352]);
        var cue = MediaFactFixtures.Identity("generated descriptor"u8);
        var expected = MediaFactFixtures.Identity("original descriptor bytes"u8);
        var artifactHash = Sha256.Parse(new string('b', 64));
        var replacementHash = Sha256.Parse(new string('c', 64));
        var observed = DateTimeOffset.UnixEpoch.AddDays(1);
        await using (var bootstrap = RuntimeContext(postgres.BootstrapConnectionString))
        {
            bootstrap.Platforms.Add(new()
            {
                Id = 1,
                Name = "Fixture",
                Ownership = Romd.Domain.ReferenceData.ReferenceOwnership.Romd,
                BuiltInVersion = 1,
                BaseName = "Fixture",
                BaseCompactLabel = "FX",
                ShortName = "fixture",
                CanonicalKey = "fixture"
            });
            bootstrap.Titles.Add(new() { Id = 1, PlatformId = 1, Name = "Fixture", NormalizedName = "fixture", EnrichmentStatus = "Completed" });
            bootstrap.CatalogReleases.Add(new() { Id = 1, PlatformId = 1, CatalogTitleId = 1, Fingerprint = "sha1:fixture", Name = "Fixture" });
            bootstrap.CatalogReleaseFiles.AddRange(
                new() { Id = 1, CatalogReleaseId = 1, FileFingerprint = "bin", Name = "track.bin", Size = bin.Size, Sha1 = bin.Sha1, Md5 = bin.Md5, Crc = bin.Crc32 },
                new() { Id = 2, CatalogReleaseId = 1, FileFingerprint = "cue", Name = "disc.cue", Size = expected.Size, Sha1 = expected.Sha1, Md5 = expected.Md5, Crc = expected.Crc32 });
            bootstrap.Files.AddRange(new() { Id = 1, Sha256 = artifactHash, Size = 512, SizeOnDisk = 512 },
                new() { Id = 2, Sha256 = cue.Sha256, Size = cue.Size, SizeOnDisk = cue.Size },
                new() { Id = 3, Sha256 = replacementHash, Size = 513, SizeOnDisk = 513 });
            await bootstrap.SaveChangesAsync();
        }
        int representationId;
        int binRomId;
        int bindingId;
        var bindingRevision = Guid.NewGuid();
        var requirement = new CatalogDescriptorRequirement(2, 1, "sha1:fixture", "cue", "disc.cue", expected.Size, expected.Sha1, expected.Md5, expected.Crc32);
        var placement = new RomCdTrack(1, 0, 4, RomCdTrackKind.Mode2Raw);
        var container = MediaFactFixtures.Chd(4 * 2448, 4 * 2448, 2448, [0, 0, 0, 0], Sha1.Parse(new string('c', 40)),
            Sha1.Parse(new string('d', 40)), [new(0x43485432, 1, "TRACK:1 TYPE:MODE2_RAW"u8)]);
        var decoder = new RomChdDecoderBuild("linux-x64", Sha1.Parse(new string('a', 40)), 2);
        RomCdFileIdentity Cd(RomLogicalIdentity identity) => new(identity.Size, identity.Sha256, identity.Sha1, identity.Md5, identity.Crc32);
        var manifest = new RomReconstructionManifest.CdTracks(4, [placement],
            [new RomCdBinMember("track.bin", Cd(bin), Cd(bin), [1]), new RomCdStoredMember("disc.cue", Cd(cue), RomCdStoredRole.Cue)]);
        await using (var worker = RuntimeContext(postgres.WorkerConnectionString))
        await using (var transaction = await worker.Database.BeginTransactionAsync())
        {
            var store = new CatalogCdLayoutStore(worker);
            (await store.LockScopeAsync(requirement, CancellationToken.None)).ShouldBeTrue();
            var publisher = new MediaFactPublisher(worker);
            binRomId = await publisher.CreateLogicalAsync("track.bin", bin, Guid.Empty, observed);
            var proof = new RomRepresentationVerification(Guid.NewGuid(), artifactHash, 512, new RomDecoderIdentity.Native(decoder),
                "fixture-inspection", "fixture-verifier", observed, [new(new RomOutputSelector.Member(0), bin)], container,
                container.StoredRawSha1, container.StoredOverallSha1);
            var graph = await publisher.PublishAsync(1, container, manifest, proof, [new(new RomOutputSelector.Member(0), binRomId, true)], [new(1, 2, cue.Sha256, cue.Size)]);
            representationId = graph.Id;
            var binding = await store.PublishAsync(new(bindingRevision, requirement, graph.Id, 1, "fixture-generator/v1", observed), CancellationToken.None);
            binding.IsError.ShouldBeFalse();
            bindingId = binding.Value;
            await transaction.CommitAsync();
        }
        var cachedSource = new ImportSourceCd(new(ImportSourceCdBinding.From(requirement), 1, ["fixture"], ["track.bin"],
            manifest.LayoutFingerprint().ToString()), [new("track.bin", binRomId)]);
        (await ReadReuseAsync()).ShouldBe(ImportSourceCdReuse.Reusable);
        await using (var worker = RuntimeContext(postgres.WorkerConnectionString))
        await using (var transaction = await worker.Database.BeginTransactionAsync())
        {
            await worker.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(9415, {representationId})");
            (await ReadReuseAsync()).ShouldBe(ImportSourceCdReuse.Busy, "a live locked representation is not a cache miss");
        }
        await AssertCatalogReconciliationCaptureAsync(postgres.WorkerConnectionString, requirement.CatalogFileId, decoder, artifactHash);
        var immutable = await Should.ThrowAsync<PostgresException>(() => ExecuteAsync(postgres.WorkerConnectionString,
            """UPDATE romd."CatalogCdLayoutBindings" SET "Id" = "Id" WHERE "CatalogFileId" = 2"""));
        immutable.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
        immutable.MessageText.ShouldContain("provenance is immutable");
        await using (var worker = RuntimeContext(postgres.WorkerConnectionString))
        await using (var transaction = await worker.Database.BeginTransactionAsync())
        {
            var archive = Substitute.For<ITempFile>();
            var artifact = new RomLogicalIdentity(512, artifactHash, bin.Sha1, bin.Md5, bin.Crc32);
            archive.FileSize.Returns(artifact.Size);
            archive.FileSha256.Returns(artifact.Sha256);
            archive.DatHashes.Returns(new DatHashResult(artifact.Sha1, artifact.Md5, artifact.Crc32, artifact.Size));
            var descriptor = Substitute.For<ITempFile>();
            descriptor.FileSize.Returns(cue.Size);
            descriptor.FileSha256.Returns(cue.Sha256);
            var inspected = new RomCdInspection(Guid.NewGuid(), artifact, container, decoder, "fixture-inspection",
                "fixture-projection", "fixture-verifier", observed, container.StoredRawSha1, container.StoredOverallSha1,
                [new(placement, 0, 0, false, 0, bin)], null);
            var selected = new RomCdImportBinding(1, 1, requirement,
                [new(new(1, "bin", "track.bin", bin.Size, bin.Sha1, bin.Md5, bin.Crc32, false), new(1, bin))], "fixture");
            var prepared = new RomCdImportPlan(new PreparedRom.Cd(archive, inspected), selected,
                new GeneratedCdCue(descriptor, cue, "fixture-generator/v1"), originalCue: null);
            var publisher = new RomCdImportStore(worker, new MediaFactPublisher(worker), new CatalogCdLayoutStore(worker), new FileMutationLock(worker));
            var locked = await publisher.LockAsync(prepared, ["fixture"], Guid.Empty, observed, default);
            locked.IsError.ShouldBeFalse(locked.IsError ? locked.FirstError.Description : null);
            locked.Value.CurrentArchive?.Id.ShouldBe(representationId);
        }
        // Reconciliation can retain the exact requirement and BIN owners while replacing the physical graph.
        await using (var worker = RuntimeContext(postgres.WorkerConnectionString))
        await using (var transaction = await worker.Database.BeginTransactionAsync())
        {
            var store = new CatalogCdLayoutStore(worker);
            (await store.LockScopeAsync(requirement, default)).ShouldBeTrue();
            var proof = new RomRepresentationVerification(Guid.NewGuid(), replacementHash, 513, new RomDecoderIdentity.Native(decoder),
                "fixture-inspection", "fixture-verifier", observed, [new(new RomOutputSelector.Member(0), bin)], container,
                container.StoredRawSha1, container.StoredOverallSha1);
            var graph = await new MediaFactPublisher(worker).PublishAsync(3, container, manifest, proof,
                [new(new RomOutputSelector.Member(0), binRomId, false)], [new(1, 2, cue.Sha256, cue.Size)]);
            graph.Id.ShouldNotBe(representationId);
            (await store.WithdrawAsync(bindingId, bindingRevision, default)).ShouldBeTrue();
            (await store.PublishAsync(new(Guid.NewGuid(), requirement, graph.Id, 1, "fixture-generator/v1", observed), default)).IsError.ShouldBeFalse();
            representationId = graph.Id;
            await transaction.CommitAsync();
        }
        (await ReadReuseAsync()).ShouldBe(ImportSourceCdReuse.Reusable);
        await using (var worker = RuntimeContext(postgres.WorkerConnectionString))
        await using (var transaction = await worker.Database.BeginTransactionAsync())
        {
            await CatalogTopologyFence.AcquireAsync(worker, default);
            (await ReadReuseAsync()).ShouldBe(ImportSourceCdReuse.Busy, "cache probes do not wait on the topology fence");
            worker.CatalogReleases.Add(new() { Id = 2, PlatformId = 1, CatalogTitleId = 1, Fingerprint = "sha1:competing", Name = "Competing release" });
            worker.CatalogReleaseFiles.AddRange(
                new() { Id = 3, CatalogReleaseId = 2, FileFingerprint = "second-bin", Name = "other.bin", Size = bin.Size, Sha1 = bin.Sha1, Md5 = bin.Md5, Crc = bin.Crc32 },
                new() { Id = 4, CatalogReleaseId = 2, FileFingerprint = "second-cue", Name = "other.cue", Size = expected.Size, Sha1 = expected.Sha1, Md5 = expected.Md5, Crc = expected.Crc32 });
            await worker.SaveChangesAsync();
            await transaction.CommitAsync();
        }
        (await ReadReuseAsync()).ShouldBe(ImportSourceCdReuse.Missing, "a new complete catalog match invalidates the cached selection even while the original binding survives");
        await using (var consumer = RuntimeContext(postgres.ConsumerConnectionString))
        await using (var transaction = await consumer.Database.BeginTransactionAsync())
        {
            var binding = (await new DerivedDescriptorReader(consumer).ReadForReleaseAsync(1, CancellationToken.None)).Single();
            binding.Identity.ShouldBe(cue);
            binding.RepresentationId.ShouldBe(representationId);
            await transaction.CommitAsync();
        }
        await using (var admin = RuntimeContext(postgres.AdminConnectionString))
        await using (var transaction = await admin.Database.BeginTransactionAsync())
        {
            await CatalogTopologyFence.AcquireAsync(admin, CancellationToken.None);
            await admin.CatalogReleaseFiles.Where(file => file.Id == 2).ExecuteDeleteAsync();
            await transaction.CommitAsync();
        }
        Convert.ToInt32(await ScalarAsync(postgres.WorkerConnectionString, """SELECT count(*) FROM romd."CatalogCdLayoutBindings" """)).ShouldBe(0);
        (await ReadReuseAsync()).ShouldBe(ImportSourceCdReuse.Missing);
        Convert.ToInt32(await ScalarAsync(postgres.WorkerConnectionString, """SELECT count(*) FROM romd."Roms" """)).ShouldBe(1);
        Convert.ToInt32(await ScalarAsync(postgres.WorkerConnectionString, """SELECT count(*) FROM romd."Verifications" """)).ShouldBe(2);

        async Task<ImportSourceCdReuse> ReadReuseAsync()
        {
            await using var worker = RuntimeContext(postgres.WorkerConnectionString);
            await using var transaction = await worker.Database.BeginTransactionAsync();
            var reader = new ImportSourceCdReader(worker, new RomCdImportCatalogReader(worker));
            return await reader.LockCurrentBindingStagedAsync(cachedSource, default);
        }
    }

    private static async Task AssertCatalogReconciliationCaptureAsync(
        string workerConnectionString, int catalogFileId, RomChdDecoderBuild decoder, Sha256 limitsFingerprint)
    {
        var builder = new DbContextOptionsBuilder<RomdDbContext>();
        PostgreSqlConfiguration.Configure(builder, workerConnectionString);
        await using var db = new RomdDbContext(builder.Options);
        var clock = TimeProvider.System;
        var subject = new MediaReconciliationSubject.CatalogCdLayout(catalogFileId);
        Guid jobId;
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            var requested = await new MediaReconciliationRequests(db, clock).StageSubjectAsync(
                new(Guid.NewGuid(), subject, false, MediaReconciliationCause.Import, null, null));
            requested.IsError.ShouldBeFalse();
            jobId = requested.Value.Job.Id;
            await db.SaveChangesAsync();
            await transaction.CommitAsync();
        }

        var claim = (await new ClaimedJobRepository<MediaReconciliationJob, MediaReconciliationJobRepository>(
            new(db, clock), db, clock, new()).TryClaimExecutionAsync(jobId, "catalog-cd-runtime-role")).ShouldNotBeNull();
        using var fence = JobExecutionFenceScope.Enter(jobId, claim.FenceToken, clock);
        var composition = RomMediaPolicyComposition.Create(RomMediaPolicyComposition.Registrations.Select(row =>
            row.Kind == "ps1-cd-set" ? row with { PlatformKeys = ["fixture"] } : row).ToArray());
        var capabilities = Substitute.For<IMediaHostCapabilities>();
        capabilities.CanDecode(Arg.Any<string>()).Returns(true);
        capabilities.CanEncode(Arg.Any<string>()).Returns(true);
        capabilities.Qualifies(Arg.Any<string>(), Arg.Any<string>()).Returns(true);
        capabilities.QualifiedRuntime(Arg.Any<string>()).Returns(decoder.Rid);
        capabilities.Decoder(RomRepresentationEncoding.Chd).Returns(decoder);
        var profile = Substitute.For<IMediaReconciliationMediaProfile>();
        profile.LimitsFingerprint.Returns(limitsFingerprint);
        profile.Encoder(Arg.Any<string>()).Returns(new MediaReconciliationEncoder("fixture-encoder", null));
        var decision = new MediaReconciliationDecision(composition.Kinds, composition.Reconciliation, capabilities, profile);
        var custody = Substitute.For<IMediaRunCustody>();
        custody.EnsureJobStoppedAsync(jobId, Arg.Any<CancellationToken>()).Returns(ErrorOr.Result.Success);
        var execution = new MediaReconciliationExecution(db, builder.Options, new EfUnitOfWork(db), custody, clock, composition.Kinds, decision);
        var demand = (await execution.ReadDemandAsync(jobId)).ShouldNotBeNull();
        var facts = await new MediaReconciliationSnapshotReader(builder.Options, composition.Kinds, Substitute.For<IRomCdDescriptorIdentityReader>())
            .ReadAsync(subject);
        facts.IsError.ShouldBeFalse();
        var selected = decision.Decide(jobId, demand, facts.Value);
        selected.IsError.ShouldBeFalse();

        var attempt = await execution.CaptureAsync(selected.Value.ShouldBeOfType<MediaReconciliationDirective.Encode>().Capture);

        attempt.IsError.ShouldBeFalse();
        attempt.Value.Number.ShouldBe(1);
        (await db.Set<MediaReconciliationPinEntity>().CountAsync(row => row.JobId == jobId)).ShouldBe(2);
    }

    private static async Task ProvisionApplicationSchemaAsync(string provisionerConnectionString)
    {
        var provisioner = new PostgreSqlSchemaProvisioner(
            ConnectionConfiguration(
                PostgreSqlConfiguration.ProvisioningConnectionName,
                provisionerConnectionString),
            NullLogger<PostgreSqlSchemaProvisioner>.Instance);
        await provisioner.StartAsync(CancellationToken.None);
    }

    private static async Task AssertApplicationObjectsOwnedByRomdOwnerAsync(string bootstrapConnectionString)
    {
        await using var connection = new NpgsqlConnection(bootstrapConnectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT c.relname, pg_get_userbyid(c.relowner)
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'romd' AND c.relkind IN ('r', 'S', 'i')
            """;
        var owners = new Dictionary<string, string>();
        await using (var reader = await command.ExecuteReaderAsync())
        {
            while (await reader.ReadAsync())
            {
                owners[reader.GetString(0)] = reader.GetString(1);
            }
        }

        owners.Keys.ShouldContain("Titles");
        owners.Keys.ShouldContain("__EFMigrationsHistory");
        owners.Keys.ShouldContain(PostgreSqlConfiguration.SchemaVersionTable);
        owners.Values.Distinct().ShouldBe(["romd_owner"]);
    }

    private static async Task AssertApplicationSchemaVersionReadableByEveryRuntimeRoleAsync(
        RomdPostgreSqlContainer postgres)
    {
        foreach (string runtime in postgres.RuntimeConnectionStrings)
        {
            Convert.ToInt32(await ScalarAsync(runtime, "SELECT version FROM romd.romd_schema WHERE singleton = TRUE"))
                .ShouldBe(PostgreSqlConfiguration.ExpectedSchemaVersion);
            Convert.ToInt32(await ScalarAsync(runtime, @"SELECT count(*) FROM romd.""__EFMigrationsHistory"""))
                .ShouldBe(typeof(RomdDbContext).Assembly.GetTypes().Count(type =>
                    type.IsSubclassOf(typeof(Microsoft.EntityFrameworkCore.Migrations.Migration))));
            await AssertDeniedAsync(runtime, "UPDATE romd.romd_schema SET version = 99");
            await AssertDeniedAsync(
                runtime,
                "INSERT INTO romd.romd_schema (singleton, version, published_at_utc) VALUES (FALSE, 99, now())");
            await AssertDeniedAsync(runtime, @"DELETE FROM romd.""__EFMigrationsHistory""");
        }

        var builder = new DbContextOptionsBuilder<RomdDbContext>();
        PostgreSqlConfiguration.Configure(builder, postgres.ConsumerConnectionString);
        await using var context = new RomdDbContext(builder.Options);
        (await new RomdSchemaProbe(context).GetPublishedVersionAsync(CancellationToken.None))
            .ShouldBe(PostgreSqlConfiguration.ExpectedSchemaVersion);
    }

    private static async Task AssertWorkerAndAdminHaveApplicationDmlAsync(RomdPostgreSqlContainer postgres)
    {
        foreach (string runtime in new[] { postgres.WorkerConnectionString, postgres.AdminConnectionString })
        {
            await ExecuteAsync(runtime, """
                INSERT INTO romd."Regions" ("CanonicalKey", "Name", "SortOrder", "BaseSortOrder", "Retired", "IsAutoCreated", "CreatedAt", "CreatedByUserId")
                VALUES ('dat-privilege-probe', 'Privilege probe', 999, 0, FALSE, FALSE, 0, '00000000-0000-0000-0000-000000000000')
                """);
            await ExecuteAsync(
                runtime,
                @"UPDATE romd.""Regions"" SET ""SortOrder"" = 998 WHERE ""Name"" = 'Privilege probe'");
            await ExecuteAsync(runtime, @"DELETE FROM romd.""Regions"" WHERE ""Name"" = 'Privilege probe'");
            await AssertDeniedAsync(runtime, @"TRUNCATE romd.""Regions""");
        }
    }

    /// <summary>
    ///     The consumer allow-list is exact: read catalog data, write its own settings, play sessions,
    ///     and OpenIddict grants, and touch only the credential columns of a user row. Anything else,
    ///     including the columns next to the granted ones, is a privilege error rather than a no-op.
    /// </summary>
    private static async Task AssertConsumerHoldsExactApplicationAllowListAsync(string consumerConnectionString)
    {
        const string noUser = "'00000000-0000-0000-0000-000000000000'";
        Convert.ToInt32(await ScalarAsync(consumerConnectionString, @"SELECT count(*) FROM romd.""Titles"""))
            .ShouldBe(0);
        await ExecuteAsync(consumerConnectionString, @"DELETE FROM romd.""OpenIddictTokens"" WHERE ""Id"" = 'none'");
        await ExecuteAsync(
            consumerConnectionString,
            @"DELETE FROM romd.""OpenIddictAuthorizations"" WHERE ""Id"" = 'none'");
        await ExecuteAsync(
            consumerConnectionString,
            $@"UPDATE romd.""ConsumerUserSettings"" SET ""UpdatedAt"" = 0 WHERE ""UserId"" = {noUser}");
        Convert.ToBoolean(await ScalarAsync(
                consumerConnectionString,
                """
                SELECT has_table_privilege(current_user, 'romd."PlaySessions"', 'INSERT')
                   AND has_table_privilege(current_user, 'romd."PlaySessions"', 'UPDATE')
                   AND has_table_privilege(current_user, 'romd."PlaySessions"', 'DELETE')
                """))
            .ShouldBeTrue();
        await ExecuteAsync(
            consumerConnectionString,
            $@"UPDATE romd.""PlaySessions"" SET ""UpdatedAt"" = 0 WHERE ""UserId"" = {noUser}");
        await ExecuteAsync(
            consumerConnectionString,
            $@"DELETE FROM romd.""PlaySessions"" WHERE ""UserId"" = {noUser}");
        Convert.ToBoolean(await ScalarAsync(
                consumerConnectionString,
                """
                SELECT has_table_privilege(current_user, 'romd."PlayLaterEntries"', 'SELECT')
                   AND has_table_privilege(current_user, 'romd."PlayLaterEntries"', 'INSERT')
                   AND has_table_privilege(current_user, 'romd."PlayLaterEntries"', 'DELETE')
                   AND NOT has_table_privilege(current_user, 'romd."PlayLaterEntries"', 'UPDATE')
                """))
            .ShouldBeTrue();
        Convert.ToBoolean(await ScalarAsync(
                consumerConnectionString,
                """
                SELECT has_table_privilege(current_user, 'romd."ConsumerProfiles"', 'SELECT')
                   AND has_table_privilege(current_user, 'romd."ConsumerProfiles"', 'INSERT')
                   AND has_table_privilege(current_user, 'romd."ConsumerProfiles"', 'UPDATE')
                   AND NOT has_table_privilege(current_user, 'romd."ConsumerProfiles"', 'DELETE')
                   AND has_table_privilege(current_user, 'romd."ProfileAppearanceOptions"', 'SELECT')
                   AND NOT has_table_privilege(current_user, 'romd."ProfileAppearanceOptions"', 'INSERT,UPDATE,DELETE')
                   AND has_table_privilege(current_user, 'romd."ProfileAppearanceDefaults"', 'SELECT')
                   AND NOT has_table_privilege(current_user, 'romd."ProfileAppearanceDefaults"', 'INSERT,UPDATE,DELETE')
                """))
            .ShouldBeTrue();
        await ExecuteAsync(
            consumerConnectionString,
            $@"UPDATE romd.""AspNetUsers"" SET ""SecurityStamp"" = 'probe' WHERE ""Id"" = {noUser}");

        await ExecuteAsync(consumerConnectionString,
            $@"UPDATE romd.""AspNetUsers"" SET ""LastSignedInAt"" = 0 WHERE ""Id"" = {noUser}");

        Convert.ToBoolean(await ScalarAsync(consumerConnectionString,
                """
                SELECT has_table_privilege(current_user, 'romd."VfsConnections"', 'SELECT')
                   AND has_table_privilege(current_user, 'romd."VfsConnections"', 'INSERT')
                   AND has_table_privilege(current_user, 'romd."VfsConnections"', 'UPDATE')
                   AND NOT has_table_privilege(current_user, 'romd."VfsConnections"', 'DELETE')
                """))
            .ShouldBeTrue();

        Convert.ToString(await ScalarAsync(consumerConnectionString, """SELECT "Message" FROM romd."SignInMessage" """))
            .ShouldBe(string.Empty);

        string[] denied =
        [
            """INSERT INTO romd."SignInMessage" ("Id", "Revision", "Message") VALUES (1, gen_random_uuid(), 'probe')""",
            """UPDATE romd."SignInMessage" SET "Message" = 'probe'""",
            """DELETE FROM romd."SignInMessage" """,
            @"SELECT * FROM romd.""AccountLinks""",
            @"SELECT * FROM romd.""AdminAuditEvents""",
            """
            INSERT INTO romd."Regions" ("CanonicalKey", "Name", "SortOrder", "BaseSortOrder", "Retired", "IsAutoCreated", "CreatedAt", "CreatedByUserId")
            VALUES ('dat-x', 'x', 1, 0, FALSE, FALSE, 0, '00000000-0000-0000-0000-000000000000')
            """,
            @"UPDATE romd.""Titles"" SET ""Name"" = 'probe'",
            @"DELETE FROM romd.""ConsumerUserSettings""",
            @"DELETE FROM romd.""AspNetUsers""",
            $@"UPDATE romd.""AspNetUsers"" SET ""UserName"" = 'probe' WHERE ""Id"" = {noUser}",
            $@"UPDATE romd.""AspNetUsers"" SET ""Email"" = 'probe' WHERE ""Id"" = {noUser}",
            @"INSERT INTO romd.""OpenIddictApplications"" (""Id"", ""ConcurrencyToken"") VALUES ('x', 'x')",
            @"DELETE FROM romd.""Jobs"""
        ];
        foreach (string statement in denied)
        {
            await AssertDeniedAsync(consumerConnectionString, statement);
        }
    }

    private static async Task AssertConsumerWebAppProvisioningBoundaryAsync(RomdPostgreSqlContainer postgres)
    {
        await using (var db = RuntimeContext(postgres.AdminConnectionString))
        {
            var registrations = new ConsumerWebAppRegistrationStore(db);
            registrations.StageRegistration(new("romd-web-11111111111111111111111111111111", "Probe", "https://probe.example/callback",
                "https://probe.example", null, null, null));
            await db.SaveChangesAsync();
        }

        var builtInId = await Should.ThrowAsync<PostgresException>(() => ExecuteAsync(postgres.AdminConnectionString, """
            INSERT INTO romd."ConsumerWebAppRegistrations" ("ClientId", "DisplayName", "CallbackUri", "BrowserOrigin")
            VALUES ('romd-console', 'Reserved', 'https://probe.example/callback', 'https://probe.example')
            """));
        builtInId.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
        await AssertDeniedAsync(postgres.AdminConnectionString, """
            INSERT INTO romd."ConsumerWebAppRegistrations" ("ClientId", "DisplayName", "CallbackUri", "BrowserOrigin", "ProvisionedAt")
            VALUES ('romd-web-22222222222222222222222222222222', 'Forged', 'https://forged.example/callback', 'https://forged.example', 1)
            """);
        await AssertDeniedAsync(postgres.AdminConnectionString,
            """UPDATE romd."ConsumerWebAppRegistrations" SET "RetryProvisioningAt" = 1 """);
        await AssertDeniedAsync(postgres.AdminConnectionString,
            """UPDATE romd."OpenIddictApplications" SET "DisplayName" = 'Unowned' """);
        await AssertDeniedAsync(postgres.AdminConnectionString,
            """UPDATE romd."ConsumerWebAppRegistrations" SET "ProvisionedAt" = 1 """);
        await AssertDeniedAsync(postgres.WorkerConnectionString,
            """UPDATE romd."ConsumerWebAppRegistrations" SET "DisabledAt" = 1 """);
        await AssertDeniedAsync(postgres.ConsumerConnectionString,
            """UPDATE romd."ConsumerWebAppRegistrations" SET "DisabledAt" = 1 """);

        await ExecuteAsync(postgres.WorkerConnectionString, """
            UPDATE romd."ConsumerWebAppRegistrations" SET "ProvisionedAt" = 1 WHERE "ClientId" = 'romd-web-11111111111111111111111111111111'
            """);
        Convert.ToBoolean(await ScalarAsync(postgres.ConsumerConnectionString, """
            SELECT "ProvisionedAt" IS NOT NULL AND "DisabledAt" IS NULL FROM romd."ConsumerWebAppRegistrations"
            WHERE "ClientId" = 'romd-web-11111111111111111111111111111111'
            """)).ShouldBeTrue();

        await ExecuteAsync(postgres.AdminConnectionString, """
            UPDATE romd."ConsumerWebAppRegistrations" SET "DisabledAt" = 1 WHERE "ClientId" = 'romd-web-11111111111111111111111111111111'
            """);
        Convert.ToBoolean(await ScalarAsync(postgres.ConsumerConnectionString, """
            SELECT "DisabledAt" IS NOT NULL FROM romd."ConsumerWebAppRegistrations" WHERE "ClientId" = 'romd-web-11111111111111111111111111111111'
            """)).ShouldBeTrue();

        var reenable = await Should.ThrowAsync<PostgresException>(() => ExecuteAsync(postgres.AdminConnectionString, """
            UPDATE romd."ConsumerWebAppRegistrations" SET "DisabledAt" = NULL WHERE "ClientId" = 'romd-web-11111111111111111111111111111111'
            """));
        reenable.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
        var unpublish = await Should.ThrowAsync<PostgresException>(() => ExecuteAsync(postgres.WorkerConnectionString, """
            UPDATE romd."ConsumerWebAppRegistrations" SET "ProvisionedAt" = NULL WHERE "ClientId" = 'romd-web-11111111111111111111111111111111'
            """));
        unpublish.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
    }

    private static async Task AssertSelectionReceiptsAreAppendOnlyAsync(RomdPostgreSqlContainer postgres)
    {
        await ExecuteAsync(postgres.AdminConnectionString, """
            INSERT INTO romd."SelectionReceipts" ("RequestId", "ActorId", "Intent", "Revision", "PickedCount")
            VALUES (gen_random_uuid(), gen_random_uuid(), 'test', 'test', 1)
            """);
        const string read = """SELECT count(*) FROM romd."SelectionReceipts" """;
        Convert.ToInt32(await ScalarAsync(postgres.AdminConnectionString, read)).ShouldBe(1);
        await AssertDeniedAsync(postgres.AdminConnectionString, """UPDATE romd."SelectionReceipts" SET "PickedCount" = 0 """);
        await AssertDeniedAsync(postgres.AdminConnectionString, """DELETE FROM romd."SelectionReceipts" """);
        await AssertDeniedAsync(postgres.ConsumerConnectionString, read);
        await AssertDeniedAsync(postgres.WorkerConnectionString, read);
    }

    private static async Task AssertMetadataProviderSettingsAreManagementOnlyAsync(RomdPostgreSqlContainer postgres)
    {
        foreach (string runtime in new[] { postgres.AdminConnectionString, postgres.WorkerConnectionString })
        {
            Convert.ToInt32(await ScalarAsync(runtime,
                """SELECT count(*) FROM romd."MetadataProviderSettings" WHERE "ProviderId" = 'igdb'"""))
                .ShouldBe(1);
            await ExecuteAsync(runtime,
                """UPDATE romd."MetadataProviderSettings" SET "Enabled" = FALSE WHERE "ProviderId" = 'igdb'""");
        }

        string[] denied =
        [
            @"SELECT * FROM romd.""MetadataProviderSettings""",
            """INSERT INTO romd."MetadataProviderSettings" ("ProviderId") VALUES ('forbidden')""",
            """UPDATE romd."MetadataProviderSettings" SET "Enabled" = TRUE WHERE "ProviderId" = 'igdb'""",
            """DELETE FROM romd."MetadataProviderSettings" WHERE "ProviderId" = 'igdb'"""
        ];
        foreach (string statement in denied)
        {
            await AssertDeniedAsync(postgres.ConsumerConnectionString, statement);
        }
    }

    private static async Task AssertDiscReferenceAdmissionIsWorkerOnlyAsync(RomdPostgreSqlContainer postgres)
    {
        // Synthetic raw custody tests the database roles; it does not authenticate a reference source.
        const string insert = """
            INSERT INTO romd."RomDiscMediaReferences"
                ("Id", "System", "Media", "FileCount", "LogicalBytes", "Sha1", "Md5", "Crc32",
                 "RawReferenceBytes", "RawReferenceSha256", "ReferenceSource", "ParserProfile",
                 "AcceptedSourceProvenance", "RetrievedAtUtcTicks", "RawBody")
            VALUES ('11111111-2222-3333-4444-555555555555', 'PlayStation2', 'Dvd5', 1, 131072,
                decode(repeat('01',20),'hex'), decode(repeat('02',16),'hex'), 4294967295,
                3, sha256(decode('0100ff','hex')), 'https://example.test/reference/42',
                'synthetic-reference/v1', 'role-test/v1', 621355968000001234, decode('0100ff','hex'))
            """;
        foreach (string runtime in new[] { postgres.AdminConnectionString, postgres.ConsumerConnectionString })
        {
            await AssertDeniedAsync(runtime, """SELECT * FROM romd."RomDiscMediaReferences" """);
            await AssertDeniedAsync(runtime, insert);
            await AssertDeniedAsync(runtime, """UPDATE romd."RomDiscMediaReferences" SET "FileCount" = 2""");
            await AssertDeniedAsync(runtime, """DELETE FROM romd."RomDiscMediaReferences" """);
        }

        await ExecuteAsync(postgres.WorkerConnectionString, insert);
        Convert.ToInt32(await ScalarAsync(postgres.WorkerConnectionString,
            """SELECT count(*) FROM romd."RomDiscMediaReferences" """)).ShouldBe(1);
        Convert.ToString(await ScalarAsync(postgres.WorkerConnectionString, """
            SELECT "Id" FROM romd."RomDiscMediaReferences"
            WHERE "Id" = '11111111-2222-3333-4444-555555555555' FOR SHARE
            """)).ShouldBe("11111111-2222-3333-4444-555555555555");
        await AssertDeniedAsync(postgres.WorkerConnectionString,
            """UPDATE romd."RomDiscMediaReferences" SET "FileCount" = 2""");
        await AssertDeniedAsync(postgres.WorkerConnectionString, """DELETE FROM romd."RomDiscMediaReferences" """);
        await AssertDeniedAsync(postgres.WorkerConnectionString, """TRUNCATE romd."RomDiscMediaReferences" """);
    }

    /// <summary>
    ///     The facts function relies on PostgreSQL's default PUBLIC EXECUTE plus runtime table grants. Both
    ///     management runtimes must still read a real title through the mapped eight-argument signature.
    /// </summary>
    private static async Task AssertWorkerAndAdminCanAssessEnrichmentAsync(RomdPostgreSqlContainer postgres)
    {
        int titleId;
        await using (var admin = RuntimeContext(postgres.AdminConnectionString))
        {
            var platform = new PlatformEntity { Name = "Privilege probe", ShortName = "privilege-probe" };
            admin.Platforms.Add(platform);
            await admin.SaveChangesAsync();
            var title = new TitleEntity
            {
                PlatformId = platform.Id,
                Name = "Privilege probe",
                NormalizedName = "privilege probe",
                EnrichmentStatus = "None",
                CreatedAt = DateTimeOffset.UtcNow
            };
            admin.Titles.Add(title);
            await admin.SaveChangesAsync();
            titleId = title.Id;
        }

        foreach (string runtime in new[] { postgres.WorkerConnectionString, postgres.AdminConnectionString })
        {
            await using var context = RuntimeContext(runtime);
            var assessments = new EnrichmentAssessmentQuery(context, context.Titles.Where(x => x.Id == titleId),
                providers: new EnrichmentProviderAvailability(["igdb"], ["igdb"], ["steamgriddb"]));
            var requirements = await assessments.Requirements().ToListAsync();
            requirements.ShouldContain(x => x.Kind == EnrichmentRequirementKind.Identity && x.Subject == "igdb" && x.Cause == "Discover");
            requirements.ShouldContain(x => x.Kind == EnrichmentRequirementKind.Operation && x.SatisfiedBy == "Idle");
            (await assessments.WholeScopeSummaries().ToListAsync()).ShouldHaveSingleItem().TitleId.ShouldBe(titleId);
        }

        await using (var admin = RuntimeContext(postgres.AdminConnectionString))
        {
            await admin.Titles.Where(x => x.Id == titleId).ExecuteDeleteAsync();
            await admin.Platforms.Where(x => x.Name == "Privilege probe").ExecuteDeleteAsync();
        }
    }

    private static RomdDbContext RuntimeContext(string connectionString)
    {
        var builder = new DbContextOptionsBuilder<RomdDbContext>();
        PostgreSqlConfiguration.Configure(builder, connectionString);
        return new RomdDbContext(builder.Options);
    }

    private static async Task AssertLibraryClaimsAreManagementOnlyAsync(RomdPostgreSqlContainer postgres)
    {
        await using var admin = RuntimeContext(postgres.AdminConnectionString);
        var library = new LibraryEntity { Name = "Publication claim probe", CreatedAt = DateTimeOffset.UtcNow };
        admin.Libraries.Add(library);
        await admin.SaveChangesAsync();
        var revision = library.MaterializationRevision;

        foreach (string runtime in new[] { postgres.WorkerConnectionString, postgres.AdminConnectionString })
        {
            await using var context = RuntimeContext(runtime);
            var repository = new LibraryRepository(context);
            await repository.MarkUpdatesAvailableByPlatformAsync(platformId: 1);
            var claim = await repository.ClaimMaterializationRevisionAsync(library.Id, default);
            claim.Value.ShouldNotBe(revision);
            await using (var transaction = await context.Database.BeginTransactionAsync())
            {
                await new TrackedTitleRepository(context, TimeProvider.System).StageRomIngestAsync([1], []);
                await transaction.CommitAsync();
            }
            var combinedClaim = await repository.ClaimMaterializationRevisionAsync(library.Id, default);
            combinedClaim.Value.ShouldNotBe(claim.Value);
            revision = combinedClaim.Value;
        }

        await AssertDeniedAsync(postgres.ConsumerConnectionString,
            $"SELECT * FROM romd.claim_library_materialization_revision({library.Id})");
        await AssertDeniedAsync(postgres.ConsumerConnectionString,
            "SELECT romd.mark_platform_library_materialization_changed(1, false, 0::bigint)");
        await AssertDeniedAsync(postgres.ConsumerConnectionString,
            "SELECT romd.lock_platform_library_materialization_inputs(ARRAY[1])");
    }

    private static async Task ProvisionAsync(string provisionerConnectionString)
    {
        var provisioner = new HangfireSchemaProvisioner(
            ConnectionConfiguration(
                HangfirePostgreSqlConfiguration.ProvisioningConnectionName,
                provisionerConnectionString),
            NullLogger<HangfireSchemaProvisioner>.Instance);

        await provisioner.StartAsync(CancellationToken.None);
    }

    private static async Task AssertHangfireObjectsOwnedByRomdOwnerAsync(string bootstrapConnectionString)
    {
        await using var connection = new NpgsqlConnection(bootstrapConnectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT c.relname, pg_get_userbyid(c.relowner)
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'hangfire' AND c.relkind IN ('r', 'S')
            UNION ALL
            SELECT 'schema:hangfire', pg_get_userbyid(nspowner)
            FROM pg_namespace
            WHERE nspname = 'hangfire'
            """;
        var owners = new Dictionary<string, string>();
        await using (var reader = await command.ExecuteReaderAsync())
        {
            while (await reader.ReadAsync())
            {
                owners[reader.GetString(0)] = reader.GetString(1);
            }
        }

        owners.Keys.ShouldContain("schema:hangfire");
        owners.Keys.ShouldContain("job");
        owners.Keys.ShouldContain("romd_schema");
        owners.Values.Distinct().ShouldBe(["romd_owner"]);
    }

    private static async Task AssertCannotCreateAlterOrDropAsync(string runtimeConnectionString)
    {
        string[] statements =
        [
            "CREATE TABLE hangfire.privilege_probe (id integer)",
            "ALTER TABLE hangfire.job ADD COLUMN privilege_probe integer",
            "DROP TABLE hangfire.romd_schema",
            "CREATE SCHEMA privilege_probe",
            "CREATE TABLE romd.privilege_probe (id integer)",
            "CREATE TABLE public.privilege_probe (id integer)"
        ];
        foreach (string statement in statements)
        {
            await AssertDeniedAsync(runtimeConnectionString, statement);
        }
    }

    private static async Task AssertMeasurementPublicationIsWorkerOnlyAsync(RomdPostgreSqlContainer postgres)
    {
        const string publish = "romd.publish_media_verification(uuid,integer,bytea,bigint,text,text,bytea,integer,text,text,bigint,bytea,bytea,bytea,jsonb)";
        foreach (string runtime in postgres.RuntimeConnectionStrings)
        {
            foreach (string table in new[] { "Verifications", "VerificationOutputs" })
            {
                string qualified = $"romd.\"{table}\"";
                Convert.ToInt32(await ScalarAsync(runtime, $"SELECT count(*) FROM {qualified}")).ShouldBe(0);
                await AssertDeniedAsync(runtime, $"INSERT INTO {qualified} SELECT * FROM {qualified}");
                await AssertDeniedAsync(runtime, $"DELETE FROM {qualified} WHERE false");
                await AssertDeniedAsync(runtime, $"TRUNCATE {qualified}");
            }
            string role = Convert.ToString(await ScalarAsync(runtime, "SELECT current_user"))!;
            Convert.ToBoolean(await ScalarAsync(runtime, $"SELECT has_function_privilege(current_user, '{publish}', 'EXECUTE')"))
                .ShouldBe(role == "romd_worker");
        }
    }

    private static async Task AssertConsumerReadsPublishedVersionOnlyAsync(RomdPostgreSqlContainer postgres)
    {
        Convert.ToInt32(await ScalarAsync(postgres.ConsumerConnectionString, "SELECT version FROM hangfire.romd_schema"))
            .ShouldBe(HangfirePostgreSqlConfiguration.ExpectedSchemaVersion);
        foreach (string runtime in postgres.RuntimeConnectionStrings)
        {
            await AssertDeniedAsync(runtime, "UPDATE hangfire.romd_schema SET version = 99");
        }
        await AssertDeniedAsync(postgres.ConsumerConnectionString, "SELECT count(*) FROM hangfire.job");
    }

    private static async Task AssertRomdSchemaDefaultsKeepConsumerReadOnlyAsync(RomdPostgreSqlContainer postgres)
    {
        await ExecuteAsync(postgres.ProvisionerConnectionString, "CREATE TABLE romd.privilege_probe (id integer PRIMARY KEY)");
        await ExecuteAsync(postgres.WorkerConnectionString, "INSERT INTO romd.privilege_probe (id) VALUES (1)");
        await ExecuteAsync(postgres.AdminConnectionString, "UPDATE romd.privilege_probe SET id = 2");
        Convert.ToInt32(await ScalarAsync(postgres.ConsumerConnectionString, "SELECT count(*) FROM romd.privilege_probe"))
            .ShouldBe(1);
        await AssertDeniedAsync(postgres.ConsumerConnectionString, "INSERT INTO romd.privilege_probe (id) VALUES (3)");
        await AssertDeniedAsync(postgres.ConsumerConnectionString, "DELETE FROM romd.privilege_probe");
    }

    private static async Task AssertReadinessProbeSeesPublishedVersionAsync(string runtimeConnectionString)
    {
        var probe = new PostgreSqlHangfireSchemaProbe(
            ConnectionConfiguration(HangfirePostgreSqlConfiguration.RuntimeConnectionName, runtimeConnectionString));

        (await probe.GetPublishedVersionAsync(CancellationToken.None))
            .ShouldBe(HangfirePostgreSqlConfiguration.ExpectedSchemaVersion);
    }

    private static async Task AssertAdminEnqueueIsExecutedByWorkerAsync(RomdPostgreSqlContainer postgres)
    {
        PostgreSqlStorage workerStorage = CreateRuntimeStorage(postgres.WorkerConnectionString);
        using var server = new BackgroundJobServer(
            new BackgroundJobServerOptions
            {
                WorkerCount = 1,
                Queues = ["default"],
                ServerName = "role-privilege-worker",
                // Other integration tests replace JobActivator.Current with DI-bound activators
                // whose providers are disposed by the time this test runs.
                Activator = new JobActivator()
            },
            workerStorage);
        string jobId = new BackgroundJobClient(CreateRuntimeStorage(postgres.AdminConnectionString))
            .Enqueue(() => RolePrivilegeJobs.RunUnderWorkerRole());

        await WaitForLatestStateAsync(workerStorage, jobId, "Succeeded");
    }

    private static IConfiguration ConnectionConfiguration(string connectionName, string connectionString) =>
        new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                [$"ConnectionStrings:{connectionName}"] = connectionString
            })
            .Build();

    private static async Task AssertDeniedAsync(string connectionString, string sql)
    {
        PostgresException denied = await Should.ThrowAsync<PostgresException>(() => ExecuteAsync(connectionString, sql));
        denied.SqlState.ShouldBe(InsufficientPrivilege, sql);
    }

    private static async Task ExecuteAsync(string connectionString, string sql)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }

    private static async Task<object?> ScalarAsync(string connectionString, string sql)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        return await command.ExecuteScalarAsync();
    }
}

public static class RolePrivilegeJobs
{
    [AutomaticRetry(Attempts = 0)]
    public static void RunUnderWorkerRole()
    {
    }
}
