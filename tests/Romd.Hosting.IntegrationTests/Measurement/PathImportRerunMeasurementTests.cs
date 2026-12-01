using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using ErrorOr;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Commands.IngestRom;
using Romd.Application.Common.Cqrs;
using Romd.Contracts.Management.Models;
using Romd.Domain.Jobs;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Media.TestSupport;
using Romd.Persistence;
using Shouldly;
using Xunit;
using Xunit.Abstractions;

namespace Romd.Hosting.IntegrationTests.Measurement;

/// <summary>
///     Issue #152's measurement: the cost of importing one unchanged folder again. Opt-in, because it
///     builds its own host and reports numbers instead of pinning them. Set
///     <c>ROMD_PATH_IMPORT_MEASURE_ROMS</c> to the loose ROM count; add
///     <c>PGOPTIONS="-c log_statement=all"</c> to split the server's statement log on the
///     <c>romd-measure</c> markers this test writes.
/// </summary>
public sealed class PathImportRerunMeasurementTests(ITestOutputHelper output)
{
    private const string RomCountVariable = "ROMD_PATH_IMPORT_MEASURE_ROMS";
    private const int RomBytes = 32 * 1024;
    private const int ArchiveMembers = 20;
    private const int Runs = 3;
    private static readonly string[] _terminalPhases = ["Completed", "CompletedWithErrors", "Superseded", "Failed", "Cancelled"];

    [PathImportMeasurementFact]
    public async Task ImportFromPath_UnchangedFolderImportedAgain_ReportsCostOfEachRun()
    {
        int romCount = int.Parse(Environment.GetEnvironmentVariable(RomCountVariable)!);
        var fixture = new MeasurementFixture();
        await fixture.InitializeAsync();
        try
        {
            string tag = Guid.NewGuid().ToString("N");
            using var client = fixture.CreateAuthenticatedClient();
            await using var quiet = await OpenAsync(fixture, "-c log_statement=none");
            await using var logged = await OpenAsync(fixture, null);
            var source = WriteSource(fixture.ImportRootPath, romCount);
            await TestHelpers.UploadDatWithPlatformAsync(client, source.Dat, "measurement.dat", "snes");
            await WaitForIdleAsync(quiet, TimeSpan.FromMinutes(2));
            output.WriteLine($"MEASURE tag={tag} looseRoms={romCount} archiveMembers={ArchiveMembers} discs=3 " +
                $"sourceFiles={source.Files} sourceBytes={source.Bytes}");

            for (int run = 1; run <= Runs; run++)
            {
                long mediaJobsBefore = await CountAsync(quiet, """SELECT count(*) FROM romd."MediaReconciliationJobs" """);
                long mediaRequestsBefore = await CountAsync(quiet, """SELECT count(*) FROM romd."MediaReconciliationRequests" """);
                fixture.Ingests.Reset();
                using var sampler = new TempTreeSampler(Path.Combine(fixture.DataDirectoryPath, "temp"));
                await MarkAsync(logged, $"romd-measure {tag} run{run} begin");
                var wall = Stopwatch.StartNew();
                using var response = await client.PostAsJsonAsync(
                    "/api/upload/from-path", new { path = source.Root, allowUnidentified = true });
                response.StatusCode.ShouldBe(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync());
                Guid jobId = (await response.Content.ReadFromJsonAsync<JobReference>())!.JobId;
                string phase = await WaitForUploadAsync(quiet, jobId, TimeSpan.FromMinutes(10));
                wall.Stop();
                await MarkAsync(logged, $"romd-measure {tag} run{run} end");
                var written = sampler.Stop();
                var ingests = fixture.Ingests.Snapshot();

                output.WriteLine($"MEASURE run={run} phase={phase} wallMs={wall.ElapsedMilliseconds} " +
                    $"ingestCalls={ingests.Milliseconds.Length} ingestBytes={ingests.Bytes} " +
                    $"ingestP50Ms={Percentile(ingests.Milliseconds, 0.50):F1} ingestP95Ms={Percentile(ingests.Milliseconds, 0.95):F1} " +
                    $"newMediaJobs={await CountAsync(quiet, """SELECT count(*) FROM romd."MediaReconciliationJobs" """) - mediaJobsBefore} " +
                    $"newMediaRequests={await CountAsync(quiet, """SELECT count(*) FROM romd."MediaReconciliationRequests" """) - mediaRequestsBefore}");
                foreach (string line in await ItemOutcomesAsync(quiet, jobId))
                    output.WriteLine($"MEASURE run={run} items {line}");
                foreach (var group in written.OrderBy(group => group.Key, StringComparer.Ordinal))
                    output.WriteLine($"MEASURE run={run} written {group.Key} files={group.Value.Files} bytes={group.Value.Bytes}");

                phase.ShouldBe("Completed");
                // A later run joins media work that is still active, so let each run's jobs finish first.
                bool settled = await WaitForIdleAsync(quiet, TimeSpan.FromMinutes(3));
                output.WriteLine($"MEASURE run={run} backgroundJobsSettled={settled}");
            }

            await MarkAsync(logged, $"romd-measure {tag} idle begin");
            await Task.Delay(TimeSpan.FromSeconds(5));
            await MarkAsync(logged, $"romd-measure {tag} idle end");
        }
        finally
        {
            await fixture.DisposeAsync();
        }
    }

    private static async Task<NpgsqlConnection> OpenAsync(IntegrationTestFixture fixture, string? options)
    {
        await using var scope = fixture.Services.CreateAsyncScope();
        var builder = new NpgsqlConnectionStringBuilder(
            scope.ServiceProvider.GetRequiredService<RomdDbContext>().Database.GetConnectionString())
        { Pooling = false };
        if (options is not null)
            builder.Options = options;
        var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync();
        return connection;
    }

    private static async Task MarkAsync(NpgsqlConnection connection, string marker)
    {
        await using var command = new NpgsqlCommand($"SELECT '{marker}'", connection);
        await command.ExecuteScalarAsync();
    }

    private static async Task<long> CountAsync(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        return (long)(await command.ExecuteScalarAsync())!;
    }

    private static async Task<string> WaitForUploadAsync(NpgsqlConnection connection, Guid jobId, TimeSpan timeout)
    {
        await using var command = new NpgsqlCommand("""SELECT "Phase" FROM romd."Jobs" WHERE "Id" = @id""", connection);
        command.Parameters.AddWithValue("id", jobId);
        var waited = Stopwatch.StartNew();
        while (waited.Elapsed < timeout)
        {
            if (await command.ExecuteScalarAsync() is string phase && _terminalPhases.Contains(phase))
                return phase;
            await Task.Delay(20);
        }

        throw new TimeoutException($"Import {jobId} did not finish within {timeout}.");
    }

    /// <summary>True once no job has been unfinished for a full second.</summary>
    private static async Task<bool> WaitForIdleAsync(NpgsqlConnection connection, TimeSpan timeout)
    {
        string sql = $"""
            SELECT count(*) FROM romd."Jobs"
            WHERE "Phase" NOT IN ({string.Join(',', _terminalPhases.Select(phase => $"'{phase}'"))})
            """;
        var waited = Stopwatch.StartNew();
        var idle = Stopwatch.StartNew();
        while (waited.Elapsed < timeout)
        {
            if (await CountAsync(connection, sql) != 0)
                idle.Restart();
            else if (idle.Elapsed >= TimeSpan.FromSeconds(1))
                return true;
            await Task.Delay(100);
        }

        return false;
    }

    private static async Task<List<string>> ItemOutcomesAsync(NpgsqlConnection connection, Guid jobId)
    {
        await using var command = new NpgsqlCommand("""
            SELECT "Kind", "Outcome", coalesce("Reason"::text, '-'), count(*),
                   count(*) FILTER (WHERE "MatchedTitleIdsJson" <> '[]')
            FROM romd."JobItems" WHERE "JobId" = @id GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
            """, connection);
        command.Parameters.AddWithValue("id", jobId);
        var lines = new List<string>();
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
            lines.Add($"kind={(JobItemKind)reader.GetInt32(0)} outcome={(JobItemOutcome)reader.GetInt32(1)} " +
                $"reason={(int.TryParse(reader.GetString(2), out int reason) ? ((JobItemReason)reason).ToString() : "-")} " +
                $"count={reader.GetInt64(3)} matchedTitles={reader.GetInt64(4)}");
        return lines;
    }

    private static double Percentile(double[] sorted, double percentile) =>
        sorted.Length == 0 ? 0 : sorted[Math.Min(sorted.Length - 1, (int)Math.Ceiling(percentile * sorted.Length) - 1)];

    /// <summary>Generated bytes only: catalog-matched cartridges loose and in a zip, plus unmatched disc images.</summary>
    private static (string Root, string Dat, int Files, long Bytes) WriteSource(string importRoot, int romCount)
    {
        string root = Path.Combine(importRoot, $"measure-{Guid.NewGuid():N}");
        Directory.CreateDirectory(Path.Combine(root, "roms"));
        Directory.CreateDirectory(Path.Combine(root, "discs"));
        var random = new Random(152);
        var dat = new StringBuilder("<?xml version=\"1.0\"?>\n<datafile><header><name>Path import measurement</name>" +
            "<description>Path import measurement</description><version>1</version></header>\n");

        byte[] Cartridge(string name)
        {
            byte[] bytes = new byte[RomBytes];
            random.NextBytes(bytes);
            "SYNTHETICROMDATA"u8.CopyTo(bytes);
            dat.Append($"<game name=\"{name}\"><description>{name}</description><rom name=\"{name}.sfc\" size=\"{bytes.Length}\" " +
                $"crc=\"{System.IO.Hashing.Crc32.HashToUInt32(bytes):x8}\" md5=\"{Convert.ToHexStringLower(MD5.HashData(bytes))}\" " +
                $"sha1=\"{Convert.ToHexStringLower(SHA1.HashData(bytes))}\"/></game>\n");
            return bytes;
        }

        for (int index = 0; index < romCount; index++)
            File.WriteAllBytes(Path.Combine(root, "roms", $"Loose Game {index:D4}.sfc"), Cartridge($"Loose Game {index:D4}"));
        using (var zip = ZipFile.Open(Path.Combine(root, "pack.zip"), ZipArchiveMode.Create))
        {
            for (int index = 0; index < ArchiveMembers; index++)
            {
                using var entry = zip.CreateEntry($"Packed Game {index:D2}.sfc", CompressionLevel.NoCompression).Open();
                entry.Write(Cartridge($"Packed Game {index:D2}"));
            }
        }

        foreach (string name in new[] { "gamecube-a.iso", "gamecube-b.iso" })
        {
            byte[] disc = SyntheticNintendoIso.GameCube();
            random.NextBytes(disc.AsSpan(SyntheticNintendoIso.GameCubeFileOffset));
            File.WriteAllBytes(Path.Combine(root, "discs", name), disc);
        }
        File.WriteAllBytes(Path.Combine(root, "discs", "playstation.bin"), SyntheticPs1Cd.ToRaw(SyntheticPs1Cd.Image(), mode2: true));
        File.WriteAllText(Path.Combine(root, "discs", "playstation.cue"), "FILE \"playstation.bin\" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n");

        var files = new DirectoryInfo(root).GetFiles("*", SearchOption.AllDirectories);
        return (root, dat.Append("</datafile>\n").ToString(), files.Length, files.Sum(file => file.Length));
    }

    public sealed class PathImportMeasurementFactAttribute : FactAttribute
    {
        public PathImportMeasurementFactAttribute()
        {
            if (!int.TryParse(Environment.GetEnvironmentVariable(RomCountVariable), out int count) || count < 1)
                Skip = $"Set {RomCountVariable} to the loose ROM count to run the path import measurement.";
        }
    }

    private sealed class MeasurementFixture : IntegrationTestFixture
    {
        public IngestCalls Ingests { get; } = new();

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);
            builder.ConfigureTestServices(services =>
            {
                services.RemoveAll<ICommandHandler<IngestRomCommand, RomIngestResult>>();
                services.AddScoped<IngestRomCommandHandler>();
                services.AddScoped<ICommandHandler<IngestRomCommand, RomIngestResult>>(provider =>
                    new CountingIngestHandler(provider.GetRequiredService<IngestRomCommandHandler>(), Ingests));
            });
        }
    }

    private sealed class IngestCalls
    {
        private ConcurrentBag<(double Milliseconds, long Bytes)> _calls = [];

        public void Add(TimeSpan elapsed, long bytes) => _calls.Add((elapsed.TotalMilliseconds, bytes));

        public void Reset() => _calls = [];

        /// <summary>Call durations in ascending order, and the source bytes the calls were handed.</summary>
        public (double[] Milliseconds, long Bytes) Snapshot() =>
            ([.. _calls.Select(call => call.Milliseconds).Order()], _calls.Sum(call => call.Bytes));
    }

    private sealed class CountingIngestHandler(IngestRomCommandHandler inner, IngestCalls calls)
        : ICommandHandler<IngestRomCommand, RomIngestResult>
    {
        public async Task<ErrorOr<RomIngestResult>> HandleAsync(IngestRomCommand command, CancellationToken ct = default)
        {
            long bytes = command.FileStream.Length;
            long started = Stopwatch.GetTimestamp();
            try
            {
                return await inner.HandleAsync(command, ct);
            }
            finally
            {
                calls.Add(Stopwatch.GetElapsedTime(started), bytes);
            }
        }
    }

    /// <summary>
    ///     Polls <c>temp/jobs</c> and <c>temp/staging-v1</c> without pausing and keeps the largest
    ///     size seen for each file created after it started. A file is identified by its creation
    ///     time, because staging slots reuse their names and copies are renamed into place. A file
    ///     created and deleted between two polls is missed, so the byte totals are lower bounds;
    ///     compare the staging payload count with the ingest calls to see how many were missed.
    /// </summary>
    private sealed class TempTreeSampler : IDisposable
    {
        private static readonly string[] _directories = ["jobs", "staging-v1"];
        private readonly string _root;
        private readonly DateTime _startedUtc = DateTime.UtcNow;
        private readonly Dictionary<(string Directory, long Created), (string Path, long Length)> _largest = [];
        private readonly Thread _thread;
        private volatile bool _stopping;

        public TempTreeSampler(string root)
        {
            _root = root;
            _thread = new Thread(() =>
            {
                while (!_stopping)
                {
                    Scan();
                    Thread.Yield();
                }
                Scan();
            })
            { IsBackground = true, Name = "temp-tree-sampler" };
            _thread.Start();
        }

        public IReadOnlyDictionary<string, (int Files, long Bytes)> Stop()
        {
            _stopping = true;
            _thread.Join();
            return _largest
                .GroupBy(file => $"temp/{file.Key.Directory} {Extension(file.Value.Path)}", StringComparer.Ordinal)
                .ToDictionary(group => group.Key, group => (group.Count(), group.Sum(file => file.Value.Length)), StringComparer.Ordinal);
        }

        public void Dispose() => Stop();

        private static string Extension(string path) =>
            Path.GetExtension(path) is { Length: > 0 } extension ? extension : "(none)";

        private void Scan()
        {
            foreach (string directory in _directories)
            {
                try
                {
                    var info = new DirectoryInfo(Path.Combine(_root, directory));
                    if (!info.Exists)
                        continue;
                    foreach (var file in info.EnumerateFiles("*", SearchOption.AllDirectories))
                        Record(directory, file);
                }
                catch (IOException)
                {
                    // A directory was removed during the walk; the next poll starts over.
                }
                catch (UnauthorizedAccessException)
                {
                    // Same race on a directory being torn down.
                }
            }
        }

        private void Record(string directory, FileInfo file)
        {
            try
            {
                var created = file.CreationTimeUtc;
                long length = file.Length;
                if (created < _startedUtc)
                    return;
                var key = (directory, created.Ticks);
                if (!_largest.TryGetValue(key, out var largest) || length >= largest.Length)
                    _largest[key] = (file.FullName, length);
            }
            catch (IOException)
            {
                // Deleted between the listing and the read.
            }
        }
    }
}
