using System.Data.Common;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Rom;
using Romd.Persistence.Catalog;
using Romd.Persistence.Entities;
using Romd.Persistence.MediaFacts;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class CatalogCdLayoutBoundaryTests
{
    [Fact]
    public async Task RecordAsync_RepresentationBusyOnFirstPromotion_RollsBackUntilRetryAndSettlesOtherSources()
    {
        var (graph, _, revision) = await RetainAsync(preferred: true, ObservedContainer(canonical: false));
        var layout = graph.Manifest.ShouldBeOfType<RomReconstructionManifest.CdTracks>();
        var requirement = Publication(graph.Id, revision).Requirement;
        var fingerprint = ImportSourceFingerprint.From(graph.ArtifactSize, Observed.UtcDateTime, 1, 2, 3, true).ShouldNotBeNull();
        int romId = graph.Outputs.Single().RomId!.Value;
        var cd = new ImportSourceRecord("/imports/disc.chd", "disc.chd", fingerprint, [new("track.bin", romId)], TrackingApplied: true)
        {
            CdProof = new(ImportSourceCdBinding.From(requirement), 1, ["fixture"], ["track.bin"], layout.LayoutFingerprint().ToString())
        };
        var sibling = new ImportSourceRecord("/imports/track.bin", "track.bin", fingerprint, [ImportSourceMember.LooseFile(romId)],
            TrackingApplied: true);
        var jobId = Guid.NewGuid();
        ImportSourceProbe[] probes = [new(cd.AbsolutePath, fingerprint), new(sibling.AbsolutePath, fingerprint)];

        await using var db = database.CreateContext();
        var index = new ImportSourceIndex(db);
        await using (var blocker = database.CreateContext())
        {
            await using var block = await blocker.Database.BeginTransactionAsync();
            await blocker.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(9415, {graph.Id})");
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            (await index.RecordAsync(jobId, [cd, sibling], deadline.Token)).ShouldBe(ImportSourceRecordingResult.CdProofBusy);
            var recorded = await index.FindUnchangedAsync(probes, default);
            recorded.Keys.ShouldBe([sibling.AbsolutePath]);
            recorded[sibling.AbsolutePath].JobId.ShouldBe(jobId);
        }

        (await index.RecordAsync(jobId, [cd], default)).ShouldBe(ImportSourceRecordingResult.Finished);
        var match = (await index.FindUnchangedAsync(probes, default))[cd.AbsolutePath];
        match.JobId.ShouldBe(jobId);
        match.CdProof.ShouldNotBeNull().Binding.ShouldBe(cd.CdProof.Binding);
        match.Members.ShouldBe(cd.Members);
        match.TrackingApplied.ShouldBeTrue();
    }

    [Fact]
    public async Task FindUnchangedAsync_ConcurrentPromotion_SeesIndexedOrPendingProof()
    {
        var (graph, _, revision) = await RetainAsync(preferred: true, ObservedContainer(canonical: false));
        var layout = graph.Manifest.ShouldBeOfType<RomReconstructionManifest.CdTracks>();
        var fingerprint = ImportSourceFingerprint.From(graph.ArtifactSize, Observed.UtcDateTime, 1, 2, 3, true).ShouldNotBeNull();
        const string path = "/imports/disc.chd";
        var members = new[] { new ImportSourceMember("track.bin", graph.Outputs.Single().RomId!.Value) };
        var proof = new ImportSourceCdProof(ImportSourceCdBinding.From(Publication(graph.Id, revision).Requirement),
            1, ["fixture"], ["track.bin"], layout.LayoutFingerprint().ToString());
        var archived = new ImportSourceRecord(path, "disc.chd", fingerprint, members, TrackingApplied: false) { CdProof = proof };
        var archivedJob = Guid.NewGuid();
        var ordinaryJob = Guid.NewGuid();
        var probe = new ImportSourceProbe(path, fingerprint) { RequiresTracking = true };

        await using var writer = database.CreateContext();
        var writerIndex = new ImportSourceIndex(writer);
        await writerIndex.RecordAsync(archivedJob, [archived], default);
        writer.Set<ImportSourceCdRecoveryEntity>().Add(new()
        {
            SourceWitness = fingerprint.Witness(path),
            JobId = ordinaryJob,
            CreatedAt = Observed,
            CdSource = JsonSerializer.Serialize(new ImportSourceCd(proof, members))
        });
        await writer.SaveChangesAsync();

        var promote = new AfterSourceLookup(async ct =>
            (await writerIndex.RecordAsync(ordinaryJob, [archived with { TrackingApplied = true }], ct))
                .ShouldBe(ImportSourceRecordingResult.Finished));
        await using var reader = new Romd.Persistence.RomdDbContext(database.CreateOptions(options => options.AddInterceptors(promote)));
        var before = (await new ImportSourceIndex(reader).FindUnchangedAsync([probe], default))[path];
        promote.Promoted.ShouldBeTrue();
        before.JobId.ShouldBe(archivedJob);
        before.TrackingApplied.ShouldBeFalse();
        before.CdRecovery.ShouldNotBeNull().JobId.ShouldBe(ordinaryJob);

        var after = (await writerIndex.FindUnchangedAsync([probe], default))[path];
        after.JobId.ShouldBe(ordinaryJob);
        after.TrackingApplied.ShouldBeTrue();
        after.CdRecovery.ShouldBeNull();
    }

    private sealed class AfterSourceLookup(Func<CancellationToken, Task> promote) : DbCommandInterceptor
    {
        internal bool Promoted { get; private set; }

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(DbCommand command, CommandExecutedEventData eventData,
            DbDataReader result, CancellationToken cancellationToken = default)
        {
            if (!Promoted && command.CommandText.Contains("FROM romd.\"ImportSourceEntries\"", StringComparison.Ordinal))
            {
                Promoted = true;
                await promote(cancellationToken);
            }
            return result;
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RecordAsync_StaleOrBusyCdReceipt_PreservesCurrentProof(bool busy)
    {
        var (graph, bindingId, revision) = await RetainAsync(preferred: true, ObservedContainer(canonical: false));
        var layout = graph.Manifest.ShouldBeOfType<RomReconstructionManifest.CdTracks>();
        var fingerprint = ImportSourceFingerprint.From(graph.ArtifactSize, Observed.UtcDateTime, 1, 2, 3, true).ShouldNotBeNull();
        const string path = "/imports/disc.chd";
        var members = new[] { new ImportSourceMember("track.bin", graph.Outputs.Single().RomId!.Value) };
        var original = Publication(graph.Id, revision);
        var oldProof = new ImportSourceCdProof(ImportSourceCdBinding.From(original.Requirement), 1, ["fixture"], ["track.bin"],
            layout.LayoutFingerprint().ToString());
        var oldRecord = new ImportSourceRecord(path, "disc.chd", fingerprint, members, TrackingApplied: true) { CdProof = oldProof };
        var historicalUpload = UploadJob.Create("disc.chd", Observed);
        var oldJob = historicalUpload.Id;
        var newJob = Guid.NewGuid();

        await using var db = database.CreateContext();
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(oldJob, [oldRecord], default);
        await SaveReceiptAsync(historicalUpload, oldProof, Observed, archiveOnly: false);

        var probe = new ImportSourceProbe(path, fingerprint) { RequiresTracking = true };
        (await index.FindUnchangedAsync([probe], default))[path].JobId.ShouldBe(oldJob);

        var replacement = Publication(graph.Id, Guid.NewGuid()) with
        {
            Requirement = original.Requirement with { FileFingerprint = "different" }
        };
        var store = new CatalogCdLayoutStore(db);
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            (await store.WithdrawAsync(bindingId, revision, default)).ShouldBeTrue();
            await MutateAsync(db, "requirement-fingerprint");
            (await store.PublishAsync(replacement, default)).IsError.ShouldBeFalse();
            await transaction.CommitAsync();
        }
        var newProof = oldProof with { Binding = ImportSourceCdBinding.From(replacement.Requirement) };
        var archiveUpload = UploadJob.Create("disc.chd", Observed.AddSeconds(1));
        await SaveReceiptAsync(archiveUpload, newProof, Observed.AddSeconds(1), archiveOnly: true);
        // The old indexed ordinary proof cannot hide a newer archive receipt for archive mode.
        // The same receipt has no tracking authority for an ordinary import.
        var archiveMatch = (await index.FindUnchangedAsync([probe with { RequiresTracking = false }], default))[path];
        archiveMatch.JobId.ShouldBe(oldJob);
        var archiveReceipt = archiveMatch.CdRecovery.ShouldNotBeNull();
        archiveReceipt.JobId.ShouldBe(archiveUpload.Id);
        archiveReceipt.TrackingApplied.ShouldBeFalse();
        archiveReceipt.Source.Proof.Binding.ShouldBe(newProof.Binding);
        (await index.FindUnchangedAsync([probe], default))[path].CdRecovery.ShouldBeNull();

        var newRecord = oldRecord with { CdProof = newProof };
        await index.RecordAsync(newJob, [newRecord], default);
        (await index.FindUnchangedAsync([probe], default))[path].JobId.ShouldBe(newJob);

        if (busy)
        {
            await using var blocker = database.CreateContext();
            await using var block = await blocker.Database.BeginTransactionAsync();
            await blocker.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(9415, {graph.Id})");
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            (await index.RecordAsync(oldJob, [newRecord], deadline.Token)).ShouldBe(ImportSourceRecordingResult.CdProofBusy);
        }
        else
        {
            (await index.RecordAsync(oldJob, [oldRecord], default)).ShouldBe(ImportSourceRecordingResult.Finished);
        }

        var match = (await index.FindUnchangedAsync([probe], default))[path];
        match.JobId.ShouldBe(newJob);
        match.CdProof.ShouldNotBeNull().Binding.ShouldBe(newProof.Binding);
        match.Members.ShouldBe(members);
        match.TrackingApplied.ShouldBeTrue();
        var historical = match.CdRecovery.ShouldNotBeNull();
        historical.JobId.ShouldBe(oldJob);
        historical.Source.Proof.Binding.ShouldBe(oldProof.Binding);
        await using var cacheProbe = await db.Database.BeginTransactionAsync();
        var reader = new ImportSourceCdReader(db, new RomCdImportCatalogReader(db));
        (await reader.LockCurrentBindingStagedAsync(new(match.CdProof!, match.Members), default)).ShouldBe(ImportSourceCdReuse.Reusable);

        async Task SaveReceiptAsync(UploadJob upload, ImportSourceCdProof proof, DateTimeOffset createdAt, bool archiveOnly)
        {
            var item = JobItem.ForRom(upload.Id, "disc.chd", graph.ArtifactSize, RomIngestOutcome.Ingested,
                null, [1], 1, null, createdAt, archiveOnly).WithUploadIdentity();
            db.Jobs.Add(UploadJobEntity.FromDomain(upload));
            db.JobItems.Add(JobItemEntity.FromDomain(item));
            db.Set<ImportSourceCdRecoveryEntity>().Add(new()
            {
                JobId = upload.Id,
                CreatedAt = createdAt,
                ArchiveOnly = archiveOnly,
                SourceWitness = fingerprint.Witness(path),
                CdSource = JsonSerializer.Serialize(new ImportSourceCd(proof, members))
            });
            await db.SaveChangesAsync();
        }
    }
}
