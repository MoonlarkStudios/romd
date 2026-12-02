using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Source.Rom.Compressed;
using Romd.Domain.Source.Rom;
using Romd.Persistence.Entities;
using Romd.Persistence.MediaFacts;

namespace Romd.Persistence.Repositories;

/// <summary>Validates the compound proof without decoding, publishing or changing catalog authority.</summary>
public sealed class ImportSourceCdReader(RomdDbContext db, IRomCdImportCatalogReader catalog) : IImportSourceCdReader
{
    public async Task<IReadOnlyDictionary<Guid, ImportSourceCdReceipt>> ReadReceiptsAsync(Guid jobId, CancellationToken ct)
    {
        var rows = await (from item in db.JobItems
                          join receipt in db.Set<ImportSourceCdReceiptEntity>() on item.Id equals receipt.JobItemId
                          where item.JobId == jobId
                          select receipt).ToArrayAsync(ct);
        return rows.ToDictionary(row => row.JobItemId,
            row => new ImportSourceCdReceipt(row.SourceWitness, JsonSerializer.Deserialize<ImportSourceCd>(row.CdSource)
                ?? throw new InvalidDataException("The committed CD source receipt has no proof.")));
    }

    public async Task<ImportSourceCdReuse> LockCurrentBindingStagedAsync(ImportSourceCd source, CancellationToken ct)
    {
        var proof = source.Proof;
        if (proof.Binding is not { FileId: > 0, ReleaseId: > 0 } || proof.TitleId <= 0 ||
            proof.PlatformKeys is not { Count: >= 1 and <= 32 } || proof.PlatformKeys.Any(string.IsNullOrWhiteSpace) ||
            source.Members is not { Count: >= 1 and <= 99 } ||
            proof.TrackPaths?.Count != source.Members.Count ||
            source.Members.Any(member => member.RomId <= 0 || string.IsNullOrWhiteSpace(member.MemberPath)) ||
            source.Members.Select(member => member.MemberPath).Distinct(StringComparer.Ordinal).Count() != source.Members.Count)
            return ImportSourceCdReuse.Missing;

        // Binding writers take the exclusive fence. Follow CD publication's topology -> release -> logical -> graph
        // order without waiting for a lock that would make this best-effort cache hit contend with a writer.
        if (!await CatalogTopologyFence.TryAcquireSharedAsync(db, ct))
            return ImportSourceCdReuse.Busy;
        int[] boundGraphs = await db.Database.SqlQuery<int>($"""
            SELECT binding."RepresentationId" AS "Value" FROM romd."CatalogReleases" release
            JOIN romd."CatalogCdLayoutBindings" binding ON binding."CatalogReleaseId" = release."Id"
            WHERE binding."CatalogFileId" = {proof.Binding.FileId} AND release."Id" = {proof.Binding.ReleaseId}
            FOR SHARE OF release SKIP LOCKED
            """).ToArrayAsync(ct);
        if (boundGraphs.Length != 1)
        {
            var currentBinding = await CatalogCdLayoutRead.ReadAsync(db, proof.Binding.FileId, ct);
            return currentBinding is not null && ImportSourceCdBinding.From(currentBinding.Requirement) == proof.Binding
                ? ImportSourceCdReuse.Busy : ImportSourceCdReuse.Missing;
        }
        int representationId = boundGraphs[0];
        int[] romIds = source.Members.Select(member => member.RomId).Distinct().ToArray();
        if ((await ImportSourceIndex.LockLiveRomsStagedAsync(db, romIds, ct)).Count != romIds.Length)
            return await db.RomFiles.CountAsync(row => romIds.Contains(row.Id), ct) == romIds.Length
                ? ImportSourceCdReuse.Busy : ImportSourceCdReuse.Missing;
        int[] graphs = await db.Database.SqlQuery<int>($"""
            SELECT "Id" AS "Value" FROM romd."Representations"
            WHERE "Id" = {representationId} AND pg_try_advisory_xact_lock_shared(9415, "Id")
            FOR SHARE SKIP LOCKED
            """).ToArrayAsync(ct);
        if (graphs.Length != 1)
            return await db.RomRepresentations.AnyAsync(row => row.Id == representationId, ct)
                ? ImportSourceCdReuse.Busy : ImportSourceCdReuse.Missing;

        var binding = await CatalogCdLayoutRead.ReadAsync(db, proof.Binding.FileId, ct);
        if (binding is null || binding.RepresentationId != representationId || ImportSourceCdBinding.From(binding.Requirement) != proof.Binding)
            return ImportSourceCdReuse.Missing;
        var archive = (await new MediaFactReader(db).ReadLockedPublicationAsync(graphs, ct)).GetValueOrDefault(representationId);
        if (archive?.Manifest is not RomReconstructionManifest.CdTracks manifest ||
            archive.Outputs.Count != source.Members.Count || archive.Outputs.Count != manifest.Tracks.Count ||
            manifest.LayoutFingerprint().ToString() != proof.LayoutFingerprint)
            return ImportSourceCdReuse.Missing;

        var members = source.Members.ToDictionary(member => member.MemberPath, member => member.RomId, StringComparer.Ordinal);
        var tracks = new List<RomCdImportTrack>(members.Count);
        foreach (var output in archive.Outputs)
        {
            if (output.Selector is not RomOutputSelector.Member selector ||
                manifest.Members[selector.Ordinal] is not RomCdBinMember { Tracks: [int trackNumber] } bin ||
                trackNumber > proof.TrackPaths.Count || proof.TrackPaths[trackNumber - 1] != bin.Path ||
                !members.Remove(bin.Path, out int romId) || output.RomId != romId)
                return ImportSourceCdReuse.Missing;
            tracks.Add(new(trackNumber, output.Identity));
        }
        tracks.Sort((left, right) => left.Number.CompareTo(right.Number));
        // The live binding proves this graph still covers the retained release. Re-run selection to
        // reject another compatible catalog release introduced by a DAT, even if the old binding remains live.
        var current = RomCdImportBindings.Select(tracks,
            await catalog.FindAsync(tracks.Select(track => track.Identity).ToArray(), proof.PlatformKeys, ct), proof.PlatformKeys);
        bool reusable = !current.IsError && current.Value.TitleId == proof.TitleId && current.Value.Cue == binding.Requirement &&
            current.Value.Bins.Select(bin => bin.Requirement.Name).SequenceEqual(proof.TrackPaths, StringComparer.Ordinal);
        return reusable ? ImportSourceCdReuse.Reusable : ImportSourceCdReuse.Missing;
    }
}
