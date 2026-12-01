using System.IO.Abstractions;

namespace Romd.Infrastructure.Export;

/// <summary>
///     The archives export attempts write under <c>exports/</c>, named <c>{job:N}-{attempt:N}.zip</c>. A killed attempt
///     leaves a file no job row references, so the name is the only link back to its job.
/// </summary>
internal static class ExportAttemptFiles
{
    private const int _idLength = 32;

    public static string DirectoryUnder(string dataDirectory) => Path.Combine(dataDirectory, "exports");

    public static string NewPath(string exportsDirectory, Guid jobId) =>
        Path.Combine(exportsDirectory, $"{jobId:N}-{Guid.NewGuid():N}.zip");

    /// <summary>Lists attempt files with the job each belongs to. A name of any other shape is not listed.</summary>
    public static IReadOnlyList<(string Path, Guid JobId)> Find(IFileSystem fileSystem, string exportsDirectory) =>
        fileSystem.Directory.Exists(exportsDirectory)
            ? fileSystem.Directory.EnumerateFiles(exportsDirectory, "*.zip")
                .Select(path => (Path: path, JobId: JobIdOf(Path.GetFileName(path))))
                .Where(file => file.JobId.HasValue)
                .Select(file => (file.Path, file.JobId!.Value))
                .ToArray()
            : [];

    public static Guid? JobIdOf(string fileName) =>
        fileName.Length == 2 * _idLength + 5
        && fileName[_idLength] == '-'
        && fileName.EndsWith(".zip", StringComparison.Ordinal)
        && Guid.TryParseExact(fileName.AsSpan(0, _idLength), "N", out var jobId)
        && Guid.TryParseExact(fileName.AsSpan(_idLength + 1, _idLength), "N", out _)
            ? jobId
            : null;
}
