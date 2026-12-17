using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using ErrorOr;
using Microsoft.Extensions.Configuration;
using Romd.Admin.Application.Source.Dat;
using Romd.Application.Common.Configuration;

namespace Romd.Infrastructure.Dats;

/// <summary>Runs the pinned Go/TUF reader with operator configuration, never request-supplied URLs or commands.</summary>
public sealed class SignedDatCatalogClient : ISignedDatCatalogClient
{
    private readonly IConfiguration _configuration;
    private readonly IRomdOptions _options;
    public SignedDatCatalogClient(IConfiguration configuration, IRomdOptions options)
    {
        _configuration = configuration;
        _options = options;
    }
    public bool Enabled => _configuration.GetValue<bool>("DatSubscriptions:Enabled");

    public Task<ErrorOr<byte[]>> FetchAsync(string catalogId, string systemId, string expectedName, CancellationToken ct) =>
        ReadAsync("candidate", ["--catalog", catalogId, "--name", expectedName],
            (path, token) => ReadCandidateAsync(path, catalogId, systemId, expectedName, token), Failure(), ct);

    public Task<ErrorOr<IReadOnlyList<PublishedDatCatalog>>> DiscoverAsync(CancellationToken ct) =>
        ReadAsync("catalogs", [], ReadCatalogsAsync, Failure(), ct);

    private async Task<ErrorOr<T>> ReadAsync<T>(string command, string[] arguments,
        Func<string, CancellationToken, Task<ErrorOr<T>>> read, Error failure, CancellationToken ct)
    {
        if (!Enabled)
            return failure;
        var executable = _configuration["DatSubscriptions:ReaderPath"];
        var root = _configuration["DatSubscriptions:RootPath"];
        var site = _configuration["DatSubscriptions:Site"];
        var bundle = _configuration["DatSubscriptions:BundlePath"];
        if (string.IsNullOrWhiteSpace(executable) || string.IsNullOrWhiteSpace(root)
            || string.IsNullOrWhiteSpace(site) == string.IsNullOrWhiteSpace(bundle))
            return failure;
        string? attempt = null;
        try
        {
            // Separate caches when trust or publisher changes; a working cache is never reset on failure.
            var rootHash = Convert.ToHexString(SHA256.HashData(await File.ReadAllBytesAsync(root, ct)));
            var identity = Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(rootHash + "\n" + site + "\n" + bundle)));
            var directory = Path.Combine(_options.DataDirectory, "dat-subscriptions", identity);
            Directory.CreateDirectory(directory);
            // OS-owned lock survives process failure; keep the inode for the next owner.
            using var gate = TryOpenReaderGate(Path.Combine(directory, "reader.lock"));
            if (gate is null)
                return DatEnrollmentErrors.Busy();
            attempt = Path.Combine(directory, "candidate-" + Guid.NewGuid().ToString("N"));
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
            deadline.CancelAfter(TimeSpan.FromMinutes(2));
            var start = new ProcessStartInfo(executable) { UseShellExecute = false, RedirectStandardError = true, RedirectStandardOutput = true };
            foreach (var arg in new[] { command, "--root", root, "--cache", Path.Combine(directory, "cache"),
                "--out", attempt, string.IsNullOrWhiteSpace(bundle) ? "--site" : "--bundle",
                string.IsNullOrWhiteSpace(bundle) ? site! : bundle! }.Concat(arguments))
                start.ArgumentList.Add(arg);
            try
            {
                bool succeeded = OperatingSystem.IsLinux()
                    ? await LinuxCatalogReader.RunAsync(start, deadline.Token)
                    : await RunManagedAsync(start, deadline.Token);
                if (!succeeded)
                    return failure;
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested && deadline.IsCancellationRequested)
            {
                return failure;
            }
            return await read(attempt, ct);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception
            or JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            return failure;
        }
        finally
        {
            // Cleanup must not replace a successful read or mask cancellation.
            try
            { if (attempt is not null && Directory.Exists(attempt)) Directory.Delete(attempt, recursive: true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    private static async Task<bool> RunManagedAsync(ProcessStartInfo start, CancellationToken ct)
    {
        using var process = Process.Start(start);
        if (process is null)
            return false;
        // Discard diagnostics without retaining unbounded output or reflecting paths into the UI.
        var stderr = process.StandardError.BaseStream.CopyToAsync(Stream.Null, ct);
        var stdout = process.StandardOutput.BaseStream.CopyToAsync(Stream.Null, ct);
        try
        {
            await process.WaitForExitAsync(ct);
            await Task.WhenAll(stderr, stdout);
            return process.ExitCode == 0;
        }
        catch (OperationCanceledException)
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);
            await process.WaitForExitAsync(CancellationToken.None);
            throw;
        }
    }

    private static FileStream? TryOpenReaderGate(string path)
    {
        try
        {
            return new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        }
        // Windows sharing/lock violations and Unix EWOULDBLOCK.
        catch (IOException error) when ((error.HResult & 0xffff) is 32 or 33 ||
            (OperatingSystem.IsLinux() && error.HResult == 11) ||
            (OperatingSystem.IsMacOS() && error.HResult == 35))
        {
            return null;
        }
    }

    private static async Task<ErrorOr<byte[]>> ReadCandidateAsync(string directory, string catalogId, string systemId, string expectedName, CancellationToken ct)
    {
        var infoPath = Path.Combine(directory, "candidate.json");
        var datPath = Path.Combine(directory, "candidate.dat");
        if (new FileInfo(infoPath).Length > 16384 || new FileInfo(datPath).Length > DatReplacementReview.MaximumBytes)
            return Failure();
        using var info = JsonDocument.Parse(await File.ReadAllBytesAsync(infoPath, ct));
        var bytes = await File.ReadAllBytesAsync(datPath, ct);
        var metadata = info.RootElement;
        if (metadata.GetProperty("catalogId").GetString() != catalogId
            || metadata.GetProperty("name").GetString() != expectedName
            || !metadata.TryGetProperty("systemId", out var system) || system.GetString() != systemId
            || metadata.GetProperty("bytes").GetInt32() != bytes.Length
            || metadata.GetProperty("publicationVersion").GetInt64() < 1
            || metadata.GetProperty("sha256").GetString() != Convert.ToHexStringLower(SHA256.HashData(bytes)))
            return Failure();
        return bytes;
    }

    private static async Task<ErrorOr<IReadOnlyList<PublishedDatCatalog>>> ReadCatalogsAsync(string directory, CancellationToken ct)
    {
        if (new FileInfo(Path.Combine(directory, "catalog.json")).Length > 4 << 20)
            return Failure();
        using var index = JsonDocument.Parse(await File.ReadAllBytesAsync(Path.Combine(directory, "catalog.json"), ct));
        return SignedDatCatalogIndex.Read(index.RootElement).ToArray();
    }

    private static Error Failure() => Error.Failure("DatSubscription.CheckFailed",
        "The signed catalog could not be verified or downloaded. Your current catalog is unchanged. Try checking again.");
}
