namespace Romd.Admin.Application.Export;

public static class ExportArtifactRetention
{
    public static TimeSpan MaximumAge { get; } = TimeSpan.FromHours(24);
}
