using System.Text.Json;
using Microsoft.EntityFrameworkCore;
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
        var priorItem = JobItem.ForRom(oldJob, "disc.chd", graph.ArtifactSize, RomIngestOutcome.Ingested,
            null, [1], 1, null, Observed, archiveOnly: false).WithUploadIdentity();
        db.Jobs.Add(UploadJobEntity.FromDomain(historicalUpload));
        db.JobItems.Add(JobItemEntity.FromDomain(priorItem));
        db.Set<ImportSourceCdReceiptEntity>().Add(new()
        {
            JobItemId = priorItem.Id,
            SourceWitness = fingerprint.Witness(path),
            CdSource = JsonSerializer.Serialize(new ImportSourceCd(oldProof, members))
        });
        await db.SaveChangesAsync();

        var probe = new ImportSourceProbe(path, fingerprint);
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
    }
}
