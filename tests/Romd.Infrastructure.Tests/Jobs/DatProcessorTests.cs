using ErrorOr;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using Polly.Registry;
using Romd.Admin.Application.Source.Dat;
using Romd.Admin.Application.Source.Dat.Commands.IngestDat;
using Romd.Application.Common.Cqrs;
using Romd.Domain.Source.Dat;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Jobs.Processors;
using Romd.Infrastructure.Resilience;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed class DatProcessorTests : IDisposable
{
    private static readonly byte[] Catalog = "<?xml version=\"1.0\"?><datafile></datafile>"u8.ToArray();
    private readonly string _root = Directory.CreateTempSubdirectory("romd-dat-processor-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    [Theory]
    [InlineData("unchanged", null)]
    [InlineData("before-open", "changed after it was staged")]
    [InlineData("while-read", "changed while it was being read")]
    public async Task ProcessAsync_SourceReadInPlace_ReadsThroughTheFence(string change, string? expectedError)
    {
        string path = Path.Combine(_root, "catalog.dat");
        await File.WriteAllBytesAsync(path, Catalog);
        var fence = new SourceFileFence(_root, SourceFileIdentity.Of(path));
        byte[]? read = null;
        var handler = Substitute.For<ICommandHandler<IngestDatCommand, DatIngestResult>>();
        handler.HandleAsync(Arg.Any<IngestDatCommand>(), Arg.Any<CancellationToken>()).Returns(async call =>
        {
            var stream = call.Arg<IngestDatCommand>().FileStream;
            byte[] prefix = new byte[2];
            await stream.ReadExactlyAsync(prefix);
            if (change == "while-read")
                await AppendAsync(path);
            using var rest = new MemoryStream();
            await stream.CopyToAsync(rest);
            read = [.. prefix, .. rest.ToArray()];
            return (ErrorOr<DatIngestResult>)new DatIngestResult
            {
                DatFile = DatFile.CreateNew("Fixture", "Fixture", DatType.NoIntro, "catalog.dat", 1, DateTimeOffset.UtcNow),
                Warnings = []
            };
        });
        var services = new ServiceCollection();
        services.AddSingleton(handler);
        services.AddResiliencePolicies();
        await using var provider = services.BuildServiceProvider();
        var processor = new DatProcessor(provider, provider.GetRequiredService<ResiliencePipelineProvider<string>>(),
            NullLogger<DatProcessor>.Instance);
        if (change == "before-open")
            await AppendAsync(path);

        var result = await processor.ProcessAsync(path, platformId: null, CancellationToken.None, source: fence);

        if (expectedError is null)
        {
            result.Success.ShouldBeTrue();
            read.ShouldBe(Catalog);
        }
        else
        {
            result.Success.ShouldBeFalse();
            result.Error.ShouldNotBeNull().ShouldContain(expectedError);
        }
        await handler.Received(change == "before-open" ? 0 : 1)
            .HandleAsync(Arg.Any<IngestDatCommand>(), Arg.Any<CancellationToken>());
    }

    private static async Task AppendAsync(string path)
    {
        await using var append = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
        await append.WriteAsync("<!-- -->"u8.ToArray());
    }
}
