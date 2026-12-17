using System.Security.Cryptography;
using Romd.Media.Nintendo;
using Romd.Media.Rvz;
using Romd.Media.TestSupport;
using Romd.Storage;
using Shouldly;
using Xunit;

namespace Romd.Media.Tests;

public sealed class RvzCodecFamilyTests
{
    // Captured from the separate encoders at 42d0e699c. Keep packing enabled but
    // exclude Zstandard so runtime codec updates cannot change these layout checks.
    [Theory]
    [InlineData(false, "519EA19F1FBC983EA24983BB2A70F8D9D1FD4A072B15764890C976C83DED6F76")]
    [InlineData(true, "5367C44E09CF40BCB95F6E4DA82F4DAFADB77B0C45D58C8754A949FFBBE497ED")]
    public async Task EncodeAsync_PackedGroupsWithoutZstandard_PreservesReferenceArtifact(bool wii, string expectedSha256)
    {
        byte[] original;
        if (wii)
        {
            original = SyntheticWiiIsoBuilder.Create(WiiTicketVectors.Get(1), sectors: 6, poisonHashes: true).Iso;
        }
        else
        {
            original = GameCubeIsoFixture.Create(0x90000 + 13);
            GameCubeIsoFixture.AddPadding(original, 123, 0x26500);
            original[30000] ^= 1; // Split the seeded run with a literal byte.
            Array.Clear(original, 0x40000, 0x20000);
        }
        var options = new RvzEncodeOptions(RvzEncodeCompression.None, 0, 0x20000) { PackJunk = true };
        await using var source = new MemoryContent(original);
        using var output = new MemoryStream();

        var result = wii
            ? await new RvzWiiEncoder().EncodeAsync(source, output, options)
            : await new RvzEncoder().EncodeGameCubeAsync(source, output, options);

        result.ShouldBeOfType<RvzEncodeResult.Success>().PackedGroups.ShouldBeGreaterThan(0);
        Convert.ToHexString(SHA256.HashData(output.ToArray())).ShouldBe(expectedSha256);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task EncodeAsync_EachFamily_PreservesCanonicalBytesAndIndependentDecode(bool wii)
    {
        byte[] original = wii ? SyntheticWiiIsoBuilder.Create(WiiTicketVectors.Get(1), sectors: 5, poisonHashes: true).Iso
            : SyntheticNintendoIso.GameCube();
        var kind = wii ? NintendoDiscKind.Wii : NintendoDiscKind.GameCube;
        var family = RvzCodecFamily.For(kind).ShouldNotBeNull();
        var bound = family.GetOutputBound(original.Length, 8L << 20).ShouldBeOfType<RvzCanonicalOutputBound.Success>();
        await using var source = new MemoryContent(original);
        using var expected = new MemoryStream();
        using var actual = new CountingOutput();
        var direct = wii
            ? await new RvzWiiEncoder().EncodeAsync(source, expected, RvzCanonicalBounds.WiiOptions(8L << 20, bound.MaximumOutputBytes))
            : await new RvzEncoder().EncodeGameCubeAsync(source, expected, RvzCanonicalBounds.GameCubeOptions(8L << 20, bound.MaximumOutputBytes));

        var result = await family.EncodeAsync(source, actual, 8L << 20, bound.MaximumOutputBytes);

        var encoded = result.ShouldBeOfType<RvzEncodeResult.Success>();
        encoded.EncoderBuild.ShouldContain($";runtime:{Environment.Version}/{System.Runtime.InteropServices.RuntimeInformation.RuntimeIdentifier}");
        encoded.EncoderBuild.ShouldBe(direct.ShouldBeOfType<RvzEncodeResult.Success>().EncoderBuild);
        actual.EmptyWrites.ShouldBe(0);
        actual.ToArray().ShouldBe(expected.ToArray());
        await using var decoded = await RvzImage.OpenAsync(new MemoryContent(actual.ToArray()), new(), new MediaBlockCache(0), null);
        decoded.Descriptor.DiscType.ShouldBe(wii ? 2u : 1u);
        decoded.Descriptor.HasWiiPartitions.ShouldBe(wii);
        byte[] restored = new byte[original.Length];
        (await decoded.ReadAtAsync(0, restored)).ShouldBe(restored.Length);
        restored.ShouldBe(original);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void For_EachFamily_RecognizesOnlyItsOwnLayoutAndHeader(bool wii)
    {
        var family = RvzCodecFamily.For(wii ? NintendoDiscKind.Wii : NintendoDiscKind.GameCube).ShouldNotBeNull();
        byte[] own = wii ? SyntheticNintendoIso.Wii(1) : SyntheticNintendoIso.GameCube();
        byte[] other = wii ? SyntheticNintendoIso.GameCube() : SyntheticNintendoIso.Wii(1);
        family.MatchesHeader(own.AsSpan(0, 32)).ShouldBeTrue();
        family.MatchesHeader(other.AsSpan(0, 32)).ShouldBeFalse();
        family.MatchesHeader(own.AsSpan(0, 31)).ShouldBeFalse();
        family.MatchesLayout(wii ? 1 : 0).ShouldBeTrue();
        family.MatchesLayout(wii ? 0 : 1).ShouldBeFalse();
        family.WorkerArgument.ShouldBe(wii ? "wii" : "gamecube");
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(2)]
    [InlineData(int.MaxValue)]
    public void For_UnknownKind_ReturnsNoFamily(int kind) => RvzCodecFamily.For((NintendoDiscKind)kind).ShouldBeNull();

    [Theory]
    [InlineData("gamecube", NintendoDiscKind.GameCube)]
    [InlineData("wii", NintendoDiscKind.Wii)]
    public void ForWorkerArgument_ExactToken_ResolvesItsEncodingFamily(string token, NintendoDiscKind kind) =>
        RvzCodecFamily.ForWorkerArgument(token).ShouldBeSameAs(RvzCodecFamily.For(kind));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("GameCube")]
    [InlineData("Wii")]
    [InlineData("WII")]
    [InlineData("wii ")]
    [InlineData("psp")]
    public void ForWorkerArgument_UnknownOrNonOrdinalToken_ReturnsNoFamily(string? token) =>
        RvzCodecFamily.ForWorkerArgument(token).ShouldBeNull();

    private sealed class CountingOutput : MemoryStream
    {
        public int EmptyWrites { get; private set; }

        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken ct = default)
        {
            if (buffer.IsEmpty)
                EmptyWrites++;
            return base.WriteAsync(buffer, ct);
        }
    }

    private sealed class MemoryContent(byte[] bytes) : IRandomAccessContent
    {
        public long Length => bytes.Length;
        public ContentReadIntegrity Integrity => ContentReadIntegrity.None;
        public ValueTask<int> ReadAtAsync(long offset, Memory<byte> destination, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();
            int count = (int)Math.Min(destination.Length, bytes.Length - offset);
            bytes.AsMemory((int)offset, count).CopyTo(destination);
            return ValueTask.FromResult(count);
        }
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}
