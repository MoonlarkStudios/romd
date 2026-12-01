using Romd.Admin.Application.Ingestion.Import;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.Ingestion;

public sealed class ImportSourceIndexValueTests
{
    private static readonly DateTime LastWrite = new(2026, 11, 30, 8, 15, 0, DateTimeKind.Utc);

    [Theory]
    [InlineData("/imports/snes/Game.sfc", "/imports/snes/./Game.sfc")]
    [InlineData("/imports/snes/Game.sfc", "/imports/gba/../snes/Game.sfc")]
    [InlineData("/imports/snes/Game.sfc", "/imports//snes/Game.sfc")]
    public void Of_SameFileSpelledAnotherWay_SharesOneKey(string path, string spelling) =>
        ImportSourcePathKey.Of(spelling).ShouldBe(ImportSourcePathKey.Of(path));

    [Theory]
    [InlineData("/imports/snes/Game.sfc", "/imports/snes/game.sfc")]
    [InlineData("/imports/snes/Game.sfc", "/imports/snes/Game.sfc ")]
    [InlineData("/imports/snes/Pokémon.sfc", "/imports/snes/Pokémon.sfc")]
    [InlineData("/imports/snes/Game.sfc", "/imports/snes/Game.sfc/member.sfc")]
    [InlineData("/imports/a/b.sfc", "/imports/a b.sfc")]
    public void Of_DifferentFileNames_NeverShareAKey(string path, string other) =>
        ImportSourcePathKey.Of(other).ShouldNotBe(ImportSourcePathKey.Of(path));

    [Fact]
    public void Of_VeryLongPath_IsStillThirtyTwoBytes()
    {
        string path = "/imports/" + string.Join('/', Enumerable.Repeat(new string('d', 255), 15)) + "/Game.sfc";

        ImportSourcePathKey.Of(path).Value.AsSpan().Length.ShouldBe(32);
    }

    [Theory]
    [InlineData("imports/snes/Game.sfc")]
    [InlineData("Game.sfc")]
    [InlineData("")]
    public void Of_RelativePath_IsRejected(string path) =>
        Should.Throw<ArgumentException>(() => ImportSourcePathKey.Of(path));

    [Fact]
    public void From_EveryPartReported_KeepsThemExactly() =>
        ImportSourceFingerprint.From(4096, LastWrite, ulong.MaxValue, 1_796_026_500_123_456_789)
            .ShouldBe(new ImportSourceFingerprint(4096, LastWrite, ulong.MaxValue, 1_796_026_500_123_456_789));

    [Theory]
    [InlineData(null, 1L)]
    [InlineData(1UL, null)]
    [InlineData(null, null)]
    public void From_InodeOrChangeTimeNotReported_HasNoFingerprint(ulong? inode, long? changeTimeNanoseconds) =>
        ImportSourceFingerprint.From(4096, LastWrite, inode, changeTimeNanoseconds).ShouldBeNull();
}
