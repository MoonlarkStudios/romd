using System.IO.Abstractions;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Configuration;
using NSubstitute;
using Romd.Admin.Application.Source.Dat;
using Romd.Application.Common.Configuration;
using Romd.Infrastructure.Dats;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Tests.Storage;
using Romd.Media.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Subscriptions;

public sealed class SignedDatCatalogClientTests : IDisposable
{
    private const string Site = "https://example.invalid";
    private readonly string workspace = Directory.CreateTempSubdirectory("romd-signed-reader-test-").FullName;

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Read_ExclusiveReaderLock_ReturnsTransientBusy(bool discover)
    {
        var (client, lockPath) = CreateClient();
        using var lease = new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

        var error = discover
            ? (await client.DiscoverAsync(default)).FirstError
            : (await client.FetchAsync("redump/psx/discs", "psx", "Sony - PlayStation", default)).FirstError;

        error.ShouldBe(DatEnrollmentErrors.Busy());
    }

    [Fact]
    public async Task Read_ReaderLockPathIsDirectory_ReturnsVerificationFailure()
    {
        var (client, lockPath) = CreateClient();
        Directory.CreateDirectory(lockPath);

        var result = await client.DiscoverAsync(default);

        result.FirstError.Code.ShouldBe("DatSubscription.CheckFailed");
    }

    [Fact]
    public async Task DiscoverAsync_LinuxReader_PreservesNativeMediaWaitOwnership()
    {
        if (!OperatingSystem.IsLinux())
            return;
        // The test runner itself uses Process.Start. Check signal disposition in a fresh
        // process so this also catches installation of the PID 1 reaper on ordinary CI hosts.
        if (!NativeLeaseProcessFixture.IsChild)
        {
            using var fixture = new NativeLeaseProcessFixture();
            await fixture.RunAsync(nameof(DiscoverAsync_LinuxReader_PreservesNativeMediaWaitOwnership));
            return;
        }

        var (client, _) = CreateClient();
        WriteReader("""
            test "$1" = catalogs && test "$6" = --out || exit 1
            mkdir "$7"
            printf '%s' '{"definitions":{"catalogs":{}},"downloads":{},"snapshot":{"catalogs":{}}}' > "$7/catalog.json"
            """);
        var options = Substitute.For<IRomdOptions>();
        options.DataDirectory.Returns(workspace);
        var limits = new MediaProcessingOptions { MaxConcurrent = 1, AdmissionTimeoutSeconds = 1 };
        var runtime = new MediaProcessingRuntime(options, limits);
        var supervisor = new MediaWorkerSupervisor(limits, runtime);
        using var verifier = new RvzVerifier(limits, supervisor, runtime);
        var files = new LocalTempFileFactory(options, new FileSystem());
        var disc = new SyntheticRvzBuilder(0x100000, 0x20000).Build();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        (await supervisor.HandshakeAsync(deadline.Token)).IsSuccess.ShouldBeTrue();
        CatchesChildExit().ShouldBeFalse("the isolated worker must start without a competing reaper");

        var discovery = await client.DiscoverAsync(deadline.Token);

        discovery.IsError.ShouldBeFalse();
        CatchesChildExit().ShouldBeFalse("a managed SIGCHLD handler can reap native media children under PID 1");
        for (int i = 0; i < 2; i++)
        {
            await using var input = new MemoryStream(disc.File);
            await using var staged = await files.CreateAsync(input, deadline.Token);
            var inspection = await verifier.VerifyAsync(staged, deadline.Token);
            inspection.IsError.ShouldBeFalse(inspection.IsError ? inspection.FirstError.Code : null);
            inspection.Value.Verification.ContentSize.ShouldBe(disc.ExpectedDisc.Length);
        }
        Directory.GetFiles(workspace, "run-*.json", SearchOption.AllDirectories).ShouldBeEmpty();
        Directory.GetFiles(workspace, "*.quarantine", SearchOption.AllDirectories).ShouldBeEmpty();

        static bool CatchesChildExit()
        {
            // Linux x64/arm64 SIGCHLD is signal 17. SigCgt uses bit (signal - 1).
            string line = File.ReadLines("/proc/self/status").Single(line => line.StartsWith("SigCgt:", StringComparison.Ordinal));
            return (Convert.ToUInt64(line["SigCgt:".Length..].Trim(), 16) & (1UL << 16)) != 0;
        }
    }

    [Theory]
    [InlineData(0)]
    [InlineData(7)]
    public async Task FetchAsync_LinuxReader_AcceptsValidOutputOnlyOnSuccess(int exitCode)
    {
        if (!OperatingSystem.IsLinux())
            return;
        var (client, _) = CreateClient();
        const string name = "Pokémon & friends' $(false)";
        string hash = Convert.ToHexStringLower(SHA256.HashData("test"u8));
        WriteReader($$"""
            mkdir "$7"
            printf 'test' > "$7/candidate.dat"
            printf '{"catalogId":"%s","systemId":"gc","name":"%s","bytes":4,"publicationVersion":1,"sha256":"{{hash}}"}' \
                "${11}" "${13}" > "$7/candidate.json"
            head -c 262144 /dev/zero
            head -c 262144 /dev/zero >&2
            exit {{exitCode}}
            """);

        var result = await client.FetchAsync("redump/gc/discs", "gc", name, default);

        if (exitCode == 0)
            result.Value.ShouldBe("test"u8.ToArray());
        else
            result.FirstError.Code.ShouldBe("DatSubscription.CheckFailed");
        Directory.GetDirectories(workspace, "candidate-*", SearchOption.AllDirectories).ShouldBeEmpty();
    }

    [Fact]
    public async Task DiscoverAsync_CanceledLinuxReader_ReapsBeforeReleasingGate()
    {
        if (!OperatingSystem.IsLinux())
            return;
        var (client, lockPath) = CreateClient();
        WriteReader("""
            echo $$ > "$3.pid.tmp"
            mv "$3.pid.tmp" "$3.pid"
            exec sleep 60
            """);
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var reading = client.DiscoverAsync(cancellation.Token);
        string marker = Path.Combine(workspace, "root.json.pid");
        int pid;
        try
        {
            while (!File.Exists(marker) && !reading.IsCompleted)
                await Task.Delay(10, cancellation.Token);
            pid = int.Parse(File.ReadAllText(marker));
            MediaProcessIdentity.Read(pid).ShouldNotBeNull().GroupId.ShouldBe(pid);

            var competing = await client.DiscoverAsync(cancellation.Token);
            competing.FirstError.ShouldBe(DatEnrollmentErrors.Busy());
        }
        finally
        {
            cancellation.Cancel();
            await Should.ThrowAsync<OperationCanceledException>(async () => await reading);
        }

        MediaProcessIdentity.Observe(pid).Presence.ShouldBe(MediaProcessPresence.Gone);
        using var lease = new FileStream(lockPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
    }

    [System.Runtime.Versioning.SupportedOSPlatform("linux")]
    private void WriteReader(string script)
    {
        string path = Path.Combine(workspace, "reader");
        File.WriteAllText(path, "#!/bin/sh\nset -eu\n" + script + "\n");
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    private (SignedDatCatalogClient Client, string LockPath) CreateClient()
    {
        string root = Path.Combine(workspace, "root.json");
        File.WriteAllText(root, "{}");
        string rootHash = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(root)));
        string identity = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(rootHash + "\n" + Site + "\n")));
        string cache = Path.Combine(workspace, "dat-subscriptions", identity);
        Directory.CreateDirectory(cache);
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["DatSubscriptions:Enabled"] = "true",
            ["DatSubscriptions:ReaderPath"] = Path.Combine(workspace, "reader"),
            ["DatSubscriptions:RootPath"] = root,
            ["DatSubscriptions:Site"] = Site
        }).Build();
        var options = Substitute.For<IRomdOptions>();
        options.DataDirectory.Returns(workspace);
        return (new SignedDatCatalogClient(configuration, options), Path.Combine(cache, "reader.lock"));
    }

    public void Dispose() => Directory.Delete(workspace, recursive: true);
}
