using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Application.Common.Ids;
using Romd.Contracts.Management.Models;
using Romd.Domain.Hashing;
using Romd.Domain.Identity;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Infrastructure.Import;
using Romd.Media.TestSupport;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Endpoints;

[Collection(IntegrationTestCollection.Name)]
public sealed class ImportFromPathEndpointsTests(IntegrationTestFixture fixture)
{
    private string CreateSourceTree(out string topFile, out string nestedFile)
    {
        string sourceRoot = Path.Combine(fixture.ImportRootPath, $"roms-{Guid.NewGuid():N}");
        Directory.CreateDirectory(Path.Combine(sourceRoot, "nested"));
        topFile = Path.Combine(sourceRoot, "top.rom");
        nestedFile = Path.Combine(sourceRoot, "nested", "deep.rom");
        File.WriteAllBytes(topFile, [0x10, 0x20, 0x30, 0x40]);
        File.WriteAllBytes(nestedFile, [0x50, 0x60, 0x70, 0x80]);
        return sourceRoot;
    }

    private static async Task<(HttpStatusCode Status, string? ErrorCode)> PostImportAsync(
        HttpClient client,
        object body)
    {
        using var response = await client.PostAsJsonAsync("/api/upload/from-path", body);
        string content = await response.Content.ReadAsStringAsync();
        string? errorCode = null;
        if (!response.IsSuccessStatusCode && content.Length > 0)
        {
            using var doc = JsonDocument.Parse(content);
            if (doc.RootElement.TryGetProperty("errorCode", out var codeProperty))
            {
                errorCode = codeProperty.GetString();
            }
        }

        return (response.StatusCode, errorCode);
    }

    private static async Task WaitForConditionAsync(Func<bool> condition, string description)
    {
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(10);
        while (DateTime.UtcNow < deadline)
        {
            if (condition())
            {
                return;
            }

            await Task.Delay(50);
        }

        throw new TimeoutException($"Condition not met within 10 seconds: {description}");
    }

    [Fact]
    public async Task ImportFromPath_CopyMode_Returns202AndCompletesRetainingSources()
    {
        string sourceRoot = CreateSourceTree(out string topFile, out string nestedFile);
        using var client = fixture.CreateAuthenticatedClient();

        using var response = await client.PostAsJsonAsync(
            "/api/upload/from-path",
            new { path = sourceRoot, allowUnidentified = true });
        var accepted = await response.Content.ReadFromJsonAsync<JobReference>();

        response.StatusCode.ShouldBe(HttpStatusCode.Accepted);
        response.Headers.Location.ShouldNotBeNull();
        accepted.ShouldNotBeNull();

        await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());

        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var persisted = await db.Set<UploadJobEntity>()
            .AsNoTracking()
            .SingleAsync(job => job.Id == accepted.JobId);
        persisted.ImportSourcePath.ShouldBe(sourceRoot);
        persisted.ImportMove.ShouldBeFalse();
        persisted.SourceFilename.ShouldBe($"{Path.GetFileName(sourceRoot)}/");
        persisted.RomsDiscovered.ShouldBe(2);
        persisted.GetErrors().ShouldBeEmpty();
        persisted.Phase.ShouldBe("Completed");
        (persisted.RomsIngested + persisted.RomsDeduplicated).ShouldBe(2);

        // Copy mode: source originals are never touched.
        File.Exists(topFile).ShouldBeTrue();
        File.Exists(nestedFile).ShouldBeTrue();
    }

    [Fact]
    public async Task ImportFromPath_MoveMode_DeletesSourcesOnlyAfterCompletion()
    {
        string sourceRoot = CreateSourceTree(out string topFile, out string nestedFile);
        using var client = fixture.CreateAuthenticatedClient();
        Guid requestId = Guid.NewGuid();
        var body = new { path = sourceRoot, move = true, allowUnidentified = true, requestId };

        using var response = await client.PostAsJsonAsync("/api/upload/from-path", body);
        var accepted = await response.Content.ReadFromJsonAsync<JobReference>();

        response.StatusCode.ShouldBe(HttpStatusCode.Accepted);
        accepted.ShouldNotBeNull();
        accepted.JobId.ShouldBe(requestId);

        await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());

        // The terminal cleanup hook runs just after the completion checkpoint becomes visible.
        string manifestPath = Path.Combine(
            fixture.DataDirectoryPath, "temp", "jobs", $"{accepted.JobId:N}.import.json");
        await WaitForConditionAsync(
            () => !File.Exists(topFile) && !File.Exists(nestedFile) && !File.Exists(manifestPath),
            "move-mode sources and manifest deleted after successful completion");

        using var replay = await client.PostAsJsonAsync("/api/upload/from-path", body);
        replay.StatusCode.ShouldBe(HttpStatusCode.Accepted);
        replay.Headers.Location.ShouldBe(response.Headers.Location);
        (await replay.Content.ReadFromJsonAsync<JobReference>()).ShouldBe(accepted);
        var conflict = await PostImportAsync(client, body with { move = false });
        conflict.ShouldBe((HttpStatusCode.Conflict, "Upload.RequestIdReused"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ImportFromPath_ArchiveNameCollidingWithSourceDirectory_IngestsBothFilesUnderDistinctPaths(bool move)
    {
        // Reviewer's F1 reproduction: the source holds game.zip (containing foo.rom with bytes A)
        // AND game/foo.rom (bytes B). Extraction must not overwrite or shadow game/foo.rom, whether
        // move mode copied it into the workspace or copy mode reads it in place: the archive's
        // foo.rom extracts into game.extracted, so each journal path names exactly its own bytes and
        // move-mode deletion of the original is authorized by the bytes that reached storage.
        byte[] archiveRomBytes = [0xA0, 0xA1, 0xA2, 0xA3];
        byte[] stagedRomBytes = [0xB0, 0xB1, 0xB2, 0xB3];
        string sourceRoot = Path.Combine(fixture.ImportRootPath, $"roms-{Guid.NewGuid():N}");
        Directory.CreateDirectory(Path.Combine(sourceRoot, "game"));
        string stagedFile = Path.Combine(sourceRoot, "game", "foo.rom");
        await File.WriteAllBytesAsync(stagedFile, stagedRomBytes);
        string archivePath = Path.Combine(sourceRoot, "game.zip");
        await using (var zipStream = File.Create(archivePath))
        using (var archive = new ZipArchive(zipStream, ZipArchiveMode.Create))
        {
            await using var entryStream = archive.CreateEntry("foo.rom").Open();
            entryStream.Write(archiveRomBytes);
        }
        if (!move)
            await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        var probes = new[] { stagedFile, archivePath }.Select(path =>
        {
            if (PathImportFiles.ReadCacheIdentity(path, TimeProvider.System) is not { } identity)
                return null;
            var fingerprint = ImportSourceFingerprint.From(identity.SizeBytes, identity.LastWriteTimeUtc, identity.Device,
                identity.Inode, identity.ChangeTimeNanoseconds, inodesAreStable: true);
            return fingerprint is null ? null : new ImportSourceProbe(path, fingerprint);
        }).OfType<ImportSourceProbe>().ToArray();
        if (!move && new DriveInfo(sourceRoot).DriveFormat is "apfs" or "ext4")
            probes.Length.ShouldBe(2);

        using var client = fixture.CreateAuthenticatedClient();
        using var response = await client.PostAsJsonAsync(
            "/api/upload/from-path",
            new { path = sourceRoot, move, allowUnidentified = true });
        var accepted = await response.Content.ReadFromJsonAsync<JobReference>();

        response.StatusCode.ShouldBe(HttpStatusCode.Accepted);
        accepted.ShouldNotBeNull();
        await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());

        var stagedSha1 = Sha1.FromBytes(SHA1.HashData(stagedRomBytes));
        var archiveSha1 = Sha1.FromBytes(SHA1.HashData(archiveRomBytes));
        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var stored = await db.Set<RomFileEntity>().AsNoTracking()
            .Where(rom => rom.Sha1 == stagedSha1 || rom.Sha1 == archiveSha1)
            .ToDictionaryAsync(rom => rom.Sha1, rom => rom.Id);
        var outcomes = await db.Set<JobItemEntity>().AsNoTracking().Where(item => item.JobId == accepted.JobId)
            .ToDictionaryAsync(item => item.FileName, item => item.RomFileId);
        outcomes.Count.ShouldBe(2);
        outcomes[Path.Combine("game", "foo.rom")].ShouldBe(stored[stagedSha1]);
        outcomes[Path.Combine("game.extracted", "foo.rom")].ShouldBe(stored[archiveSha1]);
        int indexRows = await db.Database.SqlQuery<int>($"""
            SELECT count(*)::int AS "Value" FROM romd."ImportSourceEntries" WHERE "JobId" = {accepted.JobId}
            """).SingleAsync();
        indexRows.ShouldBe(move ? 0 : probes.Length);
        var sourceIndex = scope.ServiceProvider.GetRequiredService<IImportSourceIndex>();
        var matches = await sourceIndex.FindUnchangedAsync(probes, default);
        matches.Keys.ShouldBe(move ? [] : probes.Select(probe => probe.AbsolutePath), ignoreOrder: true);
        foreach (var match in matches)
        {
            match.Value.JobId.ShouldBe(accepted.JobId);
            match.Value.TrackingApplied.ShouldBeTrue();
            bool archive = match.Key == archivePath;
            match.Value.Members.ShouldHaveSingleItem().ShouldBe(
                new ImportSourceMember(archive ? "foo.rom" : string.Empty, stored[archive ? archiveSha1 : stagedSha1]));
        }

        string manifestPath = Path.Combine(
            fixture.DataDirectoryPath, "temp", "jobs", $"{accepted.JobId:N}.import.json");
        if (!move)
        {
            File.ReadAllBytes(stagedFile).ShouldBe(stagedRomBytes);
            File.Exists(Path.Combine(sourceRoot, "game.zip")).ShouldBeTrue();
            await AssertCopyRerunAsync(client, sourceRoot, stagedFile, archivePath, db, sourceIndex, probes);
            return;
        }
        // The original is deleted only because its own bytes were durably stored.
        await WaitForConditionAsync(
            () => !File.Exists(stagedFile) && !File.Exists(manifestPath),
            "staged original and manifest deleted after its bytes were ingested");
    }

    private static async Task AssertCopyRerunAsync(HttpClient client, string sourceRoot, string stagedFile,
        string archivePath, RomdDbContext db, IImportSourceIndex sourceIndex, IReadOnlyCollection<ImportSourceProbe> probes)
    {
        async Task<Guid> RunAsync(bool allowUnidentified, bool? rescan = null)
        {
            Guid? requestId = rescan is true ? Guid.NewGuid() : null;
            using var response = await client.PostAsJsonAsync("/api/upload/from-path",
                new { path = sourceRoot, allowUnidentified, rescan, requestId });
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted);
            var accepted = (await response.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
            await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());
            return accepted.JobId;
        }

        Task<List<JobItemEntity>> OutcomesAsync(Guid id) => db.JobItems.AsNoTracking().Where(item => item.JobId == id).ToListAsync();

        var rerun = await RunAsync(allowUnidentified: true);
        var outcomes = await OutcomesAsync(rerun);
        outcomes.Select(item => item.FileName).ShouldBe(
            [Path.Combine("game", "foo.rom"), Path.Combine("game.extracted", "foo.rom")], ignoreOrder: true);
        outcomes.Count(item => item.Reason == JobItemReason.UnchangedSource).ShouldBe(probes.Count);
        outcomes.ShouldAllBe(item => item.Outcome == (int)JobItemOutcome.Deduplicated && item.RomFileId != null);
        var progress = await db.Set<UploadJobEntity>().AsNoTracking().SingleAsync(job => job.Id == rerun);
        progress.RomsDiscovered.ShouldBe(2);
        progress.RomsDeduplicated.ShouldBe(2);
        progress.ImportRescan.ShouldBeFalse();

        var rescan = await RunAsync(allowUnidentified: true, rescan: true);
        var rescanned = await OutcomesAsync(rescan);
        rescanned.Count.ShouldBe(2);
        rescanned.ShouldAllBe(item => item.Outcome == (int)JobItemOutcome.Deduplicated &&
            item.Reason != JobItemReason.UnchangedSource && item.RomFileId != null);
        (await db.Set<UploadJobEntity>().AsNoTracking().SingleAsync(job => job.Id == rescan)).ImportRescan.ShouldBeTrue();
        var refreshed = await sourceIndex.FindUnchangedAsync(probes, default);
        refreshed.Keys.ShouldBe(probes.Select(probe => probe.AbsolutePath), ignoreOrder: true);
        refreshed.Values.ShouldAllBe(match => match.JobId == rescan);

        var retry = new { path = sourceRoot, allowUnidentified = true, rescan = true, requestId = rescan };
        using var replay = await client.PostAsJsonAsync("/api/upload/from-path", retry);
        replay.StatusCode.ShouldBe(HttpStatusCode.Accepted);
        (await replay.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull().JobId.ShouldBe(rescan);
        (await PostImportAsync(client, retry with { rescan = false })).ShouldBe((HttpStatusCode.Conflict, "Upload.RequestIdReused"));
        var next = await OutcomesAsync(await RunAsync(allowUnidentified: true));
        next.Count(item => item.Reason == JobItemReason.UnchangedSource).ShouldBe(probes.Count);

        var restricted = await OutcomesAsync(await RunAsync(allowUnidentified: false));
        restricted.Count.ShouldBe(2);
        restricted.ShouldAllBe(item => item.Reason != JobItemReason.UnchangedSource);

        var priorWrite = File.GetLastWriteTimeUtc(stagedFile);
        byte[] rewritten = [0xC0, 0xC1, 0xC2, 0xC3];
        await File.WriteAllBytesAsync(stagedFile, rewritten);
        File.SetLastWriteTimeUtc(stagedFile, priorWrite);
        var mixed = await OutcomesAsync(await RunAsync(allowUnidentified: true));
        var archive = mixed.Single(item => item.FileName == Path.Combine("game.extracted", "foo.rom"));
        (archive.Reason == JobItemReason.UnchangedSource).ShouldBe(refreshed.ContainsKey(archivePath));
        var changed = mixed.Single(item => item.FileName == Path.Combine("game", "foo.rom"));
        changed.Reason.ShouldNotBe(JobItemReason.UnchangedSource);
        (await db.RomFiles.AsNoTracking().SingleAsync(row => row.Id == changed.RomFileId)).Sha1
            .ShouldBe(Sha1.FromBytes(SHA1.HashData(rewritten)));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ImportFromPath_ChangedRestrictedZip_ReusesOnlyStillIdentifiedLooseRom(bool replaceLooseDat)
    {
        string prefix = $"loose-cache-{Guid.NewGuid():N}";
        string root = Directory.CreateDirectory(Path.Combine(fixture.ImportRootPath, prefix)).FullName;
        string loosePath = Path.Combine(root, "loose.rom");
        string zipPath = Path.Combine(root, "pack.zip");
        byte[] loose = System.Text.Encoding.UTF8.GetBytes(prefix + " loose");
        byte[] old = System.Text.Encoding.UTF8.GetBytes(prefix + " old archive member");
        byte[] changed = System.Text.Encoding.UTF8.GetBytes(prefix + " new archive member");
        byte[] replacement = System.Text.Encoding.UTF8.GetBytes(prefix + " replacement catalog hash");
        await File.WriteAllBytesAsync(loosePath, loose);
        WriteArchive(old);
        await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        bool supportsIndex = PathImportFiles.ReadCacheIdentity(loosePath, TimeProvider.System) is not null;
        if (new DriveInfo(root).DriveFormat is "apfs" or "ext4")
            supportsIndex.ShouldBeTrue();

        using var client = fixture.CreateAuthenticatedClient();
        string looseDat = prefix + "-loose";
        await TestHelpers.UploadDatWithPlatformAsync(client, Catalog(looseDat, ("Loose", loose)), "loose.dat", "snes");
        await TestHelpers.UploadDatWithPlatformAsync(client, Catalog(prefix + "-zip", ("Old Zip", old), ("New Zip", changed)), "zip.dat", "snes");
        var initial = await RunAsync();
        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var matches = scope.ServiceProvider.GetRequiredService<IRomCatalogMatchReader>();
        var sha1 = Sha1.FromSpan(SHA1.HashData(loose));
        var titleId = (await matches.ReadAsync(sha1)).TitleIds.ShouldHaveSingleItem();
        var looseRom = (await db.JobItems.SingleAsync(item => item.JobId == initial && item.FileName == "loose.rom"))
            .RomFileId.ShouldNotBeNull();
        (await db.TrackedTitles.AnyAsync(tracked => tracked.TitleId == titleId)).ShouldBeTrue();
        using var untrack = await client.PutAsJsonAsync($"/api/titles/{IdCoder.Encode(titleId)}/tracking", new { tracked = false });
        untrack.IsSuccessStatusCode.ShouldBeTrue(await untrack.Content.ReadAsStringAsync());

        if (replaceLooseDat)
        {
            string datId = await TestHelpers.GetDatIdByNameAsync(client, looseDat);
            string document = Catalog(looseDat, ("Loose", replacement));
            using var previewContent = TestHelpers.CreateMultipartContent(document, "replacement.dat");
            using var preview = await client.PostAsync($"/api/dats/{datId}/replacements/preview", previewContent);
            preview.StatusCode.ShouldBe(HttpStatusCode.OK, await preview.Content.ReadAsStringAsync());
            using var digests = JsonDocument.Parse(await preview.Content.ReadAsStringAsync());
            using var form = TestHelpers.CreateMultipartContent(document, "replacement.dat");
            form.Add(new StringContent(digests.RootElement.GetProperty("activeSha256").GetString()!), "activeSha256");
            form.Add(new StringContent(digests.RootElement.GetProperty("candidateSha256").GetString()!), "candidateSha256");
            using var accepted = await client.PostAsync($"/api/dats/{datId}/replacements", form);
            accepted.StatusCode.ShouldBe(HttpStatusCode.Accepted, await accepted.Content.ReadAsStringAsync());
            var reference = (await accepted.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
            await TestHelpers.WaitForJobCompletionAsync(client, reference.JobId.ToString());
            (await matches.ReadAsync(sha1)).HasCatalogMatch.ShouldBeFalse();
        }

        File.Delete(zipPath);
        WriteArchive(changed);
        var rerun = await RunAsync();
        var row = await db.Set<UploadJobEntity>().SingleAsync(job => job.Id == rerun);
        row.Phase.ShouldBe("Completed");
        row.RomsIngested.ShouldBe(1);
        var outcomes = await db.JobItems.Where(item => item.JobId == rerun).ToDictionaryAsync(item => item.FileName);
        outcomes.Count.ShouldBe(2);
        outcomes["loose.rom"].RomFileId.ShouldBe(looseRom);
        outcomes["loose.rom"].Reason.ShouldBe(supportsIndex && !replaceLooseDat ? JobItemReason.UnchangedSource : null);
        outcomes[Path.Combine("pack", "member.rom")].Outcome.ShouldBe((int)JobItemOutcome.Ingested);
        (await db.TrackedTitles.AnyAsync(tracked => tracked.TitleId == titleId)).ShouldBe(!supportsIndex && !replaceLooseDat);

        async Task<Guid> RunAsync()
        {
            using var response = await client.PostAsJsonAsync("/api/upload/from-path", new { path = root });
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
            var accepted = (await response.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
            await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());
            return accepted.JobId;
        }

        void WriteArchive(byte[] bytes)
        {
            using var zip = ZipFile.Open(zipPath, ZipArchiveMode.Create);
            using var file = zip.CreateEntry("member.rom").Open();
            file.Write(bytes);
        }

        string Catalog(string name, params (string Label, byte[] Bytes)[] entries)
        {
            var games = entries.Select(entry => $"""
                <game name="{prefix} {entry.Label} (USA)">
                  <rom name="member.rom" size="{entry.Bytes.Length}" crc="{System.IO.Hashing.Crc32.HashToUInt32(entry.Bytes):x8}"
                       md5="{Convert.ToHexStringLower(MD5.HashData(entry.Bytes))}" sha1="{Convert.ToHexStringLower(SHA1.HashData(entry.Bytes))}"/>
                </game>
                """);
            return $"<datafile><header><name>{name}</name><description>{name}</description></header>{string.Concat(games)}</datafile>";
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task ImportFromPath_NewDatMatchesRetainedLooseRoms_TracksOnlyNewlyMatchedTitles(
        bool allowUnidentified, bool disableThenRestoreOriginal)
    {
        string prefix = $"archive-dat-cache-{Guid.NewGuid():N}";
        string root = Directory.CreateDirectory(Path.Combine(fixture.ImportRootPath, prefix)).FullName;
        string newTitlePath = Path.Combine(root, "new-title.rom");
        string knownPath = Path.Combine(root, "known.rom");
        byte[] newTitle = System.Text.Encoding.UTF8.GetBytes(prefix + " newly identified");
        byte[] known = System.Text.Encoding.UTF8.GetBytes(prefix + " already identified");
        await File.WriteAllBytesAsync(newTitlePath, newTitle);
        await File.WriteAllBytesAsync(knownPath, known);
        await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        bool supportsIndex = PathImportFiles.ReadCacheIdentity(newTitlePath, TimeProvider.System) is not null;
        if (new DriveInfo(root).DriveFormat is "apfs" or "ext4")
            supportsIndex.ShouldBeTrue();

        using var client = fixture.CreateAuthenticatedClient();
        await TestHelpers.UploadDatWithPlatformAsync(client, Catalog("known", ("Known", known)), "known.dat", "snes");
        var initial = await RunAsync(allow: true);
        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var matches = scope.ServiceProvider.GetRequiredService<IRomCatalogMatchReader>();
        var index = scope.ServiceProvider.GetRequiredService<IImportSourceIndex>();
        var prior = await db.JobItems.AsNoTracking().SingleAsync(item => item.JobId == initial && item.FileName == "new-title.rom");
        prior.Reason.ShouldBe(JobItemReason.KeptWithoutMatch);
        prior.ToDomain().MatchedTitleIds.ShouldBeEmpty();
        var retainedId = prior.RomFileId.ShouldNotBeNull();
        if (supportsIndex)
        {
            var match = await ProbeAsync(newTitlePath);
            match.Members.ShouldBe([ImportSourceMember.LooseFile(retainedId)]);
            match.TrackingApplied.ShouldBeTrue();
            match.JobId.ShouldBe(initial);
        }

        var archiveOnlyReplay = await RunAsync(allow: false, trackedOnly: true);
        var replayed = await db.JobItems.AsNoTracking().SingleAsync(item => item.JobId == archiveOnlyReplay && item.FileName == "known.rom");
        replayed.Outcome.ShouldBe((int)JobItemOutcome.Deduplicated);
        replayed.ArchiveOnly.ShouldBe(true);
        replayed.Reason.ShouldBeNull();
        if (supportsIndex)
        {
            var match = await ProbeAsync(knownPath);
            match.Members.ShouldBe([ImportSourceMember.LooseFile(replayed.RomFileId.ShouldNotBeNull())]);
            match.TrackingApplied.ShouldBeTrue();
            match.JobId.ShouldBe(initial);
        }

        int knownTitle = (await matches.ReadAsync(Sha1.FromSpan(SHA1.HashData(known)))).TitleIds.ShouldHaveSingleItem();
        (await db.TrackedTitles.AnyAsync(tracked => tracked.TitleId == knownTitle)).ShouldBeTrue();
        using var untrack = await client.PutAsJsonAsync($"/api/titles/{IdCoder.Encode(knownTitle)}/tracking", new { tracked = false });
        untrack.IsSuccessStatusCode.ShouldBeTrue(await untrack.Content.ReadAsStringAsync());

        string originalDat = await TestHelpers.GetDatIdByNameAsync(client, $"{prefix}-known");
        if (disableThenRestoreOriginal)
        {
            await SetOriginalStatusAsync("Disabled");
            (await matches.ReadAsync(Sha1.FromSpan(SHA1.HashData(known)))).TitleIds.ShouldBeEmpty();
        }

        byte[] member = System.Text.Encoding.UTF8.GetBytes(prefix + " archive ROM");
        using (var archive = ZipFile.Open(Path.Combine(root, "pack.zip"), ZipArchiveMode.Create))
        {
            using (var dat = new StreamWriter(archive.CreateEntry("catalog.dat").Open()))
                await dat.WriteAsync(Catalog("newly-matched",
                    ("New title", newTitle), ("New sibling", known), ("New Member", member)));
            using var entry = archive.CreateEntry("member.rom").Open();
            await entry.WriteAsync(member);
        }

        var rerun = await RunAsync(allowUnidentified);
        var row = await db.Set<UploadJobEntity>().SingleAsync(job => job.Id == rerun);
        row.Phase.ShouldBe("Completed");
        row.DatsSucceeded.ShouldBe(1);
        row.RomsIngested.ShouldBe(1);
        var outcomes = await db.JobItems.AsNoTracking().Where(item => item.JobId == rerun).ToDictionaryAsync(item => item.FileName);
        var newOutcome = outcomes["new-title.rom"];
        int gainedTitle = (await matches.ReadAsync(Sha1.FromSpan(SHA1.HashData(newTitle)))).TitleIds.ShouldHaveSingleItem();
        newOutcome.Reason.ShouldBeNull();
        newOutcome.Outcome.ShouldBe((int)JobItemOutcome.Deduplicated);
        newOutcome.RomFileId.ShouldBe(retainedId);
        newOutcome.ToDomain().MatchedTitleIds.ShouldBe([gainedTitle]);
        (await db.TrackedTitles.AnyAsync(tracked => tracked.TitleId == gainedTitle)).ShouldBeTrue();
        var knownOutcome = outcomes["known.rom"];
        knownOutcome.Reason.ShouldBeNull();
        knownOutcome.RomFileId.ShouldBe(replayed.RomFileId);
        var sharedTitleIds = (await matches.ReadAsync(Sha1.FromSpan(SHA1.HashData(known)))).TitleIds;
        sharedTitleIds.Count.ShouldBe(disableThenRestoreOriginal ? 1 : 2);
        int siblingTitle = sharedTitleIds.Single(id => id != knownTitle);
        knownOutcome.ToDomain().MatchedTitleIds.ShouldBe(sharedTitleIds, ignoreOrder: true);
        (await db.TrackedTitles.AnyAsync(tracked => tracked.TitleId == knownTitle)).ShouldBe(!supportsIndex && !disableThenRestoreOriginal);
        (await db.TrackedTitles.AnyAsync(tracked => tracked.TitleId == siblingTitle)).ShouldBeTrue();
        outcomes[Path.Combine("pack", "catalog.dat")].Outcome.ShouldBe((int)JobItemOutcome.DatRouted);
        outcomes[Path.Combine("pack", "member.rom")].Outcome.ShouldBe((int)JobItemOutcome.Ingested);

        if (disableThenRestoreOriginal)
        {
            await SetOriginalStatusAsync("Active");
            (await matches.ReadAsync(Sha1.FromSpan(SHA1.HashData(known)))).TitleIds.ShouldBe([knownTitle, siblingTitle], ignoreOrder: true);
            File.Delete(Path.Combine(root, "pack.zip"));
            // Make the next import process a DAT so it checks exact prior title coverage again.
            await File.WriteAllTextAsync(Path.Combine(root, "signal.dat"),
                Catalog("signal", ("New signal", System.Text.Encoding.UTF8.GetBytes(prefix + " signaling DAT ROM"))));
            var restored = await RunAsync(allow: false);
            var restoredRow = await db.Set<UploadJobEntity>().SingleAsync(job => job.Id == restored);
            restoredRow.Phase.ShouldBe("Completed");
            restoredRow.DatsSucceeded.ShouldBe(1);
            var restoredOutcome = await db.JobItems.AsNoTracking().SingleAsync(item => item.JobId == restored && item.FileName == "known.rom");
            restoredOutcome.RomFileId.ShouldBe(replayed.RomFileId);
            restoredOutcome.Reason.ShouldBe(supportsIndex ? JobItemReason.UnchangedSource : null);
            (await db.TrackedTitles.AnyAsync(tracked => tracked.TitleId == knownTitle)).ShouldBe(!supportsIndex);
        }

        async Task SetOriginalStatusAsync(string status)
        {
            using var response = await client.PatchAsJsonAsync($"/api/dats/{originalDat}/source-status", new { status });
            response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        }

        async Task<ImportSourceMatch> ProbeAsync(string path)
        {
            var identity = PathImportFiles.ReadCacheIdentity(path, TimeProvider.System).ShouldNotBeNull();
            var fingerprint = ImportSourceFingerprint.From(identity.SizeBytes, identity.LastWriteTimeUtc, identity.Device,
                identity.Inode, identity.ChangeTimeNanoseconds, inodesAreStable: true).ShouldNotBeNull();
            return (await index.FindUnchangedAsync([new(path, fingerprint)], default))[path];
        }

        async Task<Guid> RunAsync(bool allow, bool trackedOnly = false)
        {
            using var response = await client.PostAsJsonAsync("/api/upload/from-path",
                new { path = root, systemKey = "snes", allowUnidentified = allow ? true : (bool?)null, archiveOnly = trackedOnly, trackedOnly });
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
            var accepted = (await response.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
            await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());
            return accepted.JobId;
        }

        string Catalog(string name, params (string Label, byte[] Bytes)[] entries)
        {
            var games = entries.Select(entry => $"""
                <game name="{prefix} {entry.Label} (USA)">
                  <rom name="member.rom" size="{entry.Bytes.Length}" crc="{System.IO.Hashing.Crc32.HashToUInt32(entry.Bytes):x8}"
                       md5="{Convert.ToHexStringLower(MD5.HashData(entry.Bytes))}" sha1="{Convert.ToHexStringLower(SHA1.HashData(entry.Bytes))}"/>
                </game>
                """);
            return $"<datafile><header><name>{prefix}-{name}</name><description>{name}</description></header>{string.Concat(games)}</datafile>";
        }
    }

    [Fact]
    public async Task ImportFromPath_CachedArchiveMemberKeepsPhysicalBytesAndRequiresPriorOutcomes()
    {
        string root = Directory.CreateDirectory(Path.Combine(fixture.ImportRootPath, $"archive-size-{Guid.NewGuid():N}")).FullName;
        string archivePath = Path.Combine(root, "pack.zip");
        var disc = new SyntheticRvzBuilder(0x100000, 0x20000, seed: 152).Build();
        disc.File.Length.ShouldNotBe(disc.ExpectedDisc.Length);
        using (var zip = ZipFile.Open(archivePath, ZipArchiveMode.Create))
        using (var entry = zip.CreateEntry("sub/physical.bin").Open())
            await entry.WriteAsync(disc.File);
        await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100));
        bool supportsIndex = PathImportFiles.ReadCacheIdentity(archivePath, TimeProvider.System) is not null;
        if (new DriveInfo(root).DriveFormat is "apfs" or "ext4")
            supportsIndex.ShouldBeTrue();

        using var client = fixture.CreateAuthenticatedClient();
        await using var scope = fixture.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        string path = Path.Combine("pack", "sub", "physical.bin");
        async Task<JobItemEntity> RunAsync()
        {
            using var response = await client.PostAsJsonAsync("/api/upload/from-path", new { path = root, allowUnidentified = true });
            response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
            var accepted = (await response.Content.ReadFromJsonAsync<JobReference>()).ShouldNotBeNull();
            await TestHelpers.WaitForJobCompletionAsync(client, accepted.JobId.ToString());
            (await db.Set<UploadJobEntity>().SingleAsync(job => job.Id == accepted.JobId)).Phase.ShouldBe("Completed");
            var item = await db.JobItems.AsNoTracking().SingleAsync(item => item.JobId == accepted.JobId && item.FileName == path);
            item.SizeBytes.ShouldBe(disc.File.LongLength);
            return item;
        }

        var initial = await RunAsync();
        var romId = initial.RomFileId.ShouldNotBeNull();
        (await db.RomFiles.SingleAsync(rom => rom.Id == romId)).ContentSize.ShouldBe(disc.ExpectedDisc.LongLength);
        var repeated = await RunAsync();
        repeated.RomFileId.ShouldBe(romId);
        (repeated.Reason == JobItemReason.UnchangedSource).ShouldBe(supportsIndex);

        var evidence = supportsIndex ? initial : repeated;
        (await db.JobItems.Where(item => item.Id == evidence.Id).ExecuteDeleteAsync()).ShouldBe(1);
        var missing = await RunAsync();
        missing.Reason.ShouldNotBe(JobItemReason.UnchangedSource);
        missing.RomFileId.ShouldBe(romId);

        var conflicting = Romd.Domain.Jobs.JobItem.ForRom(missing.JobId, Path.Combine("other", "sub", "physical.bin"),
            disc.File.LongLength + 1, RomIngestOutcome.Deduplicated, romId, [], null, null, DateTimeOffset.UtcNow).WithUploadIdentity();
        db.JobItems.Add(JobItemEntity.FromDomain(conflicting));
        await db.SaveChangesAsync();
        var ambiguous = await RunAsync();
        ambiguous.Reason.ShouldNotBe(JobItemReason.UnchangedSource);
        ambiguous.RomFileId.ShouldBe(romId);
    }

    [Fact]
    public async Task ImportFromPath_NonManager_Returns403()
    {
        using var client = fixture.CreateClient()
            .WithTestUser(Guid.NewGuid(), "contributor@localhost", [RomdRoleType.Contributor]);

        var (status, _) = await PostImportAsync(client, new { path = fixture.ImportRootPath });

        status.ShouldBe(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task ImportFromPath_UnknownBodySystemKey_Returns400UnknownKey()
    {
        using var client = fixture.CreateAuthenticatedClient();

        var (status, errorCode) = await PostImportAsync(
            client, new { path = fixture.ImportRootPath, systemKey = "no-such-system" });

        status.ShouldBe(HttpStatusCode.BadRequest);
        errorCode.ShouldBe("Systems.UnknownKey");
    }

    [Fact]
    public async Task ImportFromPath_RelativePath_Returns400PathNotAbsolute()
    {
        using var client = fixture.CreateAuthenticatedClient();

        var (status, errorCode) = await PostImportAsync(
            client, new { path = Path.Combine("relative", "roms") });

        status.ShouldBe(HttpStatusCode.BadRequest);
        errorCode.ShouldBe("Import.PathNotAbsolute");
    }

    [Fact]
    public async Task ImportFromPath_EscapeViaDotDot_Returns400PathNotAllowed()
    {
        using var client = fixture.CreateAuthenticatedClient();

        var (status, errorCode) = await PostImportAsync(
            client, new { path = Path.Combine(fixture.ImportRootPath, "..", "escaped") });

        status.ShouldBe(HttpStatusCode.BadRequest);
        errorCode.ShouldBe("Import.PathNotAllowed");
    }

    [Fact]
    public async Task ImportFromPath_UnlistedRoot_Returns400PathNotAllowed()
    {
        using var client = fixture.CreateAuthenticatedClient();

        var (status, errorCode) = await PostImportAsync(
            client, new { path = Path.Combine(Path.GetTempPath(), "romd-unlisted-root") });

        status.ShouldBe(HttpStatusCode.BadRequest);
        errorCode.ShouldBe("Import.PathNotAllowed");
    }

    /// <summary>
    ///     ROMD's own data directory (signing keys, content store) shares the container with the
    ///     library mount, so the path checks are its only guard: neither a dot-dot path nor a link
    ///     planted in the library may reach it, and a refusal never creates a job or workspace.
    /// </summary>
    [Theory]
    [InlineData("dot-dot")]
    [InlineData("symlink")]
    public async Task ImportFromPath_EscapeToDataDirectory_RefusesWithoutAcceptingAJob(string route)
    {
        using var client = fixture.CreateAuthenticatedClient();
        string keys = Directory.CreateDirectory(Path.Combine(fixture.DataDirectoryPath, "keys")).FullName;
        await File.WriteAllTextAsync(Path.Combine(keys, $"escape-{Guid.NewGuid():N}.pem"), "secret");
        string path = Path.Combine(fixture.ImportRootPath, "..", "keys");
        if (route == "symlink")
        {
            path = Path.Combine(fixture.ImportRootPath, $"keys-link-{Guid.NewGuid():N}");
            Directory.CreateSymbolicLink(path, keys);
        }
        string jobs = Path.Combine(fixture.DataDirectoryPath, "temp", "jobs");
        var workspacesBefore = Directory.Exists(jobs) ? Directory.GetDirectories(jobs).ToHashSet() : [];

        var (status, errorCode) = await PostImportAsync(client, new { path });

        status.ShouldBe(HttpStatusCode.BadRequest);
        errorCode.ShouldBe(route == "symlink" ? "Import.LinkRejected" : "Import.PathNotAllowed");
        (Directory.Exists(jobs) ? Directory.GetDirectories(jobs) : []).ShouldBeSubsetOf(workspacesBefore);
    }

    [Fact]
    public async Task ListImportFolders_Manager_BrowsesFromTheRootsIntoASubfolder()
    {
        using var client = fixture.CreateClient()
            .WithTestUser(Guid.NewGuid(), "manager@localhost", [RomdRoleType.Manager]);
        string source = CreateSourceTree(out _, out _);

        var roots = (await client.GetFromJsonAsync<ImportFolderListing>("/api/upload/from-path/folders")).ShouldNotBeNull();
        roots.Enabled.ShouldBeTrue();
        roots.Folders.ShouldContain(folder => folder.Path == fixture.ImportRootPath);

        var listing = (await client.GetFromJsonAsync<ImportFolderListing>(
            $"/api/upload/from-path/folders?path={Uri.EscapeDataString(source)}")).ShouldNotBeNull();
        listing.Path.ShouldBe(source);
        listing.ParentPath.ShouldBe(fixture.ImportRootPath);
        listing.Folders.ShouldHaveSingleItem().Name.ShouldBe("nested");
        listing.FileCount.ShouldBe(1);
    }

    [Fact]
    public async Task ListImportFolders_Contributor_Returns403()
    {
        using var client = fixture.CreateClient()
            .WithTestUser(Guid.NewGuid(), "contributor@localhost", [RomdRoleType.Contributor]);

        using var response = await client.GetAsync("/api/upload/from-path/folders");

        response.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
    }

    [Theory]
    [InlineData("dot-dot")]
    [InlineData("symlink")]
    public async Task ListImportFolders_EscapeToDataDirectory_Returns400WithoutListing(string route)
    {
        using var client = fixture.CreateAuthenticatedClient();
        string path = Path.Combine(fixture.ImportRootPath, "..");
        if (route == "symlink")
        {
            path = Path.Combine(fixture.ImportRootPath, $"data-link-{Guid.NewGuid():N}");
            Directory.CreateSymbolicLink(path, fixture.DataDirectoryPath);
        }

        using var response = await client.GetAsync($"/api/upload/from-path/folders?path={Uri.EscapeDataString(path)}");

        response.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        string body = await response.Content.ReadAsStringAsync();
        body.ShouldContain(route == "symlink" ? "Import.LinkRejected" : "Import.PathNotAllowed");
        body.ShouldNotContain("import-root\"");
    }
}
