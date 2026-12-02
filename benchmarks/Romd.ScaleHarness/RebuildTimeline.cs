using System.Data.Common;
using System.Diagnostics;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Romd.Admin.Application.Catalog;
using Romd.Domain.Catalog;

namespace Romd.ScaleHarness;

public enum RebuildEventKind { Command, Port, Commit }

/// <summary>One interval of a rebuild in <see cref="Stopwatch" /> ticks: a database command, a timed port call or the commit.</summary>
public readonly record struct RebuildEvent(RebuildEventKind Kind, string Phase, long Start, long End, int Statements = 0);

public sealed record RebuildTimelineSummary(
    double FenceWaitMs,
    double FenceHoldMs,
    int Commands,
    int Statements,
    IReadOnlyList<RebuildPhase> Phases);

/// <summary>
///     Harness-only recorder of what one <c>CatalogProjectionService.RebuildPlatformAsync</c> call sends on its
///     context: when each command starts and completes, and when the commit returns. It keeps no SQL text or
///     parameters, so a first build of a large platform is not measured against its own capture.
/// </summary>
public sealed class RebuildTimeline : DbCommandInterceptor, IDbTransactionInterceptor
{
    public const string Fence = "fence-wait";
    public const string PlatformState = "platform-state";
    public const string SourceRead = "source-read";
    public const string DesiredCompute = "desired-compute";
    public const string ReleaseUpsert = "release-upsert";
    public const string DiscProposals = "disc-proposals";
    public const string PayloadRefresh = "payload-refresh";
    public const string Commit = "commit";

    private static readonly string[] ChildTables =
        ["CatalogReleaseFiles", "CatalogReleaseFileSources", "CatalogReleaseSources", "CatalogReleaseRegions", "CatalogReleaseLanguages"];

    private readonly List<RebuildEvent> _events = [];
    private bool _recording;
    private string _phase = "";
    private int _statements;
    private long _started;

    public int MaxParametersPerCommand { get; private set; }

    public void Begin()
    {
        _events.Clear();
        MaxParametersPerCommand = 0;
        _recording = true;
    }

    public IReadOnlyList<RebuildEvent> End()
    {
        _recording = false;
        return _events.ToList();
    }

    public void Port(string phase, long started)
    {
        if (_recording)
            _events.Add(new(RebuildEventKind.Port, phase, started, Stopwatch.GetTimestamp()));
    }

    /// <summary>
    ///     Splits the hold, from the fence acquire returning to the commit returning, into phases that sum to it.
    ///     Client time before a command (change tracking, batch building) belongs to that command's phase, except the
    ///     time after the source read, which is the desired-set computation. A timed port call owns its own commands.
    ///     After the disc proposals the service only flushes and refreshes payload assertions before it marks the
    ///     platform Clean, so those commands are the payload refresh.
    /// </summary>
    public static RebuildTimelineSummary Summarize(IReadOnlyList<RebuildEvent> events)
    {
        var ordered = events.OrderBy(e => e.Start).ThenByDescending(e => e.End).ToList();
        int fenceIndex = ordered.FindIndex(e => e.Phase == Fence);
        if (fenceIndex < 0 || ordered[^1].Kind != RebuildEventKind.Commit)
            throw new InvalidOperationException("A rebuild timeline starts at the fence acquire and ends at the commit.");

        var fence = ordered[fenceIndex];
        var names = new List<string>();
        var totals = new Dictionary<string, (long Ticks, int Commands)>(StringComparer.Ordinal);
        void Add(string phase, long ticks, int commands)
        {
            if (!totals.TryGetValue(phase, out var total))
                names.Add(phase);
            totals[phase] = (total.Ticks + ticks, total.Commands + commands);
        }

        long cursor = fence.End;
        long portEnd = long.MinValue;
        string port = "";
        bool afterSourceRead = false;
        bool afterDiscProposals = false;
        foreach (var e in ordered.Skip(fenceIndex + 1))
        {
            if (e.Kind == RebuildEventKind.Command && e.End <= portEnd)
            {
                Add(port, 0, 1);
                continue;
            }

            if (afterSourceRead)
            {
                Add(DesiredCompute, e.Start - cursor, 0);
                cursor = e.Start;
            }

            string phase = e.Kind == RebuildEventKind.Command && afterDiscProposals && e.Phase != PlatformState
                ? PayloadRefresh
                : e.Phase;
            Add(phase, e.End - cursor, e.Kind == RebuildEventKind.Command ? 1 : 0);
            cursor = e.End;
            afterSourceRead = e.Kind == RebuildEventKind.Port && e.Phase == SourceRead;
            if (e.Kind == RebuildEventKind.Port)
            {
                portEnd = e.End;
                port = e.Phase;
                afterDiscProposals |= e.Phase == DiscProposals;
            }
        }

        var commands = ordered.Where(e => e.Kind == RebuildEventKind.Command).ToList();
        return new(
            Milliseconds(fence.End - fence.Start),
            Milliseconds(ordered[^1].End - fence.End),
            commands.Count,
            commands.Sum(e => e.Statements),
            names.Select(name => new RebuildPhase(name, Milliseconds(totals[name].Ticks), totals[name].Commands)).ToList());
    }

    /// <summary>
    ///     Names a command by its leading verb and the first table it names, with a shared phase for
    ///     array-backed child writes that apply several operations in one round trip.
    /// </summary>
    public static string Classify(string sql)
    {
        if (sql.Length < 256 && sql.Contains("pg_advisory_xact_lock", StringComparison.Ordinal))
            return Fence;

        const string schema = "romd.\"";
        int tableStart = sql.IndexOf(schema, StringComparison.Ordinal);
        if (tableStart < 0)
            return "other";
        tableStart += schema.Length;
        var table = sql.AsSpan(tableStart, sql.IndexOf('"', tableStart) - tableStart);
        if (table is "Platforms")
            return PlatformState;
        if (table is "CatalogReleases")
            return ReleaseUpsert;
        if (table is "Titles" or "TrackedTitles")
            return "title-state";
        foreach (string child in ChildTables)
        {
            if (table.SequenceEqual(child))
            {
                if (sql.Contains("FROM unnest(", StringComparison.Ordinal))
                    return "child-diff";
                return $"child-{sql.AsSpan().TrimStart()[..6].ToString().ToLowerInvariant()}";
            }
        }

        return "other";
    }

    public override InterceptionResult<DbDataReader> ReaderExecuting(DbCommand command, CommandEventData eventData,
        InterceptionResult<DbDataReader> result)
    {
        Start(command);
        return base.ReaderExecuting(command, eventData, result);
    }

    public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command, CommandEventData eventData,
        InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
    {
        Start(command);
        return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
    }

    // A reader command ends when its rows are consumed; both the sync and the async disposal report here.
    public override InterceptionResult DataReaderDisposing(DbCommand command, DataReaderDisposingEventData eventData,
        InterceptionResult result)
    {
        Stop();
        return base.DataReaderDisposing(command, eventData, result);
    }

    public override InterceptionResult<int> NonQueryExecuting(DbCommand command, CommandEventData eventData,
        InterceptionResult<int> result)
    {
        Start(command);
        return base.NonQueryExecuting(command, eventData, result);
    }

    public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command, CommandEventData eventData,
        InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        Start(command);
        return base.NonQueryExecutingAsync(command, eventData, result, cancellationToken);
    }

    public override int NonQueryExecuted(DbCommand command, CommandExecutedEventData eventData, int result)
    {
        Stop();
        return base.NonQueryExecuted(command, eventData, result);
    }

    public override ValueTask<int> NonQueryExecutedAsync(DbCommand command, CommandExecutedEventData eventData, int result,
        CancellationToken cancellationToken = default)
    {
        Stop();
        return base.NonQueryExecutedAsync(command, eventData, result, cancellationToken);
    }

    public override InterceptionResult<object> ScalarExecuting(DbCommand command, CommandEventData eventData,
        InterceptionResult<object> result)
    {
        Start(command);
        return base.ScalarExecuting(command, eventData, result);
    }

    public override ValueTask<InterceptionResult<object>> ScalarExecutingAsync(DbCommand command, CommandEventData eventData,
        InterceptionResult<object> result, CancellationToken cancellationToken = default)
    {
        Start(command);
        return base.ScalarExecutingAsync(command, eventData, result, cancellationToken);
    }

    public override object? ScalarExecuted(DbCommand command, CommandExecutedEventData eventData, object? result)
    {
        Stop();
        return base.ScalarExecuted(command, eventData, result);
    }

    public override ValueTask<object?> ScalarExecutedAsync(DbCommand command, CommandExecutedEventData eventData, object? result,
        CancellationToken cancellationToken = default)
    {
        Stop();
        return base.ScalarExecutedAsync(command, eventData, result, cancellationToken);
    }

    public override void CommandFailed(DbCommand command, CommandErrorEventData eventData)
    {
        Stop();
        base.CommandFailed(command, eventData);
    }

    public override Task CommandFailedAsync(DbCommand command, CommandErrorEventData eventData,
        CancellationToken cancellationToken = default)
    {
        Stop();
        return base.CommandFailedAsync(command, eventData, cancellationToken);
    }

    public InterceptionResult TransactionCommitting(DbTransaction transaction, TransactionEventData eventData,
        InterceptionResult result)
    {
        _started = Stopwatch.GetTimestamp();
        return result;
    }

    public ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction, TransactionEventData eventData,
        InterceptionResult result, CancellationToken cancellationToken = default)
    {
        _started = Stopwatch.GetTimestamp();
        return ValueTask.FromResult(result);
    }

    public void TransactionCommitted(DbTransaction transaction, TransactionEndEventData eventData) => Committed();

    public Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
        CancellationToken cancellationToken = default)
    {
        Committed();
        return Task.CompletedTask;
    }

    private void Start(DbCommand command)
    {
        if (!_recording)
            return;
        MaxParametersPerCommand = Math.Max(MaxParametersPerCommand, command.Parameters.Count);
        string sql = command.CommandText;
        _phase = Classify(sql);
        _statements = ScenarioRunner.CountStatements(sql);
        _started = Stopwatch.GetTimestamp();
    }

    private void Committed()
    {
        if (_recording)
            _events.Add(new(RebuildEventKind.Commit, Commit, _started, Stopwatch.GetTimestamp()));
    }

    private void Stop()
    {
        if (_recording)
            _events.Add(new(RebuildEventKind.Command, _phase, _started, Stopwatch.GetTimestamp(), _statements));
    }

    private static double Milliseconds(long ticks) => Math.Round(ticks * 1000.0 / Stopwatch.Frequency, 3);
}

/// <summary>Marks the source snapshot read on the timeline; the rebuild computes its desired set right after it.</summary>
public sealed class TimedCatalogSourceSnapshotReader(ICatalogSourceSnapshotReader inner, RebuildTimeline timeline)
    : ICatalogSourceSnapshotReader
{
    public async Task<CatalogSourceSnapshot> ReadPlatformAsync(int platformId, CancellationToken cancellationToken = default)
    {
        long started = Stopwatch.GetTimestamp();
        try
        {
            return await inner.ReadPlatformAsync(platformId, cancellationToken);
        }
        finally
        {
            timeline.Port(RebuildTimeline.SourceRead, started);
        }
    }
}

/// <summary>Marks the disc-set proposal read and staging on the timeline.</summary>
public sealed class TimedDiscSetProposalStore(IDiscSetProposalStore inner, RebuildTimeline timeline) : IDiscSetProposalStore
{
    public async Task<IReadOnlyList<DiscSetSourceClaim>> ReadClaimsAsync(int platformId, CancellationToken ct)
    {
        long started = Stopwatch.GetTimestamp();
        try
        {
            return await inner.ReadClaimsAsync(platformId, ct);
        }
        finally
        {
            timeline.Port(RebuildTimeline.DiscProposals, started);
        }
    }

    public async Task RefreshStagedAsync(int platformId, IReadOnlyList<DiscSetProposal> desired, CancellationToken ct)
    {
        long started = Stopwatch.GetTimestamp();
        try
        {
            await inner.RefreshStagedAsync(platformId, desired, ct);
        }
        finally
        {
            timeline.Port(RebuildTimeline.DiscProposals, started);
        }
    }
}
