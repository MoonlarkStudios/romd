using System.Buffers.Binary;
using Romd.Media.Inspection;
using Romd.Media.PlayStation;
using Romd.Media.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Media.Tests.Inspection;

public sealed class MediaLayoutPrescreenTests
{
    private const long Limit = 16L << 20;
    private const int Sector = 2048;

    public enum Signal { None, WiiMagic, GameCubeMagic, PrimaryDescriptor, TerminatorDescriptor, DescriptorVersion2, MisspelledDescriptor }

    public static TheoryData<long, Signal> BoundaryInputs()
    {
        long[] lengths = [0, 1, 0x1B, 0x1C, 0x1F, 0x20, 0x21, 0x7FFF, 0x8000, 0x8006, 0x8007, 17 * Sector - 1, 17 * Sector,
            17 * Sector + 1, 18 * Sector, 18 * Sector + 3, 64 * Sector, 1 << 20, (1 << 20) + 512];
        var data = new TheoryData<long, Signal>();
        foreach (long length in lengths)
            foreach (var signal in Enum.GetValues<Signal>())
                data.Add(length, signal);
        return data;
    }

    [Theory]
    [MemberData(nameof(BoundaryInputs))]
    public async Task ExcludesLayout_GeneratedBoundaryInput_NeverExcludesWhatSupervisedProbesCanObserve(long length, Signal signal)
    {
        byte[] bytes = Generate(length, signal);
        bool planted = signal switch
        {
            Signal.WiiMagic => length >= 0x1C,
            Signal.GameCubeMagic => length >= 0x20,
            Signal.PrimaryDescriptor or Signal.TerminatorDescriptor => length >= 0x8007,
            _ => false,
        };

        bool excluded = Prescreen(bytes);
        var outcome = await InspectAsync(bytes);

        excluded.ShouldBe(!planted);
        if (excluded)
            ShouldObserveNoLayout(outcome, bytes);
    }

    [Theory]
    [InlineData("gamecube")]
    [InlineData("wii")]
    [InlineData("ps2")]
    [InlineData("psp")]
    public async Task ExcludesLayout_ObservableLayoutWithSignalRemoved_ExcludesOnlyWhenProbesObserveNoLayout(string layout)
    {
        byte[] bytes = layout switch
        {
            "gamecube" => SyntheticNintendoIso.GameCube(),
            "wii" => SyntheticNintendoIso.Wii(0),
            "ps2" => SyntheticPs2Iso.Create(),
            _ => SyntheticPspUmd.Image(),
        };

        Prescreen(bytes).ShouldBeFalse();
        ObservesLayout(await InspectAsync(bytes)).ShouldBeTrue();

        int signal = layout switch { "gamecube" => 0x1C, "wii" => 0x18, _ => 0x8001 };
        bytes.AsSpan(signal, 4).Clear();

        Prescreen(bytes).ShouldBeTrue();
        ShouldObserveNoLayout(await InspectAsync(bytes), bytes);
    }

    [Theory]
    [InlineData(0, 0, 0)]
    [InlineData(0x1F, 0x1F, 0)]
    [InlineData(0x20, 0x20, 0)]
    [InlineData(0x8000, 0x20, 0)]
    [InlineData(0x8003, 0x20, 3)]
    [InlineData(0x8007, 0x20, 7)]
    [InlineData(1L << 40, 0x20, 7)]
    public void PrefixAndDescriptorBytesFor_Length_ReadAtMostThirtyNineBytesThatExist(long length, int prefix, int descriptor)
    {
        MediaLayoutPrescreen.PrefixBytesFor(length).ShouldBe(prefix);
        MediaLayoutPrescreen.DescriptorBytesFor(length).ShouldBe(descriptor);
    }

    [Theory]
    [InlineData(-1, 0, 0)]
    [InlineData(0x20, 0x1F, 0)]
    [InlineData(0x21, 0x21, 0)]
    [InlineData(0x8007, 0x20, 0)]
    [InlineData(0x8007, 0x20, 6)]
    [InlineData(0x8000, 0x20, 1)]
    public void ExcludesLayout_IncompleteOrExcessBytes_Throws(long length, int prefix, int descriptor) =>
        Should.Throw<ArgumentException>(() => MediaLayoutPrescreen.ExcludesLayout(length, new byte[prefix], new byte[descriptor]));

    private static byte[] Generate(long length, Signal signal)
    {
        byte[] bytes = new byte[length];
        new Random(unchecked((int)length)).NextBytes(bytes);
        // Clear both signal positions so random filler cannot plant a signal the case does not name.
        Plant(bytes, 0x18, new byte[8]);
        Plant(bytes, MediaLayoutPrescreen.DescriptorOffset, new byte[MediaLayoutPrescreen.DescriptorBytes]);
        (long Offset, byte[] Value)? planted = signal switch
        {
            Signal.WiiMagic => (0x18, Magic(0x5D1C9EA3)),
            Signal.GameCubeMagic => (0x1C, Magic(0xC2339F3D)),
            Signal.PrimaryDescriptor => (MediaLayoutPrescreen.DescriptorOffset, [1, .. "CD001"u8, 1]),
            Signal.TerminatorDescriptor => (MediaLayoutPrescreen.DescriptorOffset, [0xFF, .. "CD001"u8, 1]),
            Signal.DescriptorVersion2 => (MediaLayoutPrescreen.DescriptorOffset, [1, .. "CD001"u8, 2]),
            Signal.MisspelledDescriptor => (MediaLayoutPrescreen.DescriptorOffset, [1, .. "CD002"u8, 1]),
            _ => null,
        };
        if (planted is { } signalBytes)
            Plant(bytes, signalBytes.Offset, signalBytes.Value);
        return bytes;
    }

    private static byte[] Magic(uint value)
    {
        byte[] magic = new byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(magic, value);
        return magic;
    }

    private static void Plant(byte[] bytes, long offset, byte[] value)
    {
        if (offset < bytes.LongLength)
            value.AsSpan(0, (int)Math.Min(value.Length, bytes.LongLength - offset)).CopyTo(bytes.AsSpan((int)offset));
    }

    private static bool Prescreen(byte[] bytes)
    {
        long length = bytes.LongLength;
        return MediaLayoutPrescreen.ExcludesLayout(length, bytes.AsSpan(0, MediaLayoutPrescreen.PrefixBytesFor(length)),
            bytes.AsSpan((int)Math.Min(length, MediaLayoutPrescreen.DescriptorOffset), MediaLayoutPrescreen.DescriptorBytesFor(length)));
    }

    private static async Task<MediaInspectionOutcome> InspectAsync(byte[] bytes)
    {
        string path = Path.GetTempFileName();
        try
        {
            await File.WriteAllBytesAsync(path, bytes);
            return await MediaInspectionService.InspectIsoAsync(path, Limit, Limit, CancellationToken.None);
        }
        finally { File.Delete(path); }
    }

    private static bool ObservesLayout(MediaInspectionOutcome outcome) =>
        outcome.Inspection is { } measured && (measured.DiscKind is not null || measured.NintendoLayout is not null || measured.Psp is not null) ||
        outcome.IsoInspection?.Layout is not null || outcome.Ps2Inspection?.Facts is not null;

    private static void ShouldObserveNoLayout(MediaInspectionOutcome outcome, byte[] bytes)
    {
        outcome.Status.ShouldBe(MediaWorkerStatus.Inspected);
        var measured = outcome.Inspection.ShouldNotBeNull();
        measured.LogicalPrefix.ShouldBe(Convert.ToHexStringLower(bytes.AsSpan(0, MediaLayoutPrescreen.PrefixBytesFor(bytes.LongLength))));
        ObservesLayout(outcome).ShouldBeFalse();
        outcome.Ps2Inspection.ShouldNotBeNull().Status.ShouldNotBe(Ps2DvdIdentificationStatus.Identified);
    }
}
