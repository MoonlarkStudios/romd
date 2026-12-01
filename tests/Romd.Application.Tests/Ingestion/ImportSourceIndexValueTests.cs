using Romd.Admin.Application.Ingestion.Import;
using Shouldly;
using Xunit;

namespace Romd.Application.Tests.Ingestion;

public sealed class ImportSourceIndexValueTests
{
    private static readonly DateTime LastWrite = new(2026, 11, 30, 8, 15, 0, DateTimeKind.Utc);

    [Theory]
    [InlineData("/imports/snes/./Game.sfc")]
    [InlineData("/imports/gba/../snes/Game.sfc")]
    [InlineData("/imports//snes/Game.sfc")]
    public void Of_PathNotInItsFullForm_IsRejected(string spelling) =>
        Should.Throw<ArgumentException>(() => ImportSourcePathKey.Of(spelling));

    [Fact]
    public void Of_NameWithAnUnpairedSurrogate_IsRejectedInsteadOfSharingAKeyWithAnotherName()
    {
        Should.Throw<ArgumentException>(() => ImportSourcePathKey.Of("/imports/snes/Game\uD800.sfc"));
        Should.Throw<ArgumentException>(() => ImportSourcePathKey.Of("/imports/snes/Game\uDFFF.sfc"));
        ImportSourcePathKey.Of("/imports/snes/Game�.sfc").Value.AsSpan().Length.ShouldBe(32);
    }

    [Theory]
    [InlineData("/imports/snes/Game.sfc", "/imports/snes/game.sfc")]
    [InlineData("/imports/snes/Game.sfc", "/imports/snes/Game.sfc ")]
    [InlineData("/imports/snes/Pok\u00E9mon.sfc", "/imports/snes/Poke\u0301mon.sfc")]
    [InlineData("/imports/snes/Game.sfc", "/imports/snes/Game.sfc/member.sfc")]
    [InlineData("/imports/a/b.sfc", "/imports/a b.sfc")]
    public void Of_DifferentFileNames_NeverShareAKey(string path, string other) =>
        ImportSourcePathKey.Of(other).ShouldNotBe(ImportSourcePathKey.Of(path));

    [Fact]
    public void Of_VeryLongPath_IsStillThirtyTwoBytes()
    {
        string path = "/imports/" + string.Join('/', Enumerable.Repeat(new string('d', 255), 15)) + "/Game.sfc";

        ImportSourcePathKey.Of(path).Value.AsSpan().Length.ShouldBe(32);
        ImportSourcePathKey.Of(path).ShouldBe(ImportSourcePathKey.Of(path));
    }

    [Theory]
    [InlineData("imports/snes/Game.sfc")]
    [InlineData("Game.sfc")]
    [InlineData("")]
    public void Of_RelativePath_IsRejected(string path) =>
        Should.Throw<ArgumentException>(() => ImportSourcePathKey.Of(path));

    [Fact]
    public void From_EveryPartReportedOnAFilesystemThatKeepsInodes_KeepsThemExactly()
    {
        var fingerprint = ImportSourceFingerprint.From(
                4096, LastWrite, ulong.MaxValue - 1, ulong.MaxValue, 1_796_026_500_123_456_789, inodesAreStable: true)
            .ShouldNotBeNull();

        (fingerprint.SizeBytes, fingerprint.LastWriteTimeUtc, fingerprint.Device, fingerprint.Inode, fingerprint.ChangeTimeNanoseconds)
            .ShouldBe((4096, LastWrite, ulong.MaxValue - 1, ulong.MaxValue, 1_796_026_500_123_456_789));
        fingerprint.ShouldBe(ImportSourceFingerprint.From(
            4096, LastWrite, ulong.MaxValue - 1, ulong.MaxValue, 1_796_026_500_123_456_789, inodesAreStable: true));
    }

    [Theory]
    [InlineData(null, 1UL, 1L)]
    [InlineData(1UL, null, 1L)]
    [InlineData(1UL, 1UL, null)]
    [InlineData(null, null, null)]
    public void From_DeviceInodeOrChangeTimeNotReported_HasNoFingerprint(ulong? device, ulong? inode, long? changeTimeNanoseconds) =>
        ImportSourceFingerprint.From(4096, LastWrite, device, inode, changeTimeNanoseconds, inodesAreStable: true).ShouldBeNull();

    [Fact]
    public void From_FilesystemThatDoesNotKeepInodes_HasNoFingerprintThoughEveryPartIsReported() =>
        ImportSourceFingerprint.From(4096, LastWrite, 17, 9001, 1_796_026_500_123_456_789, inodesAreStable: false).ShouldBeNull();

    [Theory]
    [InlineData(DateTimeKind.Local)]
    [InlineData(DateTimeKind.Unspecified)]
    public void From_ModificationTimeNotInUtc_IsRejected(DateTimeKind kind) =>
        Should.Throw<ArgumentException>(() => ImportSourceFingerprint.From(
            4096, DateTime.SpecifyKind(LastWrite, kind), 17, 9001, 1_796_026_500_123_456_789, inodesAreStable: true));

    [Fact]
    public void Fingerprint_HasNoPublicConstructor() =>
        typeof(ImportSourceFingerprint).GetConstructors().ShouldBeEmpty();

    [Fact]
    public void LooseFile_IsItsOwnOnlyMemberWithAnEmptyPath() =>
        ImportSourceMember.LooseFile(7).ShouldBe(new ImportSourceMember("", 7));
}
