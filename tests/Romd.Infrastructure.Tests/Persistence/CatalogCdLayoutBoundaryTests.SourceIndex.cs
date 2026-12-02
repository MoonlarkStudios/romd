using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Source.Rom;
using Romd.Persistence.Catalog;
using Romd.Persistence.MediaFacts;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class CatalogCdLayoutBoundaryTests
{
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
        var oldJob = Guid.NewGuid();
        var newJob = Guid.NewGuid();

        await using var db = database.CreateContext();
        var index = new ImportSourceIndex(db);
        await index.RecordAsync(oldJob, [oldRecord], default);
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
            await index.RecordAsync(oldJob, [newRecord], deadline.Token);
        }
        else
        {
            await index.RecordAsync(oldJob, [oldRecord], default);
        }

        var match = (await index.FindUnchangedAsync([probe], default))[path];
        match.JobId.ShouldBe(newJob);
        match.CdProof.ShouldNotBeNull().Binding.ShouldBe(newProof.Binding);
        match.Members.ShouldBe(members);
        match.TrackingApplied.ShouldBeTrue();
        await using var cacheProbe = await db.Database.BeginTransactionAsync();
        var reader = new ImportSourceCdReader(db, new RomCdImportCatalogReader(db));
        (await reader.LockCurrentBindingStagedAsync(new(match.CdProof!, match.Members), default)).ShouldBe(ImportSourceCdReuse.Reusable);
    }
}
