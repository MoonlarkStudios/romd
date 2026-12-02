using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using Romd.Admin.Application.Catalog;
using Romd.Domain.Hashing;

namespace Romd.Persistence.Catalog;

/// <summary>Applies the catalog rebuild's child differences in its existing transaction.</summary>
public static class CatalogProjectionChildren
{
    public sealed record Release(int Id, IReadOnlyList<File> Files, IReadOnlyList<Source> Sources,
        IReadOnlyList<int> RegionIds, IReadOnlyList<int> LanguageIds);

    public sealed record File(string Fingerprint, FilePayload Payload, IReadOnlyList<FileSource> Sources);

    public readonly record struct FilePayload(string Name, long Size, Crc32? Crc, Md5? Md5, Sha1? Sha1, string? Status, bool IsDisk);

    public sealed record Source(int SourceEntryId, string ProviderClaimKey, int? AssertedTitleId);

    public sealed record FileSource(int SourceEntryId, string ProviderClaimKey, CatalogSourceRequirementKind Kind, string ProviderRequirementKey);

    private readonly record struct FileKey(int ReleaseId, string Fingerprint);
    private readonly record struct FileRow(int Id, FileKey Key, FilePayload Payload);
    private readonly record struct SourceRow(int Id, int ReleaseId, int EntryId, string ClaimKey, int? TitleId);
    private readonly record struct RequirementKey(int EntryId, string ClaimKey, string Kind, string Requirement);
    private readonly record struct FileSourceRow(int Id, FileKey File, RequirementKey Requirement);

    public static async Task ApplyAsync(RomdDbContext db, int platformId, IReadOnlyList<Release> desired, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Catalog projection child writes require the caller's rebuild transaction.");

        var releases = db.CatalogReleases.Where(release => release.PlatformId == platformId);
        var files = from file in db.CatalogReleaseFiles
                    join release in releases on file.CatalogReleaseId equals release.Id
                    select file;
        var existingFiles = await files.Select(file => new FileRow(file.Id, new(file.CatalogReleaseId, file.FileFingerprint),
            new(file.Name, file.Size, file.Crc, file.Md5, file.Sha1, file.Status, file.IsDisk))).ToArrayAsync(ct);
        var desiredFiles = desired.SelectMany(release => release.Files.Select(file =>
            new FileRow(0, new(release.Id, file.Fingerprint), file.Payload)));
        var fileDiff = Diff(existingFiles, desiredFiles, row => row.Key, row => row.Id,
            (before, after) => before.Payload == after.Payload);

        var existingFileSources = await (from source in db.CatalogReleaseFileSources
                                         join file in files on source.CatalogReleaseFileId equals file.Id
                                         select new FileSourceRow(source.Id, new(file.CatalogReleaseId, file.FileFingerprint),
                                             new(source.SourceEntryId, source.ProviderClaimKey, source.RequirementKind, source.ProviderRequirementKey)))
            .ToArrayAsync(ct);
        var desiredFileSources = desired.SelectMany(release => release.Files.SelectMany(file => file.Sources.Select(source =>
            new FileSourceRow(0, new(release.Id, file.Fingerprint),
                new(source.SourceEntryId, source.ProviderClaimKey, source.Kind.ToString(), source.ProviderRequirementKey)))));
        var fileSourceDiff = Diff(existingFileSources, desiredFileSources, row => row.Requirement, row => row.Id,
            (before, after) => before.File == after.File);
        await WriteFileGraphAsync(db, fileDiff.Deletes, fileDiff.Writes, fileSourceDiff.Deletes, fileSourceDiff.Writes, ct);

        var existingSources = await (from source in db.CatalogReleaseSources
                                     join release in releases on source.CatalogReleaseId equals release.Id
                                     select new SourceRow(source.Id, release.Id, source.SourceEntryId, source.ProviderClaimKey, source.AssertedTitleId))
            .ToArrayAsync(ct);
        var desiredSources = desired.SelectMany(release => release.Sources.Select(source =>
            new SourceRow(0, release.Id, source.SourceEntryId, source.ProviderClaimKey, source.AssertedTitleId)));
        var sourceDiff = Diff(existingSources, desiredSources, row => row.EntryId, row => row.Id,
            (before, after) => (before.ReleaseId, before.ClaimKey, before.TitleId) == (after.ReleaseId, after.ClaimKey, after.TitleId));
        await WriteSourcesAsync(db, sourceDiff.Deletes, sourceDiff.Writes, ct);

        await ApplyRegionsAsync(db, releases, desired, ct);
        await ApplyLanguagesAsync(db, releases, desired, ct);
    }

    private static (int[] Deletes, List<(int Id, T Value)> Writes) Diff<T, TKey>(IEnumerable<T> existing, IEnumerable<T> desired,
        Func<T, TKey> key, Func<T, int> id, Func<T, T, bool> payloadMatches) where TKey : notnull
    {
        var remaining = existing.ToDictionary(key);
        var writes = new List<(int, T)>();
        foreach (var row in desired)
        {
            if (!remaining.Remove(key(row), out var previous))
                writes.Add((0, row));
            else if (!payloadMatches(previous, row))
                writes.Add((id(previous), row));
        }
        return (remaining.Values.Select(id).ToArray(), writes);
    }

    private static async Task WriteFileGraphAsync(RomdDbContext db, int[] fileDeletes,
        IReadOnlyList<(int Id, FileRow Value)> fileWrites, int[] sourceDeletes,
        IReadOnlyList<(int Id, FileSourceRow Value)> sourceWrites, CancellationToken ct)
    {
        if (fileDeletes.Length == 0 && fileWrites.Count == 0 && sourceDeletes.Length == 0 && sourceWrites.Count == 0)
            return;

        // A requirement can move to another canonical file. Repoint it before the old file's cascade runs.
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            WITH changes AS (
                SELECT * FROM unnest(
                    {fileWrites.Select(row => row.Id).ToArray()}, {fileWrites.Select(row => row.Value.Key.ReleaseId).ToArray()},
                    {fileWrites.Select(row => row.Value.Key.Fingerprint).ToArray()}, {fileWrites.Select(row => row.Value.Payload.Name).ToArray()},
                    {fileWrites.Select(row => row.Value.Payload.Size).ToArray()}, {Hashes(fileWrites.Select(row => row.Value.Payload.Crc?.ToArray()))},
                    {Hashes(fileWrites.Select(row => row.Value.Payload.Md5?.ToArray()))}, {Hashes(fileWrites.Select(row => row.Value.Payload.Sha1?.ToArray()))},
                    {fileWrites.Select(row => row.Value.Payload.Status).ToArray()}, {fileWrites.Select(row => row.Value.Payload.IsDisk).ToArray()})
                AS changed(id, release_id, fingerprint, name, size_bytes, crc, md5, sha1, status, is_disk)
            ), updated AS (
                UPDATE romd."CatalogReleaseFiles" AS file
                SET ("Name", "Size", "Crc", "Md5", "Sha1", "Status", "IsDisk") =
                    (changes.name, changes.size_bytes, changes.crc, changes.md5, changes.sha1, changes.status, changes.is_disk)
                FROM changes
                WHERE file."Id" = changes.id
                    AND (file."Name", file."Size", file."Crc", file."Md5", file."Sha1", file."Status", file."IsDisk")
                        IS DISTINCT FROM (changes.name, changes.size_bytes, changes.crc, changes.md5, changes.sha1, changes.status, changes.is_disk)
            )
            INSERT INTO romd."CatalogReleaseFiles" ("CatalogReleaseId", "FileFingerprint", "Name", "Size", "Crc", "Md5", "Sha1", "Status", "IsDisk")
            SELECT release_id, fingerprint, name, size_bytes, crc, md5, sha1, status, is_disk FROM changes WHERE id = 0;
            DELETE FROM romd."CatalogReleaseFileSources" WHERE "Id" = ANY({sourceDeletes});
            WITH changes AS (
                SELECT input.*, file."Id" AS file_id
                FROM unnest(
                    {sourceWrites.Select(row => row.Id).ToArray()}, {sourceWrites.Select(row => row.Value.File.ReleaseId).ToArray()},
                    {sourceWrites.Select(row => row.Value.File.Fingerprint).ToArray()}, {sourceWrites.Select(row => row.Value.Requirement.EntryId).ToArray()},
                    {sourceWrites.Select(row => row.Value.Requirement.ClaimKey).ToArray()}, {sourceWrites.Select(row => row.Value.Requirement.Kind).ToArray()},
                    {sourceWrites.Select(row => row.Value.Requirement.Requirement).ToArray()})
                AS input(id, release_id, fingerprint, entry_id, claim_key, kind, requirement)
                LEFT JOIN romd."CatalogReleaseFiles" AS file
                    ON file."CatalogReleaseId" = input.release_id AND file."FileFingerprint" = input.fingerprint
            ), updated AS (
                UPDATE romd."CatalogReleaseFileSources" AS source
                SET "CatalogReleaseFileId" = changes.file_id
                FROM changes
                WHERE source."Id" = changes.id AND source."CatalogReleaseFileId" IS DISTINCT FROM changes.file_id
            )
            INSERT INTO romd."CatalogReleaseFileSources" ("CatalogReleaseFileId", "SourceEntryId", "ProviderClaimKey", "RequirementKind", "ProviderRequirementKey")
            SELECT file_id, entry_id, claim_key, kind, requirement FROM changes WHERE id = 0;
            DELETE FROM romd."CatalogReleaseFiles" WHERE "Id" = ANY({fileDeletes});
            """, ct);
    }

    private static NpgsqlParameter Hashes(IEnumerable<byte[]?> values) =>
        new() { NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Bytea, Value = values.ToArray() };

    private static async Task WriteSourcesAsync(RomdDbContext db, int[] deletes,
        IReadOnlyList<(int Id, SourceRow Value)> writes, CancellationToken ct)
    {
        if (deletes.Length == 0 && writes.Count == 0)
            return;

        await db.Database.ExecuteSqlInterpolatedAsync($"""
            DELETE FROM romd."CatalogReleaseSources" WHERE "Id" = ANY({deletes});
            WITH changes AS (
                SELECT * FROM unnest(
                    {writes.Select(row => row.Id).ToArray()}, {writes.Select(row => row.Value.ReleaseId).ToArray()},
                    {writes.Select(row => row.Value.EntryId).ToArray()}, {writes.Select(row => row.Value.ClaimKey).ToArray()},
                    {writes.Select(row => row.Value.TitleId).ToArray()})
                AS changed(id, release_id, entry_id, claim_key, title_id)
            ), updated AS (
                UPDATE romd."CatalogReleaseSources" AS source
                SET ("CatalogReleaseId", "ProviderClaimKey", "AssertedTitleId") = (changes.release_id, changes.claim_key, changes.title_id)
                FROM changes
                WHERE source."Id" = changes.id
                    AND (source."CatalogReleaseId", source."ProviderClaimKey", source."AssertedTitleId")
                        IS DISTINCT FROM (changes.release_id, changes.claim_key, changes.title_id)
            )
            INSERT INTO romd."CatalogReleaseSources" ("CatalogReleaseId", "SourceEntryId", "ProviderClaimKey", "AssertedTitleId")
            SELECT release_id, entry_id, claim_key, title_id FROM changes WHERE id = 0;
            """, ct);
    }

    private static async Task ApplyRegionsAsync(RomdDbContext db, IQueryable<Entities.CatalogReleaseEntity> releases,
        IReadOnlyList<Release> desired, CancellationToken ct)
    {
        var stored = (await (from region in db.CatalogReleaseRegions
                             join release in releases on region.CatalogReleaseId equals release.Id
                             select new { ReleaseId = release.Id, region.RegionId }).ToArrayAsync(ct))
            .Select(row => (row.ReleaseId, row.RegionId)).ToHashSet();
        var target = desired.SelectMany(release => release.RegionIds.Select(region => (ReleaseId: release.Id, RegionId: region))).ToHashSet();
        var deletes = stored.Except(target).ToArray();
        var inserts = target.Except(stored).ToArray();
        if (deletes.Length == 0 && inserts.Length == 0)
            return;
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            DELETE FROM romd."CatalogReleaseRegions" AS region
            USING unnest({deletes.Select(row => row.ReleaseId).ToArray()}, {deletes.Select(row => row.RegionId).ToArray()}) AS removed(release_id, region_id)
            WHERE (region."CatalogReleaseId", region."RegionId") = (removed.release_id, removed.region_id);
            INSERT INTO romd."CatalogReleaseRegions" ("CatalogReleaseId", "RegionId")
            SELECT * FROM unnest({inserts.Select(row => row.ReleaseId).ToArray()}, {inserts.Select(row => row.RegionId).ToArray()});
            """, ct);
    }

    private static async Task ApplyLanguagesAsync(RomdDbContext db, IQueryable<Entities.CatalogReleaseEntity> releases,
        IReadOnlyList<Release> desired, CancellationToken ct)
    {
        var stored = (await (from language in db.CatalogReleaseLanguages
                             join release in releases on language.CatalogReleaseId equals release.Id
                             select new { ReleaseId = release.Id, language.GameLanguageId }).ToArrayAsync(ct))
            .Select(row => (row.ReleaseId, row.GameLanguageId)).ToHashSet();
        var target = desired.SelectMany(release => release.LanguageIds.Select(language => (ReleaseId: release.Id, GameLanguageId: language))).ToHashSet();
        var deletes = stored.Except(target).ToArray();
        var inserts = target.Except(stored).ToArray();
        if (deletes.Length == 0 && inserts.Length == 0)
            return;
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            DELETE FROM romd."CatalogReleaseLanguages" AS language
            USING unnest({deletes.Select(row => row.ReleaseId).ToArray()}, {deletes.Select(row => row.GameLanguageId).ToArray()}) AS removed(release_id, language_id)
            WHERE (language."CatalogReleaseId", language."GameLanguageId") = (removed.release_id, removed.language_id);
            INSERT INTO romd."CatalogReleaseLanguages" ("CatalogReleaseId", "GameLanguageId")
            SELECT * FROM unnest({inserts.Select(row => row.ReleaseId).ToArray()}, {inserts.Select(row => row.GameLanguageId).ToArray()});
            """, ct);
    }
}
