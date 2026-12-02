using System.Diagnostics;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Libraries;
using Romd.Domain.Libraries;
using Romd.Persistence;
using Romd.Persistence.Entities;

namespace Romd.ScaleHarness.Scenarios;

/// <summary>Measures the real publication store after its input snapshot has been prepared.</summary>
public sealed class MaterializationPublicationScenario : IScenario
{
    public const string FirstPublish = "first-publish";
    public const string Churn = "republish-1-percent-churn";

    private const string FlushTableCounters = "SELECT pg_stat_force_next_flush()";
    private static readonly string[] Tables =
        ["Libraries", "MaterializedLibraryTitles", "MaterializedLibraryReleases", "MaterializedLibraryDiscSets"];

    public string Name => "materialization";

    public static string SteadyState(int discSets) => $"republish-{discSets}-disc-sets";

    public async Task<ScenarioReport> RunAsync(ScenarioContext context, CancellationToken cancellationToken = default)
    {
        var timeline = new RebuildTimeline();
        await using var provider = HarnessServices.Build(context.ConnectionString,
            services => services.AddSingleton<IInterceptor>(timeline));
        var sql = provider.GetRequiredService<SqlCaptureInterceptor>();
        var runner = new ScenarioRunner(new(provider, sql, context.Data, context.Manifest, context.ConnectionString));
        var scale = context.Data.Scale;
        var initial = MaterializationDataset.Projection(scale, churn: false);
        var churned = MaterializationDataset.Projection(scale, churn: true);
        int maximumSets = MaterializationDataset.DiscSets(scale);
        var cases = new List<CaseResult>();
        PublicationSnapshot? previous = null;

        foreach (var (name, projection, selectedSets, prepare) in new[]
        {
            (FirstPublish, initial, 0, false),
            (Churn, churned, 0, false),
            (SteadyState(0), churned, 0, false)
        }.Concat(new[] { Math.Min(50, maximumSets), maximumSets }.Distinct().Where(count => count > 0)
            .Select(count => (SteadyState(count), churned, count, true))))
        {
            if (prepare)
            {
                await SetSelectedDiscSetsAsync(provider, selectedSets, cancellationToken);
                // The measured republish starts with its selected sets already present. It measures
                // how steady-state materialization treats their stored rows.
                await using var scope = provider.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
                await db.Database.OpenConnectionAsync(cancellationToken);
                await PublishAsync(scope.ServiceProvider, projection, cancellationToken);
                await db.Database.ExecuteSqlRawAsync(FlushTableCounters, cancellationToken);
                var prepared = await VerifyPublicationAsync(provider, projection, selectedSets, cancellationToken);
                VerifyStableTitleAndReleaseIds(previous, prepared);
                previous = prepared;
            }

            var result = await MeasureAsync(runner, timeline, projection, name, selectedSets, cancellationToken);
            if (result.Materialization is null)
            {
                cases.Add(result);
                break;
            }

            var published = await VerifyPublicationAsync(provider, projection, selectedSets, cancellationToken);
            VerifyStableTitleAndReleaseIds(previous, published);
            int discSetRowIdChanges = previous?.DiscSetRowIds.Count(pair => published.DiscSetRowIds[pair.Key] != pair.Value) ?? 0;
            if (discSetRowIdChanges != 0)
                throw new InvalidOperationException($"Publication changed the row ID of {discSetRowIdChanges} retained disc sets.");
            result = result with
            {
                Materialization = result.Materialization with { ChangedDiscSetRowIds = discSetRowIdChanges }
            };
            previous = published;
            if (selectedSets > 0 && selectedSets == maximumSets)
                result = result with { QueryPlans = await ExplainSteadyPublicationAsync(provider, sql, projection, cancellationToken) };
            cases.Add(result);
        }

        // Dead tuples left by this run must not generate WAL in a later benchmark.
        await SettleServerAsync(runner, cancellationToken);
        return new ScenarioReport(Name, cases);
    }

    private async Task<CaseResult> MeasureAsync(ScenarioRunner runner, RebuildTimeline timeline,
        MaterializedLibraryProjection projection, string name, int selectedSets, CancellationToken ct)
    {
        await SettleServerAsync(runner, ct);
        var before = await ReadCountersAsync(runner, ct);
        IReadOnlyList<RebuildEvent> events = [];
        double publicationMs = 0;

        var result = await runner.RunCaseAsync(Name, name, 1, async (services, token) =>
        {
            var db = services.GetRequiredService<RomdDbContext>();
            // Flush counters on the same backend after commit, outside the intercepted interval.
            await db.Database.OpenConnectionAsync(token);
            timeline.Begin();
            long started = Stopwatch.GetTimestamp();
            try
            {
                await PublishAsync(services, projection, token);
                publicationMs = Stopwatch.GetElapsedTime(started).TotalMilliseconds;
            }
            finally
            {
                events = timeline.End();
            }

            await db.Database.ExecuteSqlRawAsync(FlushTableCounters, token);
            return projection.Titles.Count + projection.Releases.Count + selectedSets;
        }, ct, captureSql: false);

        if (result.SucceededIterations == 0)
            return result with { MaxParametersPerCommand = timeline.MaxParametersPerCommand };

        var after = await ReadCountersAsync(runner, ct);
        var fence = events.Single(e => e.Kind == RebuildEventKind.Command && e.Phase == RebuildTimeline.Fence);
        var commit = events.Single(e => e.Kind == RebuildEventKind.Commit);
        var rows = Tables.Select(table => new TableRowDelta(table,
            after.Tables[table].Inserted - before.Tables[table].Inserted,
            after.Tables[table].Updated - before.Tables[table].Updated,
            after.Tables[table].Deleted - before.Tables[table].Deleted)).ToArray();
        return result with
        {
            P50Ms = publicationMs,
            P95Ms = publicationMs,
            MeanMs = publicationMs,
            LatenciesMs = [publicationMs],
            MaxParametersPerCommand = timeline.MaxParametersPerCommand,
            CommandCount = events.Count(e => e.Kind == RebuildEventKind.Command),
            Materialization = new MaterializationMeasurement(rows, after.WalBytes - before.WalBytes,
                after.Checkpoints - before.Checkpoints,
                events.Where(e => e.Kind == RebuildEventKind.Command && e.Start >= fence.End && e.End <= commit.Start)
                    .Sum(e => e.Statements),
                Stopwatch.GetElapsedTime(fence.Start, fence.End).TotalMilliseconds,
                Stopwatch.GetElapsedTime(fence.End, commit.End).TotalMilliseconds,
                selectedSets)
        };
    }

    private static async Task PublishAsync(IServiceProvider services, MaterializedLibraryProjection projection, CancellationToken ct)
    {
        var repository = services.GetRequiredService<ILibraryRepository>();
        var library = await repository.GetByIdAsync(MaterializationDataset.LibraryId, ct)
            ?? throw new InvalidOperationException("The publication fixture has no library.");
        var work = services.GetRequiredService<IUnitOfWork>();
        await using var transaction = await work.BeginTransactionAsync(ct);
        bool activated = await repository.StageMaterializedProjectionsAndActivateAsync(
            library.Id, projection, projection.Releases.Count, library.MaterializationRevision, ct);
        if (!activated)
            throw new InvalidOperationException("The publication fixture's revision was rejected.");

        await work.FlushAsync(ct);
        await transaction.CommitAsync(ct);
    }

    private static async Task SetSelectedDiscSetsAsync(ServiceProvider provider, int count, CancellationToken ct)
    {
        await using var scope = provider.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        await db.Database.OpenConnectionAsync(ct);
        string json = JsonSerializer.Serialize(MaterializationDataset.Configuration(count));
        Guid revision = Guid.NewGuid();
        await db.Libraries.Where(library => library.Id == MaterializationDataset.LibraryId)
            .ExecuteUpdateAsync(update => update.SetProperty(library => library.ConfigurationJson, json)
                .SetProperty(library => library.MaterializationRevision, revision)
                .SetProperty(library => library.NeedsMaterialization, true), ct);
        await db.Database.ExecuteSqlRawAsync(FlushTableCounters, ct);
    }

    private static async Task<PublicationSnapshot> VerifyPublicationAsync(ServiceProvider provider, MaterializedLibraryProjection projection,
        int selectedSets, CancellationToken ct)
    {
        await using var scope = provider.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var library = await db.Libraries.SingleAsync(library => library.Id == MaterializationDataset.LibraryId, ct);
        if (library.NeedsMaterialization || library.ItemCount != projection.Releases.Count)
            throw new InvalidOperationException("The library header differs from the expected publication.");

        var titleIds = new Dictionary<int, int>(projection.Titles.Count);
        var expectedTitles = projection.Titles.ToDictionary(title => title.TitleId);
        var titles = db.MaterializedLibraryTitles.Where(row => row.LibraryId == library.Id).AsAsyncEnumerable();
        await foreach (var row in titles.WithCancellation(ct))
        {
            if (!expectedTitles.TryGetValue(row.TitleId, out var title) ||
                row.LibraryId != title.LibraryId || row.PlatformId != title.PlatformId || row.Genre != title.Genre ||
                row.IsVisible != title.IsVisible || row.IsOwned != title.IsOwned || row.IsPlayable != title.IsPlayable ||
                row.EligibleReleaseCount != title.EligibleReleaseCount || row.PlayableReleaseCount != title.PlayableReleaseCount ||
                row.ExposedReleaseCount != title.ExposedReleaseCount || row.Availability != title.Availability.ToString())
                throw new InvalidOperationException($"Published title {row.TitleId} differs from the fixture projection.");
            titleIds.Add(row.TitleId, row.Id);
        }

        var releaseIds = new Dictionary<int, int>(projection.Releases.Count);
        var expectedReleases = projection.Releases.ToDictionary(release => release.DatGameId);
        var releases = db.MaterializedLibraryReleases.Where(row => row.LibraryId == library.Id).AsAsyncEnumerable();
        await foreach (var row in releases.WithCancellation(ct))
        {
            var release = new MaterializedLibraryRelease(row.LibraryId, row.TitleId, row.CatalogReleaseId, row.DatGameId,
                row.DatFileId, row.PlatformId, row.IsEligible, row.IsComplete, row.IsOwned, row.IsPlayable,
                row.IsBlocked, row.BlockReason, row.IsExposed, row.ExposureReason);
            if (!expectedReleases.TryGetValue(row.DatGameId, out var expected) || release != expected)
                throw new InvalidOperationException($"Published release for DAT game {row.DatGameId} differs from the fixture projection.");
            releaseIds.Add(row.DatGameId, row.Id);
        }

        var discSetIds = new Dictionary<int, int>(selectedSets);
        var revisions = await db.DiscSets.Where(row => row.Id <= selectedSets)
            .ToDictionaryAsync(row => row.Id, row => row.Revision, ct);
        var sets = db.MaterializedLibraryDiscSets.Where(row => row.LibraryId == library.Id).AsAsyncEnumerable();
        await foreach (var row in sets.WithCancellation(ct))
        {
            int titleId = row.DiscSetId;
            var expected = MaterializationDataset.DiscSet(titleId, projection.Titles.Count);
            var expectedMembers = expected.Members.Select(member => new PublishedDiscSetMember(
                member.Ordinal == 1 ? titleId : projection.Titles.Count + titleId, member.Fingerprint, member.Ordinal, member.TitleId));
            var published = JsonSerializer.Deserialize<PublishedDiscSetDefinition>(row.DefinitionJson);
            if (row.PlatformId != MaterializationDataset.DiscPlatform || row.TitleId != titleId ||
                !revisions.TryGetValue(row.DiscSetId, out Guid revision) || row.Revision != revision ||
                published?.Members is null || published.Name != expected.Name || published.ExpectedDiscCount != expected.ExpectedDiscCount ||
                !published.Members.SequenceEqual(expectedMembers))
                throw new InvalidOperationException($"Published disc set {row.DiscSetId} differs from the fixture projection.");
            discSetIds.Add(row.DiscSetId, row.Id);
        }
        if (titleIds.Count != expectedTitles.Count || releaseIds.Count != expectedReleases.Count || discSetIds.Count != selectedSets)
            throw new InvalidOperationException("Published rows differ from the expected publication populations.");

        return new(titleIds, releaseIds, discSetIds);
    }

    private static void VerifyStableTitleAndReleaseIds(PublicationSnapshot? previous, PublicationSnapshot current)
    {
        if (previous is null)
            return;
        foreach (var (titleId, rowId) in previous.TitleRowIds)
            if (current.TitleRowIds[titleId] != rowId)
                throw new InvalidOperationException($"Published title {titleId} changed row ID across publication.");
        foreach (var (datGameId, rowId) in previous.ReleaseRowIds)
            if (current.ReleaseRowIds[datGameId] != rowId)
                throw new InvalidOperationException($"Published release for DAT game {datGameId} changed row ID across publication.");
    }

    private sealed record PublicationSnapshot(Dictionary<int, int> TitleRowIds, Dictionary<int, int> ReleaseRowIds,
        Dictionary<int, int> DiscSetRowIds);

    private static async Task<IReadOnlyList<QueryPlan>> ExplainSteadyPublicationAsync(ServiceProvider provider,
        SqlCaptureInterceptor capture, MaterializedLibraryProjection projection, CancellationToken ct)
    {
        await using var scope = provider.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<RomdDbContext>();
        var repository = scope.ServiceProvider.GetRequiredService<ILibraryRepository>();
        var library = await repository.GetByIdAsync(MaterializationDataset.LibraryId, ct)
            ?? throw new InvalidOperationException("The publication fixture has no library.");
        // The staging tables exist only in this transaction. Rehearse the already-published snapshot
        // outside the measured case and explain the real commands before rolling back.
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        capture.Begin();
        IReadOnlyList<CapturedCommand> commands;
        try
        {
            if (!await repository.StageMaterializedProjectionsAndActivateAsync(
                    library.Id, projection, projection.Releases.Count, library.MaterializationRevision, ct))
                throw new InvalidOperationException("The publication fixture's revision was rejected during plan capture.");
        }
        finally
        {
            commands = capture.End();
        }

        var connection = (NpgsqlConnection)db.Database.GetDbConnection();
        var postgresTransaction = (NpgsqlTransaction)transaction.GetDbTransaction();
        var plans = new List<QueryPlan>();
        foreach (var command in commands.Where(IsPublicationPlan))
            plans.Add(await ScenarioRunner.ExplainSingleAsync(connection, command, analyze: true, ct, postgresTransaction));
        if (plans.Count != 3 || plans.Any(plan => !plan.Plan.Contains("Execution Time:", StringComparison.Ordinal)))
            throw new InvalidOperationException("The claims query and the two projection merges must produce analyzed PostgreSQL plans.");
        await transaction.RollbackAsync(ct);
        return plans;
    }

    private static bool IsPublicationPlan(CapturedCommand command) =>
        command.Text.StartsWith("INSERT INTO romd.\"MaterializedLibraryTitles\"", StringComparison.Ordinal)
        || command.Text.StartsWith("INSERT INTO romd.\"MaterializedLibraryReleases\"", StringComparison.Ordinal)
        || (command.Text.StartsWith("SELECT ", StringComparison.Ordinal) && command.Text.Contains("FROM unnest(", StringComparison.Ordinal)
            && command.Text.Contains("\"CatalogReleaseSources\"", StringComparison.Ordinal));

    private static async Task SettleServerAsync(ScenarioRunner runner, CancellationToken ct)
    {
        await using var connection = runner.OpenRawConnection();
        await connection.OpenAsync(ct);
        foreach (string sql in new[] { "VACUUM (ANALYZE)", "CHECKPOINT" })
        {
            await using var command = new NpgsqlCommand(sql, connection) { CommandTimeout = 0 };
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
        var rows = new Dictionary<string, (long Inserted, long Updated, long Deleted)>(StringComparer.Ordinal);
        while (await reader.ReadAsync(ct))
            rows.Add(reader.GetString(0), (reader.GetInt64(1), reader.GetInt64(2), reader.GetInt64(3)));
        await reader.NextResultAsync(ct);
        await reader.ReadAsync(ct);
        return new Counters(rows, reader.GetInt64(0), reader.GetInt64(1));
    }

    private sealed record Counters(Dictionary<string, (long Inserted, long Updated, long Deleted)> Tables, long WalBytes,
        long Checkpoints);
}
