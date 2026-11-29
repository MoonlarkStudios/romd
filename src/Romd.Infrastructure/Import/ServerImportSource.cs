using System.IO.Abstractions;
using ErrorOr;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Application.Common.Configuration;
using Romd.Domain.Jobs;

namespace Romd.Infrastructure.Import;

public sealed class ServerImportSource(
    IRomdOptions options, IPathValidator validator, IFileSystem fileSystem, ImportEntryBudgetCheck entryBudget) : IServerImportSource
{
    private static readonly TimeSpan _settleTime = TimeSpan.FromSeconds(60);
    private static readonly HashSet<string> _temporaryExtensions =
        new(StringComparer.OrdinalIgnoreCase) { ".part", ".partial", ".tmp", ".download", ".crdownload" };

    public ErrorOr<ServerImportScan> Scan(string directory, DateTimeOffset now, CancellationToken ct)
    {
        var allowed = validator.ValidateImportRoot(directory);
        if (allowed.IsError)
            return allowed.Errors;

        var enumeration = new ImportSourceEnumerator(validator).Enumerate(directory, ImportPreflight.MaxFileCount, ct,
            include: path => !Path.GetFileName(path).StartsWith('.'));
        if (enumeration.IsError)
            return enumeration.Errors;

        var (observed, skipped) = enumeration.Value;
        var ready = new List<ServerImportFile>(observed.Count);
        int waiting = 0;
        string? warning = skipped.Count == 0 ? null : skipped[0].Reason;
        var matureAt = now.UtcDateTime - _settleTime;
        foreach (var file in observed)
        {
            ct.ThrowIfCancellationRequested();
            if (file.RelativePath.Length > JobItem.MaxFileNameLength)
            {
                warning ??= $"The path for '{file.RelativePath}' is too long to import.";
                continue;
            }

            if (_temporaryExtensions.Contains(Path.GetExtension(file.RelativePath)) ||
                file.SizeBytes == 0 || file.LastWriteTimeUtc > matureAt)
            {
                waiting++;
                continue;
            }

            ready.Add(new ServerImportFile(file.RelativePath, file.SizeBytes, file.LastWriteTimeUtc));
        }

        return new ServerImportScan(ready, waiting, warning);
    }

    public ErrorOr<IReadOnlyList<ServerImportRetryFile>> ObserveRetry(
        string directory, ServerImportSelection selection, DateTimeOffset now, CancellationToken ct)
    {
        var allowed = validator.ValidateImportRoot(directory);
        if (allowed.IsError)
            return allowed.Errors;

        string root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory));
        var result = new List<ServerImportRetryFile>(selection.Files.Count);
        foreach (var original in selection.Files)
        {
            ct.ThrowIfCancellationRequested();
            string? path = PathImportFiles.ResolveSelectionPath(root, original.RelativePath);
            if (path is null)
                return Error.Validation("Import.InvalidSelection", "A saved import file is outside the configured folder.");
            result.Add(ObserveFile(original, path, now.UtcDateTime - _settleTime));
        }
        return result;
    }

    private ServerImportRetryFile ObserveFile(ServerImportFile original, string path, DateTime matureAt)
    {
        try
        {
            var validation = validator.ValidateImportFile(path);
            if (validation.IsError)
            {
                var state = validation.FirstError.Type == ErrorType.NotFound
                    ? Directory.Exists(path) ? ServerImportRetryFileState.Changed : ServerImportRetryFileState.Missing
                    : ServerImportRetryFileState.Unavailable;
                return new(original.RelativePath, state);
            }

            var info = new FileInfo(path);
            var current = new ServerImportFile(original.RelativePath, info.Length, info.LastWriteTimeUtc);
            var disposition = current != original
                ? ServerImportRetryFileState.Changed
                : current.LastWriteUtc > matureAt
                    ? ServerImportRetryFileState.Unavailable
                    : ServerImportRetryFileState.Ready;
            return new(original.RelativePath, disposition, current);
        }
        catch (FileNotFoundException)
        {
            return new(original.RelativePath, ServerImportRetryFileState.Missing);
        }
        catch (DirectoryNotFoundException)
        {
            return new(original.RelativePath, ServerImportRetryFileState.Missing);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return new(original.RelativePath, ServerImportRetryFileState.Unavailable);
        }
    }

    public async Task<ServerImportEntryCounts> ReadEntryCountsAsync(
        string directory, IReadOnlyList<ServerImportFile> files, CancellationToken ct)
    {
        // An invalid selection is reported by ValidateCapacity under the acceptance lock.
        var inspected = InspectSelection(directory, files);
        if (inspected.IsError)
            return ServerImportEntryCounts.None;
        var declared = await entryBudget.ReadDeclaredEntriesAsync(inspected.Value.Files, ct);
        return new(files.Zip(inspected.Value.Files).Where(pair => declared.ContainsKey(pair.Second))
            .ToDictionary(pair => pair.First, pair => declared[pair.Second]));
    }

    public ErrorOr<Success> ValidateCapacity(
        string directory, IReadOnlyList<ServerImportFile> files, ServerImportEntryCounts entryCounts)
    {
        var inspected = InspectSelection(directory, files);
        if (inspected.IsError)
            return inspected.Errors;
        var declared = files.Zip(inspected.Value.Files).Where(pair => entryCounts.DeclaredEntries.ContainsKey(pair.First))
            .ToDictionary(pair => pair.Second, pair => entryCounts.DeclaredEntries[pair.First]);
        return entryBudget.Validate(inspected.Value.Files, declared);
    }

    // Selection inspection keeps the saved order, which pairs each file with its import file.
    private ErrorOr<InspectedPathImport> InspectSelection(string directory, IReadOnlyList<ServerImportFile> files) =>
        PathImportFiles.InspectSelection(options.DataDirectory, directory, new ServerImportSelection(files), validator, fileSystem);
}
