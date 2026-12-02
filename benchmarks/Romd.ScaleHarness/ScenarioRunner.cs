using System.Buffers;
using System.Diagnostics;
using System.Text.RegularExpressions;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using NpgsqlTypes;

namespace Romd.ScaleHarness;

public sealed record RetainedGraph(long Rows, object Roots);

/// <summary>
///     Shared measurement plumbing: p50/p95 wall latency over N iterations, rows returned,
///     allocation deltas, working-set peak, EXPLAIN for the captured production SQL with its bound
///     parameters, and pg_stat_database counters around each case.
/// </summary>
public sealed class ScenarioRunner
{
    private readonly ScenarioContext _context;

    public ScenarioRunner(ScenarioContext context)
    {
        _context = context;
    }

    public async Task<CaseResult> RunCaseAsync(
        string scenario,
        string caseName,
        int iterations,
        Func<IServiceProvider, CancellationToken, Task<long>> operation,
        CancellationToken cancellationToken = default,
        bool captureSql = true)
    {
        var latencies = new List<double>(iterations);
        var allocations = new List<long>(iterations);
        var notes = new List<string>();
        long rows = 0;
        long workingSetPeak = 0;

        var statsBefore = await ReadDatabaseStatsAsync(cancellationToken);
        IReadOnlyList<CapturedCommand> captured = [];

        for (int i = 0; i < iterations; i++)
        {
            await using var scope = _context.Provider.CreateAsyncScope();

            bool capture = captureSql && i == 0;
            if (capture)
            {
                _context.SqlCapture.Begin();
            }

            long allocatedBefore = GC.GetTotalAllocatedBytes(precise: true);
            var stopwatch = Stopwatch.StartNew();
            using var sampleStop = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            var workingSetSample = SampleWorkingSetPeakAsync(sampleStop.Token);
            try
            {
                rows = await operation(scope.ServiceProvider, cancellationToken);
                stopwatch.Stop();
                latencies.Add(stopwatch.Elapsed.TotalMilliseconds);
                allocations.Add(GC.GetTotalAllocatedBytes(precise: true) - allocatedBefore);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                stopwatch.Stop();
                notes.Add($"iteration {i + 1} failed after {stopwatch.Elapsed.TotalMilliseconds:F1} ms: {ex.GetType().Name}: {ex.Message}");
            }
            finally
            {
                await sampleStop.CancelAsync();
                workingSetPeak = Math.Max(workingSetPeak, await workingSetSample);
                if (capture)
                {
                    captured = _context.SqlCapture.End();
                }
            }
        }

        var statsAfter = await ReadDatabaseStatsAsync(cancellationToken);
        var plans = await ExplainAsync(captured, cancellationToken);

        int maxParametersPerCommand = captured.Count == 0
            ? 0
            : captured.Max(command => command.Parameters.Count);

        return BuildResult(scenario, caseName, iterations, rows, latencies, allocations,
            workingSetPeak, statsBefore, statsAfter, plans, notes, maxParametersPerCommand, captured.Count);
    }

    /// <summary>
    ///     Measures a complete retained graph. Collection and independent verification are outside latency/allocation
    ///     timing; the post-collection process heap retains every supplied root through GC.KeepAlive.
    /// </summary>
    public async Task<CaseResult> RunRetainedCaseAsync(string scenario, string caseName, int iterations,
        Func<IServiceProvider, CancellationToken, Task<RetainedGraph>> operation,
        Action<RetainedGraph> verify, CancellationToken ct = default)
    {
        var latencies = new List<double>();
        var allocations = new List<long>();
        var retained = new List<long>();
        var baselines = new List<long>();
        var notes = new List<string>();
        long rows = 0, workingSetPeak = 0;
        var statsBefore = await ReadDatabaseStatsAsync(ct);
        IReadOnlyList<CapturedCommand> captured = [];
        for (int iteration = 0; iteration < iterations; iteration++)
        {
            if (iteration == 0)
                _context.SqlCapture.Begin();
            try
            {
                var sample = await MeasureRetainedSampleAsync(operation, verify, ct);
                rows = sample.Rows;
                latencies.Add(sample.ElapsedMs);
                allocations.Add(sample.AllocatedBytes);
                retained.Add(sample.RetainedBytes);
                baselines.Add(sample.BaselineBytes);
                workingSetPeak = Math.Max(workingSetPeak, sample.WorkingSetPeakBytes);
            }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                notes.Add($"iteration {iteration + 1} failed: {error.GetType().Name}: {error.Message}");
            }
            finally
            {
                if (iteration == 0)
                    captured = _context.SqlCapture.End();
            }
        }
        var statsAfter = await ReadDatabaseStatsAsync(ct);
        var plans = await ExplainAsync(captured, ct);
        return BuildResult(scenario, caseName, iterations, rows, latencies, allocations, workingSetPeak,
            statsBefore, statsAfter, plans, notes, captured.Count == 0 ? 0 : captured.Max(command => command.Parameters.Count),
            captured.Count) with
        {
            RetainedManagedBytesP50 = retained.Count == 0 ? null : (long)Percentile(retained.Select(value => (double)value).ToList(), 0.5),
            RetainedManagedHeapBytes = retained,
            ManagedHeapBaselineBytes = baselines,
            RetainedManagedDeltasBytes = retained.Zip(baselines, (heap, baseline) => heap - baseline).ToArray()
        };
    }

    private async Task<RetainedSample> MeasureRetainedSampleAsync(
        Func<IServiceProvider, CancellationToken, Task<RetainedGraph>> operation,
        Action<RetainedGraph> verify, CancellationToken ct)
    {
        await using var scope = _context.Provider.CreateAsyncScope();
        long baseline = GC.GetTotalMemory(forceFullCollection: true);
        using var stopSampling = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var workingSet = SampleWorkingSetPeakAsync(stopSampling.Token);
        long allocatedBefore = GC.GetTotalAllocatedBytes(precise: true);
        var stopwatch = Stopwatch.StartNew();
        try
        {
            var graph = await operation(scope.ServiceProvider, ct);
            stopwatch.Stop();
            long allocated = GC.GetTotalAllocatedBytes(precise: true) - allocatedBefore;
            await stopSampling.CancelAsync();
            long peak = await workingSet;
            verify(graph);
            long retained = GC.GetTotalMemory(forceFullCollection: true);
            GC.KeepAlive(graph);
            return new(graph.Rows, stopwatch.Elapsed.TotalMilliseconds, allocated, retained, baseline, peak);
        }
        finally
        {
            await stopSampling.CancelAsync();
            await workingSet;
        }
    }

    private sealed record RetainedSample(long Rows, double ElapsedMs, long AllocatedBytes, long RetainedBytes, long BaselineBytes,
        long WorkingSetPeakBytes);

    public static CaseResult BuildResult(
        string scenario,
        string caseName,
        int iterations,
        long rows,
        List<double> latencies,
        List<long> allocations,
        long workingSetPeak,
        DatabaseStats statsBefore,
        DatabaseStats statsAfter,
        IReadOnlyList<QueryPlan> plans,
        List<string> notes,
        int maxParametersPerCommand = 0,
        int commandCount = 0)
    {
        return new CaseResult(
            scenario,
            caseName,
            iterations,
            latencies.Count,
            rows,
            Percentile(latencies, 0.50),
            Percentile(latencies, 0.95),
            latencies.Count == 0 ? 0 : latencies.Average(),
            latencies.Select(l => Math.Round(l, 3)).ToList(),
            (long)Percentile(allocations.Select(a => (double)a).ToList(), 0.50),
            workingSetPeak,
            statsBefore,
            statsAfter,
            plans,
            notes,
            maxParametersPerCommand,
            commandCount);
    }

    public static double Percentile(List<double> values, double quantile)
    {
        if (values.Count == 0)
        {
            return 0;
        }

        var sorted = values.Order().ToList();
        int rank = (int)Math.Ceiling(quantile * sorted.Count) - 1;
        return Math.Round(sorted[Math.Clamp(rank, 0, sorted.Count - 1)], 3);
    }

    public async Task<DatabaseStats> ReadDatabaseStatsAsync(CancellationToken cancellationToken)
    {
        await using var connection = OpenRawConnection();
        await connection.OpenAsync(cancellationToken);
        await using var command = new NpgsqlCommand(
            """
            SELECT pg_database_size(current_database()),
                   blks_read, blks_hit, tup_returned, tup_fetched, temp_bytes, xact_commit + xact_rollback
            FROM pg_stat_database
            WHERE datname = current_database()
            """,
            connection);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        await reader.ReadAsync(cancellationToken);
        return new DatabaseStats(
            reader.GetInt64(0),
            reader.GetInt64(1),
            reader.GetInt64(2),
            reader.GetInt64(3),
            reader.GetInt64(4),
            reader.GetInt64(5),
            reader.GetInt64(6));
    }

    public async Task<IReadOnlyList<QueryPlan>> ExplainAsync(
        IReadOnlyList<CapturedCommand> captured,
        CancellationToken cancellationToken,
        bool analyzeReads = false)
    {
        const int maxPlans = 15;
        var plans = new List<QueryPlan>();
        var seen = new HashSet<string>();

        await using var connection = OpenRawConnection();
        await connection.OpenAsync(cancellationToken);

        foreach (var command in captured)
        {
            foreach (string text in Statements(command.Text))
            {
                if (IsNonPlannable(text) || !seen.Add(text) || plans.Count >= maxPlans ||
                    (analyzeReads && !text.StartsWith("SELECT ", StringComparison.OrdinalIgnoreCase)))
                {
                    continue;
                }

                plans.Add(await ExplainSingleAsync(connection, command with { Text = text }, analyzeReads, cancellationToken));
            }
        }

        return plans;
    }

    /// <summary>
    ///     Splits a multi-statement command (EF batches, the media fact graph, hand-written commands) into the
    ///     statements EXPLAIN plans one at a time. A terminator inside a quoted literal or identifier, a dollar-quoted
    ///     body or a comment does not end a statement, and it need not be at the end of a line. Backslash escapes in
    ///     an <c>E''</c> literal and nested block comments are not recognised.
    /// </summary>
    public static IEnumerable<string> Statements(string commandText)
    {
        for (int start = 0; start < commandText.Length;)
        {
            int end = StatementEnd(commandText, start, out bool hasContent);
            if (hasContent)
            {
                yield return commandText[start..end].Trim();
            }

            start = end + 1;
        }
    }

    /// <summary>The number of statements <see cref="Statements" /> yields, without allocating them.</summary>
    public static int CountStatements(string commandText)
    {
        int count = 0;
        for (int start = 0; start < commandText.Length;)
        {
            int end = StatementEnd(commandText, start, out bool hasContent);
            if (hasContent)
            {
                count++;
            }

            start = end + 1;
        }

        return count;
    }

    private static readonly SearchValues<char> StatementDelimiters = SearchValues.Create(";'\"$-/");

    /// <summary>
    ///     Index of the terminator that ends the statement starting at <paramref name="start" />, or the text length
    ///     when it has none. Comments and whitespace alone are not content.
    /// </summary>
    private static int StatementEnd(ReadOnlySpan<char> sql, int start, out bool hasContent)
    {
        hasContent = false;
        int i = start;
        while (i < sql.Length)
        {
            int next = sql[i..].IndexOfAny(StatementDelimiters);
            int stop = next < 0 ? sql.Length : i + next;
            hasContent = hasContent || !sql[i..stop].IsWhiteSpace();
            if (next < 0)
            {
                break;
            }

            char delimiter = sql[stop];
            var rest = sql[(stop + 1)..];
            if (delimiter == ';')
            {
                return stop;
            }

            if (delimiter == '-' && rest.StartsWith("-"))
            {
                i = SkipPast(sql, stop + 2, "\n");
            }
            else if (delimiter == '/' && rest.StartsWith("*"))
            {
                i = SkipPast(sql, stop + 2, "*/");
            }
            else
            {
                hasContent = true;
                i = delimiter switch
                {
                    '\'' => SkipPast(sql, stop + 1, "'"),
                    '"' => SkipPast(sql, stop + 1, "\""),
                    '$' when DollarQuoteTagLength(rest) is > 0 and var tag => SkipPast(sql, stop + tag, sql.Slice(stop, tag)),
                    _ => stop + 1
                };
            }
        }

        return sql.Length;
    }

    /// <summary>
    ///     Length of the opening tag of a dollar-quoted body, <c>$$</c> or <c>$name$</c>, given the text after its
    ///     first dollar sign; zero when it is not one, as for a positional parameter.
    /// </summary>
    private static int DollarQuoteTagLength(ReadOnlySpan<char> afterDollar)
    {
        int name = 0;
        while (name < afterDollar.Length && (char.IsLetter(afterDollar[name]) || afterDollar[name] == '_' ||
                                              (name > 0 && char.IsDigit(afterDollar[name]))))
        {
            name++;
        }

        return name < afterDollar.Length && afterDollar[name] == '$' ? name + 2 : 0;
    }

    private static int SkipPast(ReadOnlySpan<char> sql, int from, ReadOnlySpan<char> closing)
    {
        if (from >= sql.Length)
        {
            return sql.Length;
        }

        int found = sql[from..].IndexOf(closing);
        return found < 0 ? sql.Length : from + found + closing.Length;
    }

    private static bool IsNonPlannable(string sql) =>
        sql.StartsWith("SET ", StringComparison.OrdinalIgnoreCase) ||
        sql.StartsWith("BEGIN", StringComparison.OrdinalIgnoreCase) ||
        sql.StartsWith("COMMIT", StringComparison.OrdinalIgnoreCase) ||
        sql.StartsWith("ROLLBACK", StringComparison.OrdinalIgnoreCase) ||
        sql.StartsWith("SAVEPOINT", StringComparison.OrdinalIgnoreCase) ||
        sql.StartsWith("RELEASE", StringComparison.OrdinalIgnoreCase) ||
        sql.StartsWith("SELECT pg_advisory", StringComparison.OrdinalIgnoreCase);

    internal static async Task<QueryPlan> ExplainSingleAsync(
        NpgsqlConnection connection,
        CapturedCommand command,
        bool analyze,
        CancellationToken cancellationToken,
        NpgsqlTransaction? transaction = null)
    {
        try
        {
            string prefix = analyze ? "EXPLAIN (ANALYZE, BUFFERS) " : "EXPLAIN ";
            await using var explain = new NpgsqlCommand(prefix + command.Text, connection, transaction);
            foreach (var parameter in command.Parameters)
            {
                explain.Parameters.Add(parameter.Value is null
                    ? new NpgsqlParameter(parameter.Name, NpgsqlDbType.Unknown) { Value = DBNull.Value }
                    : new NpgsqlParameter(parameter.Name, parameter.Value));
            }

            var lines = new List<string>();
            await using var reader = await explain.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                lines.Add(reader.GetString(0));
            }

            string plan = string.Join("\n", lines);
            // A sequential scan over a lookup table (platforms, regions) is the planner's right
            // answer; only scans the planner expects to read many rows are worth a flag.
            bool seqScan = lines.Any(l => l.Contains("Seq Scan on", StringComparison.Ordinal)
                && EstimatedRows(l) >= LargeScanRows);
            bool sort = lines.Any(l => l.TrimStart().StartsWith("->  Sort", StringComparison.Ordinal)
                || l.TrimStart().StartsWith("Sort ", StringComparison.Ordinal));

            return new QueryPlan(command.Text, plan, seqScan, sort);
        }
        catch (PostgresException ex)
        {
            return new QueryPlan(command.Text, $"(EXPLAIN failed: {ex.MessageText})", false, false);
        }
    }

    private const long LargeScanRows = 1_000;

    private static long EstimatedRows(string planLine)
    {
        Match match = Regex.Match(planLine, @"rows=(\d+)");
        return match.Success ? long.Parse(match.Groups[1].Value) : 0;
    }

    public NpgsqlConnection OpenRawConnection() => new(_context.ConnectionString);

    private static async Task<long> SampleWorkingSetPeakAsync(CancellationToken cancellationToken)
    {
        using var process = Process.GetCurrentProcess();
        long peak = process.WorkingSet64;
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(10));
        try
        {
            while (await timer.WaitForNextTickAsync(cancellationToken))
            {
                process.Refresh();
                peak = Math.Max(peak, process.WorkingSet64);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            process.Refresh();
            peak = Math.Max(peak, process.WorkingSet64);
        }

        return peak;
    }
}
