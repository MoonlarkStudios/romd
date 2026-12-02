using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Source.Rom.Compressed;
using Romd.Domain.Source.Rom;
using Romd.Persistence.MediaFacts;

namespace Romd.Persistence.Repositories;

/// <summary>Validates the compound proof without decoding, publishing or changing catalog authority.</summary>
public sealed class ImportSourceCdReader(RomdDbContext db, IRomCdImportCatalogReader catalog) : IImportSourceCdReader
{
    public async Task<ImportSourceCdReuse> LockCurrentBindingStagedAsync(ImportSourceCd source, CancellationToken ct)
    {
        var proof = source.Proof;
        if (proof.RepresentationId <= 0 || proof.CatalogFileId <= 0 || proof.TitleId <= 0 ||
            proof.PlatformKeys is not { Count: >= 1 and <= 32 } || proof.PlatformKeys.Any(string.IsNullOrWhiteSpace) ||
            source.Members is not { Count: >= 1 and <= 99 } ||
            source.Members.Any(member => member.RomId <= 0 || string.IsNullOrWhiteSpace(member.MemberPath)) ||
            source.Members.Select(member => member.MemberPath).Distinct(StringComparer.Ordinal).Count() != source.Members.Count)
            return ImportSourceCdReuse.Missing;

        // Binding writers take the exclusive fence. Follow CD publication's topology -> release -> logical -> graph
        // order without waiting for a lock that would make this best-effort cache hit contend with a writer.
        if (!await CatalogTopologyFence.TryAcquireSharedAsync(db, ct))
            return ImportSourceCdReuse.Busy;
        int[] releases = await db.Database.SqlQuery<int>($"""
            SELECT release."Id" AS "Value" FROM romd."CatalogReleases" release
            JOIN romd."CatalogCdLayoutBindings" binding ON binding."CatalogReleaseId" = release."Id"
            WHERE binding."CatalogFileId" = {proof.CatalogFileId} AND binding."RepresentationId" = {proof.RepresentationId}
            FOR SHARE OF release SKIP LOCKED
            """).ToArrayAsync(ct);
        if (releases.Length != 1)
        {
            var currentBinding = await CatalogCdLayoutRead.ReadAsync(db, proof.CatalogFileId, ct);
            return currentBinding?.RepresentationId == proof.RepresentationId ? ImportSourceCdReuse.Busy : ImportSourceCdReuse.Missing;
        }
        int[] romIds = source.Members.Select(member => member.RomId).Distinct().ToArray();
        if ((await ImportSourceIndex.LockLiveRomsStagedAsync(db, romIds, ct)).Count != romIds.Length)
            return await db.RomFiles.CountAsync(row => romIds.Contains(row.Id), ct) == romIds.Length
                ? ImportSourceCdReuse.Busy : ImportSourceCdReuse.Missing;
        int[] graphs = await db.Database.SqlQuery<int>($"""
            SELECT "Id" AS "Value" FROM romd."Representations"
            WHERE "Id" = {proof.RepresentationId} AND pg_try_advisory_xact_lock_shared(9415, "Id")
            FOR SHARE SKIP LOCKED
            """).ToArrayAsync(ct);
        if (graphs.Length != 1)
            return await db.RomRepresentations.AnyAsync(row => row.Id == proof.RepresentationId, ct)
                ? ImportSourceCdReuse.Busy : ImportSourceCdReuse.Missing;

        var binding = await CatalogCdLayoutRead.ReadAsync(db, proof.CatalogFileId, ct);
        if (binding is null || binding.RepresentationId != proof.RepresentationId || binding.Requirement.ReleaseId != releases[0])
            return ImportSourceCdReuse.Missing;
        var archive = (await new MediaFactReader(db).ReadLockedPublicationAsync(graphs, ct)).GetValueOrDefault(proof.RepresentationId);
        if (archive?.Manifest is not RomReconstructionManifest.CdTracks manifest ||
            archive.Outputs.Count != source.Members.Count || archive.Outputs.Count != manifest.Tracks.Count)
            return ImportSourceCdReuse.Missing;

        var members = source.Members.ToDictionary(member => member.MemberPath, member => member.RomId, StringComparer.Ordinal);
        var tracks = new List<RomCdImportTrack>(members.Count);
        foreach (var output in archive.Outputs)
        {
            if (output.Selector is not RomOutputSelector.Member selector ||
                manifest.Members[selector.Ordinal] is not RomCdBinMember { Tracks: [int trackNumber] } bin ||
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
            current.Value.Bins.All(bin => manifest.Members.OfType<RomCdBinMember>().Any(member =>
                member.Path == bin.Requirement.Name && member.Tracks[0] == bin.Track.Number));
        return reusable ? ImportSourceCdReuse.Reusable : ImportSourceCdReuse.Missing;
    }
}
