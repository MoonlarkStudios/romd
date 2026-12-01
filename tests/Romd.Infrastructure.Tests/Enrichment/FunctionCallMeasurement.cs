using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using Romd.Persistence;
using Romd.ScaleHarness;
using Xunit.Abstractions;

namespace Romd.Infrastructure.Tests.Enrichment;

/// <summary>
/// Per-request calls of the schema's SQL functions and EXPLAIN (ANALYZE, BUFFERS) of the statements that reach
/// them. Calls come from <c>pg_stat_user_functions</c> with <c>track_functions = all</c>, which omits a function
/// the planner inlined. A function that is not inlined plans as an opaque call, so its inner plan is not shown.
/// </summary>
internal sealed partial class FunctionCallMeasurement
{
    // A request slower than the service's command timeout is still a measurement.
    private static readonly TimeSpan CommandTimeout = TimeSpan.FromMinutes(10);
    private readonly NpgsqlConnection _connection;
    private readonly SqlCaptureInterceptor _commands;
    private readonly ITestOutputHelper _output;

    private FunctionCallMeasurement(NpgsqlConnection connection, SqlCaptureInterceptor commands, ITestOutputHelper output)
    {
        _connection = connection;
        _commands = commands;
        _output = output;
    }

    /// <summary>
    /// Pins the context to one backend: the tracking setting is per session, and a backend's pending
    /// statistics can only be flushed from that backend.
    /// </summary>
    public static async Task<FunctionCallMeasurement> StartAsync(RomdDbContext db, SqlCaptureInterceptor commands, ITestOutputHelper output)
    {
        db.Database.SetCommandTimeout(CommandTimeout);
        await db.Database.OpenConnectionAsync();
        var connection = (NpgsqlConnection)db.Database.GetDbConnection();
        await using var track = new NpgsqlCommand("SET track_functions = 'all'", connection);
        await track.ExecuteNonQueryAsync();
        return new(connection, commands, output);
    }

    public async Task<ObservedRequest> ObserveAsync(string label, Func<Task> request)
    {
        var before = await ReadFunctionsAsync();
        _commands.Begin();
        var watch = Stopwatch.StartNew();
        IReadOnlyList<CapturedCommand> commands;
        try
        { await request(); }
        finally { commands = _commands.End(); }
        watch.Stop();
        var after = await ReadFunctionsAsync();

        var functions = after.Select(current => before.TryGetValue(current.Key, out var earlier)
                ? current.Value with
                {
                    Calls = current.Value.Calls - earlier.Calls,
                    TotalMilliseconds = current.Value.TotalMilliseconds - earlier.TotalMilliseconds,
                    SelfMilliseconds = current.Value.SelfMilliseconds - earlier.SelfMilliseconds
                }
                : current.Value)
            .Where(function => function.Calls > 0)
            .OrderBy(function => function.Signature, StringComparer.Ordinal)
            .ToArray();
        _output.WriteLine($"MEASURE {label}: {watch.ElapsedMilliseconds} ms, {commands.Count} statements");
        foreach (var function in functions)
            _output.WriteLine(string.Create(CultureInfo.InvariantCulture,
                $"MEASURE {label} function {function.Signature}: {function.Calls} calls, total {function.TotalMilliseconds:F1} ms, self {function.SelfMilliseconds:F1} ms"));
        return new(functions, await ExplainAsync(label, commands));
    }

    // Executes each statement that reaches a schema function again, outside the measured request.
    private async Task<IReadOnlyList<string>> ExplainAsync(string label, IReadOnlyList<CapturedCommand> commands)
    {
        var statements = commands.Where(command => SchemaFunctionCall().IsMatch(command.Text)).ToArray();
        var plans = new List<string>(statements.Length);
        for (var index = 0; index < statements.Length; index++)
        {
            await using var explain = new NpgsqlCommand("EXPLAIN (ANALYZE, BUFFERS) " + statements[index].Text, _connection)
            { CommandTimeout = (int)CommandTimeout.TotalSeconds };
            foreach (var parameter in statements[index].Parameters)
                explain.Parameters.Add(parameter.Value is null
                    ? new NpgsqlParameter(parameter.Name, NpgsqlDbType.Unknown) { Value = DBNull.Value }
                    : new NpgsqlParameter(parameter.Name, parameter.Value));
            var lines = new List<string>();
            await using (var reader = await explain.ExecuteReaderAsync())
                while (await reader.ReadAsync())
                    lines.Add(reader.GetString(0));
            _output.WriteLine($"PLAN {label} statement {index + 1} of {statements.Length}: " +
                $"{Line(lines, "Execution Time: ")}, {Line(lines, "Planning Time: ")}, root {Line(lines, "Buffers: ")}");
            _output.WriteLine(statements[index].Text);
            foreach (var line in lines)
                _output.WriteLine(line);
            plans.Add(string.Join('\n', lines));
        }
        return plans;
    }

    private static string Line(List<string> plan, string prefix) =>
        plan.Select(line => line.Trim()).FirstOrDefault(line => line.StartsWith(prefix, StringComparison.Ordinal)) ?? prefix + "not reported";

    private async Task<Dictionary<string, FunctionCalls>> ReadFunctionsAsync()
    {
        // The flush runs when this backend next goes idle, so the view must be read by a later command.
        await using (var flush = new NpgsqlCommand("SELECT pg_stat_force_next_flush()", _connection))
            await flush.ExecuteNonQueryAsync();
        await using var read = new NpgsqlCommand("""
            SELECT funcname::text, funcid::regprocedure::text, calls, total_time, self_time
            FROM pg_stat_user_functions WHERE schemaname = 'romd'
            """, _connection);
        var functions = new Dictionary<string, FunctionCalls>(StringComparer.Ordinal);
        await using var reader = await read.ExecuteReaderAsync();
        while (await reader.ReadAsync())
            functions[reader.GetString(1)] = new(reader.GetString(0), reader.GetString(1), reader.GetInt64(2), reader.GetDouble(3), reader.GetDouble(4));
        return functions;
    }

    [GeneratedRegex(@"\bromd\.[a-z_]+\(")]
    private static partial Regex SchemaFunctionCall();
}

/// <summary>One function's share of a request. Total time includes the functions it called; self time does not.</summary>
internal sealed record FunctionCalls(string Name, string Signature, long Calls, double TotalMilliseconds, double SelfMilliseconds);

/// <summary>The function calls one request made and the plan of each of its statements that reaches a schema function.</summary>
internal sealed record ObservedRequest(IReadOnlyList<FunctionCalls> Functions, IReadOnlyList<string> Plans)
{
    public long Calls(string functionName) => Functions.Where(function => function.Name == functionName).Sum(function => function.Calls);
}
