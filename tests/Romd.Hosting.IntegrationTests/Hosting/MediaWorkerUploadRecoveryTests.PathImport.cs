using System.IO.Abstractions;
using System.IO.Compression;
using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Domain.Hashing;
using Romd.Domain.Jobs;
using Romd.Host.Configuration;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs.Executors;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Upload;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;
using static Romd.Hosting.IntegrationTests.Hosting.RomdHostProcesses;

namespace Romd.Hosting.IntegrationTests.Hosting;

public sealed partial class MediaWorkerUploadRecoveryTests
{
    [Fact]
    public async Task RestartedWorker_ReplacedArchiveBeforeExtraction_DoesNotRecordTheOriginalFingerprint()
    {
        string source = Directory.CreateTempSubdirectory("romd-archive-recovery-source-").FullName;
        try
        {
            if (new DriveInfo(source).DriveFormat is not ("apfs" or "ext4"))
                return;

            byte[] original = [0x71, 0x72, 0x73, 0x74];
            byte[] replacement = [0x81, 0x82, 0x83, 0x84];
            WriteArchive(Path.Combine(source, "game.zip"), original);
            WriteArchive(Path.Combine(source, "intact.zip"), [0x91, 0x92, 0x93, 0x94]);
            await using var postgres = await RomdPostgreSqlContainer.StartWithRomdRolesAsync();
            string data = CreateDataDirectory("romd-archive-recovery");
            try
            {
                string marker = Path.Combine(data, "worker.ready");
                const string adminEmail = "archive-recovery-admin@localhost";
                (string Name, string Value)[] environment =
                [
                    ("Romd__ReadinessMarkerPath", marker),
                    ("Romd__AllowedImportPaths__0", source),
                    ("Romd__DefaultAdminEmail", adminEmail)
                ];
                using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(2));
                var ct = deadline.Token;
                var dbOptions = DatabaseOptions(postgres.WorkerConnectionString);
                using (var first = StartWorker(data, postgres.WorkerConnectionString, postgres.ProvisionerConnectionString, environment))
                {
                    try
                    {
                        await WaitForReadyAsync(first, marker, ct);
                    }
                    finally
                    {
                        Stop(first);
                    }
                }
                File.Delete(marker);

                // Settle the real staging phase while the worker is stopped to reproduce the exact
                // persisted extraction boundary without racing a process against journal creation.
                await Task.Delay(SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromMilliseconds(100), ct);
                Guid creator;
                await using (var db = new RomdDbContext(dbOptions))
                    creator = await db.Users.Where(user => user.Email == adminEmail).Select(user => user.Id).SingleAsync(ct);
                var job = UploadJob.Create("archive-recovery/", DateTimeOffset.UtcNow, createdByUserId: creator);
                job.SetImportSource(source, move: false);
                job.SetAllowUnidentified(true);
                await AcceptAsync(dbOptions, job, ct);
                job.Start("interrupted", DateTimeOffset.UtcNow);
                string workspace = CreateWorkspace(data, job.Id);
                var options = new RomdOptions { DataDirectory = data, AllowedImportPaths = [source] };
                var archives = new ArchiveExtractorResolver([new ZipArchiveExtractor()]);
                var staging = new PathImportStaging(options, new PathValidator(options), new FileSystem(), TimeProvider.System,
                    NullLogger<PathImportStaging>.Instance, Substitute.For<IServerImportStore>(), archives, new FileClassifier(archives));
                var staged = await staging.StageAsync(job, workspace, (_, _) => Task.CompletedTask, ct);
                staged.IsError.ShouldBeFalse();
                staged.Value.Issues.ShouldBeEmpty();
                var sourceProof = (await ImportManifest.ReadAsync(ImportManifest.PathFor(data, job.Id), ct)).ShouldNotBeNull().Entries;
                sourceProof.Count.ShouldBe(2);
                sourceProof.ShouldAllBe(entry => entry.StableSourceIdentity);
                var copy = (await PathImportCopyJournal.ReadAsync(workspace, ct))["game.zip"];
                copy.StableSourceIdentity.ShouldBeTrue();
                copy.Destination.ShouldBe(SourceFileIdentity.OfRegularFile(Path.Combine(workspace, "game.zip")));
                await using (var db = new RomdDbContext(dbOptions))
                {
                    (await db.Set<UploadJobEntity>().Where(row => row.Id == job.Id)
                        .ExecuteUpdateAsync(setters => setters
                            .SetProperty(row => row.Phase, "Extracting")
                            .SetProperty(row => row.StartedAt, job.StartedAt), ct)).ShouldBe(1);
                }
                File.Exists(ArchiveExtractionJournal.PathFor(workspace)).ShouldBeFalse();
                string altered = Path.Combine(data, "replacement.zip");
                WriteArchive(altered, replacement);
                File.Move(altered, Path.Combine(workspace, "game.zip"), overwrite: true);

                using var restarted = StartWorker(data, postgres.WorkerConnectionString, postgres.ProvisionerConnectionString, environment);
                try
                {
                    await WaitForReadyAsync(restarted, marker, ct);
                    var finished = await WaitForUploadAsync(dbOptions, job.Id, restarted, ct);
                    finished.Phase.ShouldBe("Completed");
                    finished.RomsProcessed.ShouldBe(2);
                    await using var observed = new RomdDbContext(dbOptions);
                    string replacementMember = Path.Combine("game", "game.rom");
                    var outcome = await observed.JobItems.SingleAsync(item => item.JobId == job.Id && item.FileName == replacementMember, ct);
                    int romId = outcome.RomFileId.ShouldNotBeNull();
                    (await observed.RomFiles.SingleAsync(rom => rom.Id == romId, ct)).Sha1
                        .ShouldBe(Sha1.FromBytes(SHA1.HashData(replacement)));
                    (await observed.Database.SqlQuery<string>($"""
                        SELECT "RelativePath" AS "Value" FROM romd."ImportSourceEntries" WHERE "JobId" = {job.Id}
                        """).ToArrayAsync(ct)).ShouldBe(["intact.zip"]);
                }
                finally
                {
                    Stop(restarted);
                }
            }
            finally
            {
                Directory.Delete(data, recursive: true);
            }
        }
        finally
        {
            Directory.Delete(source, recursive: true);
        }
    }

    private static void WriteArchive(string path, byte[] payload)
    {
        using var zip = ZipFile.Open(path, ZipArchiveMode.Create);
        using var member = zip.CreateEntry("game.rom", CompressionLevel.NoCompression).Open();
        member.Write(payload);
    }
}
