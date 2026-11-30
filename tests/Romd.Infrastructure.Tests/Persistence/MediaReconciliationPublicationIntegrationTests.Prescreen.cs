using Microsoft.EntityFrameworkCore;
using NSubstitute;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Rom;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Tests.Storage;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.MediaFacts;
using Romd.Persistence.Repositories;
using Romd.Persistence.Repositories.Reconciliation;
using Romd.PostgreSql.TestSupport;
using Romd.Storage.Exceptions;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class MediaReconciliationPublicationIntegrationTests
{
    [Fact]
    public async Task Reconcile_LegacyCartridge_SettlesOnTheImportPrescreenWithoutAttemptSlotCopyOrChild()
    {
        await using var db = database.CreateContext();
        var work = new EfUnitOfWork(db);
        await using var media = new PublicationMedia(db, work, new NativeToolOptions());
        byte[] bytes = Cartridge(64 << 10);
        int rom = await SeedLegacyCartridgeAsync(db, work, media, bytes);
        Guid job = await StageLegacyDemandAsync(db, work, rom);
        var claim = await ClaimAsync(db, job);
        var (execution, planning) = LegacyReconciliation(db, work, media);
        var executor = new MediaReconciliationJobExecutor(execution, planning, Substitute.For<IMediaReconciliationSelections>(),
            media.Originals, Substitute.For<IRomMediaVerification>(), Substitute.For<IMediaReconciliationEncoding>(), Substitute.For<IMediaReconciliationAdoption>(),
            Substitute.For<IMediaReconciliationPublication>(), TimeProvider.System);

        // The only media slot stays held, so any capacity request would defer the job instead of completing it.
        using (var onlySlot = await media.Runtime.AcquireAsync())
        using (JobExecutionFenceScope.Enter(job, claim.FenceToken, TimeProvider.System))
            await executor.ExecuteAsync(claim.Job, new JobContext(null, _ => Task.CompletedTask, CancellationToken.None));

        claim.Job.Outcome.ShouldBe(MediaReconciliationOutcomeKind.Completed);
        claim.Job.OutcomeCode.ShouldBe("kind-ineligible");
        media.ChildTrace.ShouldBeEmpty();
        await using (var observer = database.CreateContext())
        {
            var row = await PrescreenRows(observer).SingleAsync();
            (row.Profile, row.InspectorBuild, row.HasLayout).ShouldBe(("identity-prescreen/v1", "identity-prescreen/v1", false));
            (await observer.Database.SqlQuery<int>($"SELECT count(*)::integer AS \"Value\" FROM romd.\"MediaReconciliationAttempts\"").SingleAsync()).ShouldBe(0);
            (await observer.Set<MediaReconciliationPinEntity>().CountAsync()).ShouldBe(0);
        }

        // A re-import of the same bytes replays the identical import-time observation: no second row, conflict or job.
        var existing = await MediaTestServices.CreateRomRepository(db).GetByIdAsync(rom);
        (await ImportCartridgeAsync(db, work, media, bytes, existing)).IsError.ShouldBeFalse();

        await using var reimported = database.CreateContext();
        (await PrescreenRows(reimported).CountAsync()).ShouldBe(1);
        await ShouldHaveReconciliationRowsAsync(reimported, 1);
    }

    [Theory]
    [InlineData("truncated-after-sample")]
    [InlineData("corrupted-tail")]
    public async Task Reconcile_LegacyCartridgeWithDamagedRetainedObject_RecordsNoPrescreenAndRefusesTheObjectAsSupervisedInspectionDoes(string damage)
    {
        await using var db = database.CreateContext();
        var work = new EfUnitOfWork(db);
        await using var media = new PublicationMedia(db, work, new NativeToolOptions());
        byte[] bytes = Cartridge(64 << 10);
        int rom = await SeedLegacyCartridgeAsync(db, work, media, bytes);
        // Both keep every sampled byte, so only the whole retained object's size and SHA-256 reveal the damage.
        media.ReplaceRetainedObject(MediaFactFixtures.Identity(bytes).Sha256,
            damage == "truncated-after-sample" ? bytes[..(40 << 10)] : [.. bytes[..^1], (byte)~bytes[^1]]);
        Guid job = await StageLegacyDemandAsync(db, work, rom);
        var claim = await ClaimAsync(db, job);
        var (execution, planning) = LegacyReconciliation(db, work, media);
        var executor = new MediaReconciliationJobExecutor(execution, planning, Substitute.For<IMediaReconciliationSelections>(),
            media.Originals, Substitute.For<IRomMediaVerification>(), Substitute.For<IMediaReconciliationEncoding>(), Substitute.For<IMediaReconciliationAdoption>(),
            Substitute.For<IMediaReconciliationPublication>(), TimeProvider.System);

        // The supervised inspection's materialization reaches the end of the object, where the store refuses its SHA-256.
        using (JobExecutionFenceScope.Enter(job, claim.FenceToken, TimeProvider.System))
            await Should.ThrowAsync<ContentCorruptedException>(() => executor.ExecuteAsync(claim.Job, new JobContext(null, _ => Task.CompletedTask, CancellationToken.None)));

        claim.Job.Outcome.ShouldBeNull();
        media.ChildTrace.ShouldBeEmpty();
        await using var observer = database.CreateContext();
        (await PrescreenRows(observer).CountAsync()).ShouldBe(0);
        (await observer.Database.SqlQuery<int>($"SELECT count(*)::integer AS \"Value\" FROM romd.\"MediaReconciliationAttempts\"").SingleAsync()).ShouldBe(1);
    }

    [Theory]
    [InlineData("foreign-identity")]
    [InlineData("foreign-profile")]
    [InlineData("foreign-subject")]
    [InlineData("cancelled")]
    public async Task RecordPrescreenAsync_ForeignObservationOrSubjectOrCancelledDemand_RecordsNoObservation(string refusal)
    {
        await using var db = database.CreateContext();
        var work = new EfUnitOfWork(db);
        await using var media = new PublicationMedia(db, work, new NativeToolOptions());
        byte[] bytes = Cartridge(64 << 10);
        Guid job = await StageLegacyDemandAsync(db, work, await SeedLegacyCartridgeAsync(db, work, media, bytes));
        var claim = await ClaimAsync(db, job);
        var (execution, planning) = LegacyReconciliation(db, work, media);
        using var fence = JobExecutionFenceScope.Enter(job, claim.FenceToken, TimeProvider.System);
        var demand = (await execution.ReadDemandAsync(job)).ShouldNotBeNull();
        byte[] observed = refusal is "foreign-identity" or "foreign-subject" ? Cartridge(48 << 10) : bytes;
        // Another ROM's genuine source and observation can never satisfy this job's demand, however often it replans.
        if (refusal == "foreign-subject")
            demand = demand with { Subject = new MediaReconciliationSubject.LogicalRom(await SeedLegacyCartridgeAsync(db, work, media, observed)) };
        var source = (await planning.NextAsync(job, demand)).Value.ShouldBeOfType<MediaReconciliationDirective.Inspect>().Source;
        string profile = refusal == "foreign-profile" ? "fixture-inspector/v1" : "identity-prescreen/v1";
        var observation = new RomLogicalInspection(Guid.NewGuid(), MediaFactFixtures.Identity(observed), profile, profile, DateTimeOffset.UnixEpoch, observed.AsSpan(0, 32));
        if (refusal == "cancelled")
            await db.Set<MediaReconciliationDefinitionEntity>().Where(row => row.JobId == job).ExecuteUpdateAsync(set => set.SetProperty(row => row.CancelRequested, true));

        var recorded = await execution.RecordPrescreenAsync(job, source, observation);

        recorded.FirstError.ShouldBe(refusal == "cancelled" ? MediaReconciliationErrors.Changed : MediaReconciliationErrors.Measurement);
        await using var observer = database.CreateContext();
        (await PrescreenRows(observer).CountAsync()).ShouldBe(0);
    }

    private static async Task<Guid> StageLegacyDemandAsync(RomdDbContext db, IUnitOfWork work, int rom)
    {
        await using var transaction = await work.BeginTransactionAsync();
        var accepted = await new MediaReconciliationRequests(db, TimeProvider.System).StageSubjectAsync(new(Guid.NewGuid(),
            new MediaReconciliationSubject.LogicalRom(rom), false, MediaReconciliationCause.Readiness, null, null));
        await work.FlushAsync();
        await transaction.CommitAsync();
        return accepted.Value.Job.Id;
    }

    private static async Task<JobExecutionClaim<MediaReconciliationJob>> ClaimAsync(RomdDbContext db, Guid job) =>
        (await new ClaimedJobRepository<MediaReconciliationJob, MediaReconciliationJobRepository>(new MediaReconciliationJobRepository(db, TimeProvider.System), db,
            TimeProvider.System, new()).TryClaimExecutionAsync(job, "legacy-prescreen-fixture")).ShouldNotBeNull();

    private (MediaReconciliationExecution Execution, MediaReconciliationPlanning Planning) LegacyReconciliation(RomdDbContext db, IUnitOfWork work, PublicationMedia media)
    {
        var decision = new MediaReconciliationDecision(media.Composition.Kinds, media.Composition.Reconciliation, media.Capabilities, media.Profile);
        var snapshots = new MediaReconciliationSnapshotReader(database.CreateOptions(), media.Composition.Kinds, Substitute.For<IRomCdDescriptorIdentityReader>());
        return (new MediaReconciliationExecution(db, database.CreateOptions(), work, media.Runtime, TimeProvider.System, media.Composition.Kinds, decision),
            new MediaReconciliationPlanning(snapshots, decision));
    }

    /// <summary>Retained identity facts as an import before the prescreen left them: a measured original with no observation and no demand.</summary>
    private static async Task<int> SeedLegacyCartridgeAsync(RomdDbContext db, IUnitOfWork work, PublicationMedia media, byte[] bytes)
    {
        var identity = MediaFactFixtures.Identity(bytes);
        await using var temp = await media.Staging.CreateAsync(new MemoryStream(bytes));
        await using var staged = await media.Files.StageAsync(temp);
        await using var transaction = await work.BeginTransactionAsync();
        var file = await media.Files.PublishAndFlushAsync(db, staged);
        var facts = new MediaFactPublisher(db);
        int rom = await facts.CreateLogicalAsync("cartridge.bin", identity, Guid.Empty, DateTimeOffset.UnixEpoch);
        var measurement = MediaFactFixtures.WholeMeasurement(Guid.NewGuid(), identity.Sha256, identity.Size, identity, RomContainerFacts.Identity.Instance,
            new RomDecoderIdentity.Managed("import-hasher/v1"), "identity/v1", "fixture-importer", DateTimeOffset.UnixEpoch, null, null);
        await facts.PublishAsync(file.File.Id, RomContainerFacts.Identity.Instance, RomReconstructionManifest.WholeFile.Instance, measurement,
            [new(RomOutputSelector.Whole.Instance, rom, true)], []);
        await work.FlushAsync();
        await transaction.CommitAsync();
        return rom;
    }
}
