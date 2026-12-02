using System.Diagnostics;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Romd.Admin.Application.Catalog;
using Romd.Admin.Application.Source.Rom;
using Romd.Application.Common.Concurrency;
using Romd.Domain.Hashing;
using Romd.Infrastructure.Source;
using Romd.Persistence;
using Romd.Persistence.Catalog;
using Romd.Persistence.MediaFacts;

namespace Romd.ScaleHarness.Scenarios;

/// <summary>
///     The production <c>CatalogProjectionService.RebuildPlatformAsync</c> over one disc platform, three times:
///     the first build, a rebuild with nothing changed, and the rebuild a one-title merge triggers. Each case
///     records the rows written per table, WAL bytes, statements, the exclusive topology fence hold with its
///     phases, and the CD representations the rebuild left without a catalog binding.
/// </summary>
public sealed class CatalogRebuildScenario : IScenario
{
    public const string FirstBuild = "first-build";
    public const string UnchangedRebuild = "unchanged-rebuild";
    public const string OneTitleMerge = "one-title-merge";

    /// <summary>Stored CD representations (they keep a CUE member) that no catalog CD layout binding points at.</summary>
    public const string UnboundCdRepresentationsSql = """
        SELECT count(*)::int AS "Value" FROM romd."Representations" r
        WHERE EXISTS (SELECT 1 FROM romd."ReconstructionMembers" m WHERE m."RepresentationId" = r."Id" AND m."StoredRole" = 'Cue')
          AND NOT EXISTS (SELECT 1 FROM romd."CatalogCdLayoutBindings" b WHERE b."RepresentationId" = r."Id")
        """;

    /// <summary>
    ///     The same count through <c>CurrentCatalogCdLayoutBindings</c>, which hides a binding that no longer matches
    ///     its file or release. It exceeds the count above by the representations whose only bindings are stale.
    /// </summary>
    public const string CdRepresentationsWithoutCurrentBindingSql = """
        SELECT count(*)::int AS "Value" FROM romd."Representations" r
        WHERE EXISTS (SELECT 1 FROM romd."ReconstructionMembers" m WHERE m."RepresentationId" = r."Id" AND m."StoredRole" = 'Cue')
          AND NOT EXISTS (SELECT 1 FROM romd."CurrentCatalogCdLayoutBindings" b WHERE b."RepresentationId" = r."Id")
        """;

    private const string CdRepresentationsSql = """
        SELECT count(*)::int AS "Value" FROM romd."Representations" r
        WHERE EXISTS (SELECT 1 FROM romd."ReconstructionMembers" m WHERE m."RepresentationId" = r."Id" AND m."StoredRole" = 'Cue')
        """;

    // A writing backend reports its table counters when it next goes idle, at most once a second; this makes
    // the next report immediate, so the counters are complete before another connection reads them.
    private const string FlushTableCounters = "SELECT pg_stat_force_next_flush()";

    private static readonly string[] Tables =
        ["CatalogReleases", "CatalogReleaseFiles", "CatalogReleaseFileSources", "CatalogReleaseSources",
         "CatalogReleaseRegions", "CatalogReleaseLanguages", "CatalogCdLayoutBindings"];

    private static readonly TimeSpan ProbePause = TimeSpan.FromMilliseconds(25);

    public string Name => "catalog-rebuild";

    public async Task<ScenarioReport> RunAsync(ScenarioContext context, CancellationToken cancellationToken = default)
    {
        var timeline = new RebuildTimeline();
        await using var measured = HarnessServices.Build(context.ConnectionString, services =>
        {
            services.AddSingleton<IInterceptor>(timeline);
            services.AddScoped<CatalogSourceSnapshotReader>();
            services.AddScoped<ICatalogSourceSnapshotReader>(sp =>
                new TimedCatalogSourceSnapshotReader(sp.GetRequiredService<CatalogSourceSnapshotReader>(), timeline));
            services.AddScoped<DiscSetService>();
            services.AddScoped<IDiscSetProposalStore>(sp =>
                new TimedDiscSetProposalStore(sp.GetRequiredService<DiscSetService>(), timeline));
        });
        var runner = new ScenarioRunner(new ScenarioContext(measured, measured.GetRequiredService<SqlCaptureInterceptor>(),
            context.Data, context.Manifest, context.ConnectionString));

        var cases = new List<CaseResult>();
        foreach (string caseName in new[] { FirstBuild, UnchangedRebuild, OneTitleMerge })
        {
            // Preparation is outside every measurement. Bindings need the release files of the first build, and
            // every later case starts with all of them published, whatever the previous rebuild did to them.
            if (caseName != FirstBuild)
                await PublishMissingBindingsAsync(context, cancellationToken);
            if (caseName == OneTitleMerge)
                await MergeLastTitleAsync(context, cancellationToken);

            var result = await MeasureAsync(context, runner, timeline, caseName, cancellationToken);
            cases.Add(result);
            if (result.CatalogRebuild is null)
                break;
        }

        // WAL is server-wide: left as it is, this database's dead rows would have autovacuum writing into the next
        // run's figures, whichever database that run uses.
        await SettleServerAsync(runner, cancellationToken);
        return new ScenarioReport(Name, cases);
    }

    private async Task<CaseResult> MeasureAsync(ScenarioContext context, ScenarioRunner runner, RebuildTimeline timeline,
        string caseName, CancellationToken ct)
    {
        await SettleServerAsync(runner, ct);
        var before = await ReadCountersAsync(runner, ct);
        var cdBefore = await CountCdRepresentationsAsync(context, ct);
        IReadOnlyList<RebuildEvent> events = [];
        using var probeStop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var probing = ProbeSharedFenceAsync(context.Provider, probeStop.Token);
        CaseResult result;
        try
        {
            result = await runner.RunCaseAsync(Name, caseName, 1, async (services, token) =>
            {
                var db = services.GetRequiredService<RomdDbContext>();
                // One backend for the whole case, so its table counters can be flushed below.
                await db.Database.OpenConnectionAsync(token);
                timeline.Begin();
                try
                {
                    if (!await services.GetRequiredService<ICatalogProjectionService>()
                            .RebuildPlatformAsync(CatalogRebuildDataset.PlatformId, token))
                        throw new InvalidOperationException("The rebuild did not converge; the platform row has its state and error.");
                }
                finally
                {
                    events = timeline.End();
                }

                await db.Database.ExecuteSqlRawAsync(FlushTableCounters, token);
                return 0;
            }, ct, captureSql: false);
        }
        finally
        {
            await probeStop.CancelAsync();
        }

        var probe = await probing;
        if (result.SucceededIterations == 0)
            return result;

        var after = await ReadCountersAsync(runner, ct);
        await VerifyProjectionAsync(context, ct);
        var summary = RebuildTimeline.Summarize(events);
        var rows = Tables.Select(table => new TableRowDelta(table,
            after.Tables[table].Inserted - before.Tables[table].Inserted,
            after.Tables[table].Updated - before.Tables[table].Updated,
            after.Tables[table].Deleted - before.Tables[table].Deleted)).ToList();
        var cdAfter = await CountCdRepresentationsAsync(context, ct);
        return result with
        {
            Rows = rows.Sum(row => row.Inserted + row.Updated + row.Deleted),
            CommandCount = summary.Commands,
            Notes =
            [
                .. result.Notes,
                "Rows is the tuples inserted, updated and deleted in the release tables and the CD binding table together. " +
                "The fence hold is client-side, from the acquire returning to the commit returning, and the phases sum to it. " +
                "WAL is the server-wide insertion-position delta after a VACUUM and a CHECKPOINT. A checkpoint that starts " +
                "inside the case adds repeated full-page images to it. The probe is the shared fence acquire a consumer " +
                "write makes, not a complete Play Later write."
            ],
            CatalogRebuild = new CatalogRebuildMeasurement(rows, after.WalBytes - before.WalBytes,
                after.Checkpoints - before.Checkpoints, summary.Statements, summary.FenceWaitMs, summary.FenceHoldMs,
                summary.Phases, cdAfter.Stored, cdBefore.Unbound, cdAfter.Unbound, cdBefore.WithoutCurrentBinding,
                cdAfter.WithoutCurrentBinding, probe)
        };
    }

    /// <summary>Publishes, through the production store, the binding of every CD graph whose CUE requirement has none.</summary>
    private static Task PublishMissingBindingsAsync(ScenarioContext context, CancellationToken ct) =>
        WriteAsync(context, async (_, db) =>
        {
            var missing = await db.Database.SqlQuery<MissingBinding>($"""
                SELECT f."Id" AS "CatalogFileId", f."CatalogReleaseId" AS "ReleaseId", r."Fingerprint" AS "ReleaseFingerprint",
                       f."FileFingerprint", f."Name" AS "Path", f."Size", f."Sha1", f."Md5", f."Crc",
                       m."RepresentationId", m."Ordinal"
                FROM romd."ReconstructionMembers" m
                JOIN romd."CatalogReleaseFiles" f ON f."Name" = m."Path"
                JOIN romd."CatalogReleases" r ON r."Id" = f."CatalogReleaseId" AND r."PlatformId" = {CatalogRebuildDataset.PlatformId}
                WHERE m."StoredRole" = 'Cue'
                  AND NOT EXISTS (SELECT 1 FROM romd."CatalogCdLayoutBindings" b WHERE b."CatalogFileId" = f."Id")
                ORDER BY f."Id"
                """).ToListAsync(ct);
            var store = new CatalogCdLayoutStore(db);
            foreach (var row in missing)
            {
                var requirement = new CatalogDescriptorRequirement(row.CatalogFileId, row.ReleaseId, row.ReleaseFingerprint,
                    row.FileFingerprint, row.Path, row.Size, Sha1.FromSpan(row.Sha1), Md5.FromSpan(row.Md5), Crc32.FromSpan(row.Crc));
                var published = await store.PublishAsync(new(Guid.NewGuid(), requirement, row.RepresentationId, row.Ordinal,
                    "scale-rebuild-generator/v1", DeterministicDataset.BaseTime), ct);
                if (published.IsError)
                    throw new InvalidOperationException($"CD layout binding refused: {published.FirstError.Code}.");
            }
        }, ct);

    /// <summary>
    ///     The catalog writes of <c>MergeTitles</c> for the last title into the one before it: its source entry and
    ///     release move to the target, the absorbed title is deleted and the platform is marked Dirty in one commit.
    /// </summary>
    private static Task MergeLastTitleAsync(ScenarioContext context, CancellationToken ct) =>
        WriteAsync(context, async (services, db) =>
        {
            int absorbed = context.Data.Scale.Titles;
            int target = absorbed - 1;
            await CatalogTopologyFence.AcquireAsync(db, ct);
            await db.TitleSourceLinks.Where(link => link.TitleId == absorbed)
                .ExecuteUpdateAsync(set => set.SetProperty(link => link.TitleId, target), ct);
            await db.CatalogReleases.Where(release => release.CatalogTitleId == absorbed)
                .ExecuteUpdateAsync(set => set.SetProperty(release => release.CatalogTitleId, target), ct);
            await db.Titles.Where(title => title.Id == absorbed).ExecuteDeleteAsync(ct);
            await services.GetRequiredService<ICatalogProjectionService>()
                .MarkPlatformDirtyAsync(CatalogRebuildDataset.PlatformId, ct, [absorbed, target]);
        }, ct);

    private static async Task WriteAsync(ScenarioContext context, Func<IServiceProvider, RomdDbContext, Task> work,
        CancellationToken ct)
    {
        await using var scope = context.Provider.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        await db.Database.OpenConnectionAsync(ct);
        await using (var transaction = await db.Database.BeginTransactionAsync(ct))
        {
            await work(scope.ServiceProvider, db);
            await transaction.CommitAsync(ct);
        }

        await db.Database.ExecuteSqlRawAsync(FlushTableCounters, ct);
    }

    private static async Task<SharedFenceProbe> ProbeSharedFenceAsync(ServiceProvider provider, CancellationToken stop)
    {
        int attempts = 0;
        int refused = 0;
        double longestWaitMs = 0;
        while (!stop.IsCancellationRequested)
        {
            await using var scope = provider.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
            await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
            long started = Stopwatch.GetTimestamp();
            try
            {
                await CatalogTopologyFence.AcquireSharedAsync(db, CatalogTopologyFence.RequestWaitLimit, CancellationToken.None);
            }
            catch (CatalogTopologyBusyException)
            {
                refused++;
            }

            attempts++;
            longestWaitMs = Math.Max(longestWaitMs, Stopwatch.GetElapsedTime(started).TotalMilliseconds);
            await transaction.RollbackAsync(CancellationToken.None);
            try
            {
                await Task.Delay(ProbePause, stop);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }

        return new SharedFenceProbe(attempts, refused, Math.Round(longestWaitMs, 3));
    }

    /// <summary>
    ///     Vacuums and analyzes the whole database, so autovacuum has nothing due on the loaded source tables or on
    ///     what the previous step rewrote and cannot run inside the case. The checkpoint then makes every case pay
    ///     the same first-touch full-page images in its WAL figure. VACUUM has to be its own command.
    /// </summary>
    private static async Task SettleServerAsync(ScenarioRunner runner, CancellationToken ct)
    {
        await using var connection = runner.OpenRawConnection();
        await connection.OpenAsync(ct);
        foreach (string sql in new[] { "VACUUM (ANALYZE)", "CHECKPOINT" })
        {
            await using var command = connection.CreateCommand();
            command.CommandText = sql;
            command.CommandTimeout = 0;
            await command.ExecuteNonQueryAsync(ct);
        }
    }

    private static async Task<Counters> ReadCountersAsync(ScenarioRunner runner, CancellationToken ct)
    {
        await using var connection = runner.OpenRawConnection();
        await connection.OpenAsync(ct);
        await using var command = new NpgsqlCommand("""
            SELECT relname, n_tup_ins, n_tup_upd, n_tup_del FROM pg_stat_user_tables
            WHERE schemaname = 'romd' AND relname = ANY(@tables);
            SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(), '0/0')::bigint, num_timed + num_requested FROM pg_stat_checkpointer;
            """, connection);
        command.Parameters.AddWithValue("tables", Tables);
        await using var reader = await command.ExecuteReaderAsync(ct);
        var tables = new Dictionary<string, (long Inserted, long Updated, long Deleted)>(StringComparer.Ordinal);
        while (await reader.ReadAsync(ct))
            tables[reader.GetString(0)] = (reader.GetInt64(1), reader.GetInt64(2), reader.GetInt64(3));
        await reader.NextResultAsync(ct);
        await reader.ReadAsync(ct);
        return new Counters(tables, reader.GetInt64(0), reader.GetInt64(1));
    }

    private static async Task VerifyProjectionAsync(ScenarioContext context, CancellationToken ct)
    {
        await using var scope = context.Provider.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        long releases = await db.CatalogReleases.LongCountAsync(release => release.PlatformId == CatalogRebuildDataset.PlatformId, ct);
        long files = await db.CatalogReleaseFiles.LongCountAsync(ct);
        long expectedFiles = CatalogRebuildDataset.ReleaseFiles(context.Data.Scale);
        if (releases != context.Data.Scale.Titles || files != expectedFiles)
        {
            throw new InvalidOperationException(
                $"Projection truth mismatch: releases {releases:N0}/{context.Data.Scale.Titles:N0}, files {files:N0}/{expectedFiles:N0}.");
        }
    }

    private static async Task<CdCounts> CountCdRepresentationsAsync(ScenarioContext context, CancellationToken ct)
    {
        await using var scope = context.Provider.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        return new(await db.Database.SqlQueryRaw<int>(CdRepresentationsSql).SingleAsync(ct),
            await db.Database.SqlQueryRaw<int>(UnboundCdRepresentationsSql).SingleAsync(ct),
            await db.Database.SqlQueryRaw<int>(CdRepresentationsWithoutCurrentBindingSql).SingleAsync(ct));
    }

    private sealed record CdCounts(int Stored, int Unbound, int WithoutCurrentBinding);

    private sealed record Counters(Dictionary<string, (long Inserted, long Updated, long Deleted)> Tables, long WalBytes,
        long Checkpoints);

    private sealed record MissingBinding(int CatalogFileId, int ReleaseId, string ReleaseFingerprint, string FileFingerprint,
        string Path, long Size, byte[] Sha1, byte[] Md5, byte[] Crc, int RepresentationId, int Ordinal);
}
