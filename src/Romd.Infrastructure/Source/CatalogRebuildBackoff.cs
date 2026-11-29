namespace Romd.Infrastructure.Source;

/// <summary>
///     When recovery next rebuilds a platform whose last rebuild failed: its recorded failure time plus a delay that
///     doubles with each consecutive failure, from <see cref="InitialDelay" /> up to <see cref="MaximumDelay" />.
/// </summary>
internal static class CatalogRebuildBackoff
{
    internal static readonly TimeSpan InitialDelay = TimeSpan.FromSeconds(30);
    internal static readonly TimeSpan MaximumDelay = TimeSpan.FromHours(1);

    internal static DateTimeOffset NextAttemptAt(DateTimeOffset failedAtUtc, int consecutiveFailures) =>
        failedAtUtc + Delay(consecutiveFailures);

    internal static TimeSpan Delay(int consecutiveFailures)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(consecutiveFailures);
        return TimeSpan.FromSeconds(Math.Min(
            InitialDelay.TotalSeconds * Math.Pow(2, consecutiveFailures),
            MaximumDelay.TotalSeconds));
    }
}
