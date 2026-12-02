namespace Romd.ScaleHarness;

public sealed record QueryPlan(string Sql, string Plan, bool HasSeqScan, bool HasSort);

/// <summary>PostgreSQL counters for the harness database, read from pg_stat_database.</summary>
public sealed record DatabaseStats(
    long DatabaseBytes,
    long BlocksRead,
    long BlocksHit,
    long TuplesReturned,
    long TuplesFetched,
    long TempBytes,
    long Transactions);

public sealed record CaseResult(
    string Scenario,
    string Case,
    int Iterations,
    int SucceededIterations,
    long Rows,
    double P50Ms,
    double P95Ms,
    double MeanMs,
    IReadOnlyList<double> LatenciesMs,
    long AllocatedBytesP50,
    long WorkingSetPeakBytes,
    DatabaseStats StatsBefore,
    DatabaseStats StatsAfter,
    IReadOnlyList<QueryPlan> QueryPlans,
    IReadOnlyList<string> Notes,
    int MaxParametersPerCommand,
    int CommandCount)
{
    /// <summary>Absolute post-collection process managed heap while the complete result graph is retained.</summary>
    public long? RetainedManagedBytesP50 { get; init; }
    public IReadOnlyList<long>? RetainedManagedHeapBytes { get; init; }
    public IReadOnlyList<long>? ManagedHeapBaselineBytes { get; init; }
    public IReadOnlyList<long>? RetainedManagedDeltasBytes { get; init; }
    public CatalogRebuildMeasurement? CatalogRebuild { get; init; }
    public MaterializationMeasurement? Materialization { get; init; }
}

/// <summary>Publication counters from a disposable instance. Fence timing excludes the wait to acquire it.</summary>
public sealed record MaterializationMeasurement(
    IReadOnlyList<TableRowDelta> Rows,
    long WalBytes,
    long CheckpointsStarted,
    int StatementsUnderFence,
    double FenceWaitMs,
    double FenceHoldMs,
    int DiscSets)
{
    public int ChangedDiscSetRowIds { get; init; }
}

/// <summary>Tuples written to one table during a case, from <c>pg_stat_user_tables</c>.</summary>
public sealed record TableRowDelta(string Table, long Inserted, long Updated, long Deleted);

public sealed record RebuildPhase(string Name, double Ms, int Commands);

/// <summary>A looping shared acquire of the catalog topology fence with the request wait limit, as consumer writes make.</summary>
public sealed record SharedFenceProbe(int Attempts, int Refused, double LongestWaitMs);

/// <summary>
///     What one catalog rebuild wrote and how long it held the exclusive topology fence. The CD counts are the
///     representations that keep a stored CUE, and those of them with no catalog binding before and after the
///     rebuild: by the binding table, and through the current view that hides a stale binding.
/// </summary>
public sealed record CatalogRebuildMeasurement(
    IReadOnlyList<TableRowDelta> Rows,
    long WalBytes,
    long CheckpointsStarted,
    int Statements,
    double FenceWaitMs,
    double FenceHoldMs,
    IReadOnlyList<RebuildPhase> Phases,
    int CdRepresentations,
    int UnboundCdRepresentationsBefore,
    int UnboundCdRepresentations,
    int CdRepresentationsWithoutCurrentBindingBefore,
    int CdRepresentationsWithoutCurrentBinding,
    SharedFenceProbe SharedFenceProbe);

public sealed record ScenarioReport(string Name, IReadOnlyList<CaseResult> Cases);

public sealed record HardwareInfo(
    string Machine,
    string Os,
    string Framework,
    int ProcessorCount,
    long TotalMemoryBytes);

public sealed record HarnessReport(
    int ReportVersion,
    int DatasetSpecVersion,
    DateTimeOffset GeneratedAt,
    string Scale,
    string Database,
    string PostgresVersion,
    HardwareInfo Hardware,
    DatasetManifest Dataset,
    IReadOnlyList<ScenarioReport> Scenarios);
