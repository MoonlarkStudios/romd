using Romd.Domain.Jobs;

namespace Romd.Admin.Application.Export;

public static class ExportArtifactRetention
{
    public static TimeSpan MaximumAge { get; } = TimeSpan.FromHours(24);

    public static DateTimeOffset ExpiresAt(DateTimeOffset completedAt) => completedAt + MaximumAge;

    public static bool HasDownload(ExportJob job, DateTimeOffset now) =>
        job.IsTerminal && job.ExportPath is not null && job.CompletedAt is { } completedAt && ExpiresAt(completedAt) > now;
}
