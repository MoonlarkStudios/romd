using System.Collections.Concurrent;
using System.IO.Abstractions;
using System.Text;
using System.Text.Json;
using ErrorOr;
using NSubstitute;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Admin.Application.Storage.Files;
using Romd.Application.Common.Configuration;
using Romd.Application.Common.Content;
using Romd.Domain.Hashing;
using Romd.Domain.Source.Rom;
using Romd.Infrastructure.Storage;
using Romd.Media;
using Romd.Media.Chd;
using Romd.Media.Inspection;
using Romd.Media.TestSupport;
using Romd.PostgreSql.TestSupport;
using Romd.Storage;
using Shouldly;
using Xunit;
using Xunit.Abstractions;

namespace Romd.Infrastructure.Tests.Storage;

/// <summary>Actual staging and supervised codecs over synthetic public fixtures. No private corpus or deployed-image qualification.</summary>
[Collection(NativeMediaCodecWorkloads.Name)]
public sealed partial class MediaReconciliationEncodingTests(ITestOutputHelper testOutput)
{
    [LinuxEncodingTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Encode_OriginalAndRetainedPsp_UsesWholeFileChdPathWithIndependentExactReconstruction(bool modern)
    {
        await using var f = CreateFixture(true, null);
        byte[] original = SyntheticPspUmd.CodecImage(modern);
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        var attempt = f.Attempt("psp-umd", f.Retained(source, await f.InspectAsync(original)));
        attempt.Capture.DiscKind.ShouldBe(RomIsoDiscKind.PlayStationPortableUmd);
        var acquired = await f.Encoding(f.Profile).AcquireAsync(attempt);
        acquired.IsError.ShouldBeFalse();
        MediaReconciliationInput.Logical retained;
        RomLogicalInspection encodedInspection;
        await using (var lease = acquired.Value)
        {
            var result = await lease.EncodeAndVerifyAsync(_ => Task.CompletedTask);
            result.IsError.ShouldBeFalse(result.IsError ? result.FirstError.ToString() : null);
            var encoded = result.Value.ShouldBeOfType<MediaReconciliationEncoded.Whole>();
            encoded.Measurement.Inspection.Layout.ShouldBeOfType<RomPspLayoutFacts>().DiscId.ShouldBe("ULUS12345");
            encoded.SourceInspection.Layout.ShouldBe(encoded.Measurement.Inspection.Layout);
            encoded.Measured.Measurement.Outputs.ShouldHaveSingleItem().Identity.ShouldBe(source.Output.Identity);
            retained = await f.RetainAsync(encoded, "retained.chd", 2, 1);
            encodedInspection = encoded.Measurement.Inspection;
            (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
        }
        // The second attempt extracts the retained CHD once and relies on its retained inspection; the original is unavailable.
        f.Payloads.Remove(1);
        f.Files.ClearReceivedCalls();
        f.Operations.Clear();
        var again = await f.Encoding(f.Profile).AcquireAsync(f.Attempt("psp-umd", f.Retained(retained, encodedInspection)));
        again.IsError.ShouldBeFalse();
        await using var second = again.Value;
        var reencoded = await second.EncodeAndVerifyAsync(_ => Task.CompletedTask);
        reencoded.IsError.ShouldBeFalse(reencoded.IsError ? reencoded.FirstError.ToString() : null);
        var output = reencoded.Value.ShouldBeOfType<MediaReconciliationEncoded.Whole>();
        output.Measured.Measurement.Outputs.ShouldHaveSingleItem().Identity.ShouldBe(source.Output.Identity);
        output.SourceInspection.ShouldBeSameAs(encodedInspection);
        output.Measurement.Inspection.Layout.ShouldBe(encodedInspection.Layout);
        f.Operations.ShouldBe(["extract-dvd", "encode-dvd", "inspect-chd"]);
        second.ProcessTreeStopped.ShouldBeTrue();
        (await second.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
        await f.Files.DidNotReceive().RetrieveByIdAsync(1, Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Encode_OriginalNintendo_InvokesRealEncoderAndIndependentDecoderWhileRetainingPayloadUntilDisposal()
    {
        await using var f = CreateFixture(false, null);
        byte[] original = SyntheticNintendoIso.GameCube();
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        var inspection = await f.InspectAsync(original);
        var attempt = f.Attempt("gamecube-disc", f.Retained(source, inspection));
        var acquired = await f.Encoding(f.Profile).AcquireAsync(attempt);
        acquired.IsError.ShouldBeFalse();
        var lease = acquired.Value;
        int verifications = 0;
        var result = await lease.EncodeAndVerifyAsync(_ => { verifications++; return Task.CompletedTask; });
        result.IsError.ShouldBeFalse(result.IsError ? result.FirstError.ToString() : null);
        lease.ProcessTreeStopped.ShouldBeTrue();
        verifications.ShouldBe(1);
        var output = result.Value.ShouldBeOfType<MediaReconciliationEncoded.Whole>();
        output.Recipe.ShouldBe(attempt.Capture.Identity.Recipe);
        output.EncoderBuild.ShouldBe(attempt.Capture.EncoderBuild);
        output.Measured.Measurement.Decoder.ShouldBe(attempt.Capture.Decoder);
        output.Measured.Measurement.Outputs.Single().Identity.ShouldBe(source.Output.Identity);
        output.SourceInspection.ShouldBeSameAs(inspection);
        output.SourceArtifact.ShouldBe(new TempFileArtifactMeasurement(source.Graph.ArtifactSha256, MediaFactFixtures.Identity(original).Md5,
            MediaFactFixtures.Identity(original).Sha1, source.Graph.ArtifactSize));
        output.Measurement.Inspection.Layout.ShouldBeOfType<RomNintendoLayoutFacts>();
        output.Measurement.Inspection.Prefix.ToArray().ShouldBe(inspection.Prefix.ToArray());
        // The staged source is SHA-256 checked and never inspected again; only the output is decoded.
        f.Operations.ShouldBe(["encode-rvz", "inspect"]);
        source.Graph.Verifications.ShouldHaveSingleItem();
        File.Exists(output.Artifact.Path).ShouldBeTrue();
        await Should.ThrowAsync<InvalidOperationException>(() => lease.EncodeAndVerifyAsync(_ => Task.CompletedTask));
        (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
        File.Exists(output.Artifact.Path).ShouldBeTrue();
        using (await f.Runtime.AcquireAsync())
        { }
        await lease.DisposeAsync();
        File.Exists(output.Artifact.Path).ShouldBeFalse();
        await f.Files.DidNotReceiveWithAnyArgs().StageRawAsync(default!, default);
    }

    [Theory]
    [InlineData("encoder")]
    [InlineData("limits")]
    [InlineData("recipe")]
    public async Task Acquire_ChangedCapturedExecutionContext_RefusesBeforeProcessingAndPayloadAccess(string change)
    {
        await using var f = CreateFixture(false, null);
        var source = f.Original(SyntheticNintendoIso.GameCube(), "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        var planned = f.Attempt("gamecube-disc", new([source], null, [], null));
        var c = planned.Capture;
        var changed = new MediaReconciliationCapture(c.JobId, c.RequestedVersion, c.Sources, c.Identity.Operation,
            change == "recipe" ? RecipeId.Parse("other-recipe/v2") : c.Identity.Recipe, Hash('a'), change == "limits" ? Hash('f') : c.Identity.LimitsFingerprint,
            c.Decoder, c.KindId, change == "encoder" ? "other-encoder-build" : c.EncoderBuild, c.DiscKind);
        (await f.Encoding(f.Profile).AcquireAsync(new(1, changed, null))).FirstError.ShouldBe(MediaReconciliationErrors.Changed);
        f.Files.ReceivedCalls().ShouldBeEmpty();
        using var capacity = await f.Runtime.AcquireAsync();
    }

    [Fact]
    public async Task Encode_PhysicalSourceChanged_RefusesBeforeStartingAnyChild()
    {
        await using var f = CreateFixture(false, null);
        byte[] original = SyntheticNintendoIso.GameCube();
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        var sources = f.Retained(source, await f.InspectAsync(original));
        f.Payloads[1] = new byte[checked((int)source.Graph.ArtifactSize)];
        var acquired = await f.Encoding(f.Profile).AcquireAsync(f.Attempt("gamecube-disc", sources));
        acquired.IsError.ShouldBeFalse();
        await using var lease = acquired.Value;
        (await lease.EncodeAndVerifyAsync(_ => Task.CompletedTask)).IsError.ShouldBeTrue();
        f.Operations.ShouldBeEmpty();
        lease.ProcessTreeStopped.ShouldBeTrue();
        (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
    }

    [Theory]
    [InlineData("vanished")]
    [InlineData("older-build")]
    [InlineData("without-layout")]
    public async Task Acquire_NoUsableCurrentBuildInspection_RefusesBeforeProcessingAndPayloadAccess(string retained)
    {
        await using var f = CreateFixture(false, null);
        byte[] original = SyntheticNintendoIso.GameCube();
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        // A current-build row without the kind's layout never authorizes encoding.
        var observed = new RomLogicalInspection(Guid.NewGuid(), source.Output.Identity, "logical/v1",
            retained == "older-build" ? "older-original-inspector" : f.Profile.OriginalInspectionDecoder.Build, DateTimeOffset.UnixEpoch, original.AsSpan(0, 32),
            retained == "without-layout" ? null : new RomNintendoLayoutFacts(0, 0, 0));
        var sources = retained == "vanished" ? new MediaReconciliationSources([source], null, [observed.Id], null) : f.Retained(source, observed);

        var acquired = await f.Encoding(f.Profile).AcquireAsync(f.Attempt("gamecube-disc", sources));

        acquired.FirstError.ShouldBe(retained == "without-layout" ? RomMediaVerificationErrors.Mismatch : MediaReconciliationErrors.Changed);
        f.Files.ReceivedCalls().ShouldBeEmpty();
        using var capacity = await f.Runtime.AcquireAsync();
    }

    [Fact]
    public async Task Encode_OlderAndCurrentBuildInspections_UsesTheCurrentRetainedLayout()
    {
        await using var f = CreateFixture(false, null);
        byte[] original = SyntheticNintendoIso.GameCube();
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        var current = await f.InspectAsync(original);
        var older = new RomLogicalInspection(Guid.NewGuid(), current.Identity, current.Profile, "older-original-inspector", current.ObservedAt.AddDays(1),
            current.Prefix, new RomNintendoLayoutFacts(1, 1, 0));
        var acquired = await f.Encoding(f.Profile).AcquireAsync(f.Attempt("gamecube-disc", f.Retained(source, older, current)));
        acquired.IsError.ShouldBeFalse();
        await using var lease = acquired.Value;
        var result = await lease.EncodeAndVerifyAsync(_ => Task.CompletedTask);
        result.IsError.ShouldBeFalse(result.IsError ? result.FirstError.ToString() : null);
        result.Value.ShouldBeOfType<MediaReconciliationEncoded.Whole>().SourceInspection.ShouldBeSameAs(current);
        (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
    }

    [Theory]
    [InlineData("layout")]
    [InlineData("prefix")]
    public async Task Acquire_CurrentBuildInspectionsDisagree_RefusesAsMismatchBeforeProcessingAndPayloadAccess(string disagreement)
    {
        await using var f = CreateFixture(false, null);
        byte[] original = SyntheticNintendoIso.GameCube();
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        string build = f.Profile.OriginalInspectionDecoder.Build;
        byte[] prefix = original[..32], otherPrefix = original[..32];
        if (disagreement == "prefix")
            otherPrefix[0] ^= 0xff;
        var first = new RomLogicalInspection(Guid.NewGuid(), source.Output.Identity, "logical/v1", build, DateTimeOffset.UnixEpoch, prefix, new RomNintendoLayoutFacts(0, 0, 0));
        var second = new RomLogicalInspection(Guid.NewGuid(), source.Output.Identity, "logical/v2", build, DateTimeOffset.UnixEpoch, otherPrefix,
            disagreement == "layout" ? new RomNintendoLayoutFacts(1, 1, 0) : new RomNintendoLayoutFacts(0, 0, 0));

        var acquired = await f.Encoding(f.Profile).AcquireAsync(f.Attempt("gamecube-disc", f.Retained(source, first, second)));

        acquired.FirstError.ShouldBe(RomMediaVerificationErrors.Mismatch);
        f.Files.ReceivedCalls().ShouldBeEmpty();
        using var capacity = await f.Runtime.AcquireAsync();
    }

    [Fact]
    public async Task Encode_RetainedInspectionStampedByAnotherWorkersLaterClock_StillPublishesItsComparison()
    {
        await using var f = CreateFixture(false, null);
        byte[] original = SyntheticNintendoIso.GameCube();
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        var inspected = await f.InspectAsync(original);
        // The import worker's clock ran ahead of this one; only this lease's own measurement bounds the comparison time.
        var skewed = new RomLogicalInspection(inspected.Id, inspected.Identity, inspected.Profile, inspected.InspectorBuild, DateTimeOffset.UtcNow.AddDays(1),
            inspected.Prefix, inspected.Layout);
        var acquired = await f.Encoding(f.Profile).AcquireAsync(f.Attempt("gamecube-disc", f.Retained(source, skewed)));
        acquired.IsError.ShouldBeFalse();
        await using var lease = acquired.Value;

        var result = await lease.EncodeAndVerifyAsync(_ => Task.CompletedTask);

        result.IsError.ShouldBeFalse(result.IsError ? result.FirstError.ToString() : null);
        var encoded = result.Value.ShouldBeOfType<MediaReconciliationEncoded.Whole>();
        encoded.SourceInspection.ShouldBeSameAs(skewed);
        encoded.ComparedAt.ShouldBeLessThan(skewed.ObservedAt);
        (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
    }

    [Theory]
    [InlineData("layout")]
    [InlineData("prefix")]
    public async Task Encode_OutputContradictsRetainedInspection_RejectsMeasurement(string contradiction)
    {
        await using var f = CreateFixture(false, null);
        byte[] original = SyntheticNintendoIso.GameCube();
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        var actual = await f.InspectAsync(original);
        byte[] prefix = actual.Prefix.ToArray();
        if (contradiction == "prefix")
            prefix[0] ^= 0xff;
        var retained = new RomLogicalInspection(Guid.NewGuid(), actual.Identity, actual.Profile, actual.InspectorBuild, actual.ObservedAt, prefix,
            contradiction == "layout" ? new RomNintendoLayoutFacts(1, 1, 0) : actual.Layout);
        var acquired = await f.Encoding(f.Profile).AcquireAsync(f.Attempt("gamecube-disc", f.Retained(source, retained)));
        acquired.IsError.ShouldBeFalse();
        await using var lease = acquired.Value;
        (await lease.EncodeAndVerifyAsync(_ => Task.CompletedTask)).FirstError.ShouldBe(MediaReconciliationErrors.Measurement);
        f.Operations.ShouldBe(["encode-rvz", "inspect"]);
        lease.ProcessTreeStopped.ShouldBeTrue();
        (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
    }

    [Theory]
    [InlineData("throw")]
    [InlineData("cancel")]
    public async Task Encode_UnknownEncoderStop_RetainsEveryChargeAndExactRunQuarantineMarker(string failure)
    {
        var supervisor = Substitute.For<IMediaWorkerSupervisor>();
        await using var f = CreateFixture(false, supervisor);
        using var cancellation = new CancellationTokenSource();
        MediaProcessingRuntime.MediaProcessingReservation? run = null;
        supervisor.EncodeAsync(Arg.Any<ITempFile>(), Arg.Any<IWritableTempFile>(), Arg.Any<long>(), Arg.Any<RomIsoDiscKind>(), Arg.Any<CancellationToken>()).Returns(_ =>
        {
            run = MediaProcessingRuntime.Current;
            if (failure == "cancel")
            { cancellation.Cancel(); return Task.FromException<MediaWorkerResult>(new OperationCanceledException(cancellation.Token)); }
            return Task.FromException<MediaWorkerResult>(new IOException("unknown encoder stop"));
        });
        byte[] original = SyntheticNintendoIso.GameCube();
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        var attempt = f.Attempt("gamecube-disc", f.Retained(source, await f.InspectAsync(original)));
        var acquired = await f.Encoding(f.Profile).AcquireAsync(attempt);
        acquired.IsError.ShouldBeFalse();
        var lease = acquired.Value;
        if (failure == "cancel")
            await Should.ThrowAsync<OperationCanceledException>(() => lease.EncodeAndVerifyAsync(_ => Task.CompletedTask, cancellation.Token));
        else
            (await lease.EncodeAndVerifyAsync(_ => Task.CompletedTask)).FirstError.ShouldBe(RomMediaVerificationErrors.Custody);
        lease.ProcessTreeStopped.ShouldBeFalse();
        (await lease.ReleaseProcessingAsync()).FirstError.ShouldBe(RomMediaVerificationErrors.Custody);
        run.ShouldNotBeNull();
        await lease.DisposeAsync();
        File.Exists(run.RecordPath).ShouldBeTrue();
        string[] holds = Directory.GetFiles(f.Root, "*.quarantine", SearchOption.AllDirectories);
        holds.ShouldNotBeEmpty();
        foreach (string hold in holds)
        {
            using var json = JsonDocument.Parse(await File.ReadAllTextAsync(hold));
            json.RootElement.GetProperty("Version").GetString().ShouldBe("romd-media-hold/v1");
            json.RootElement.GetProperty("RunId").GetString().ShouldBe(run.Nonce);
            json.RootElement.GetProperty("RecordPath").GetString().ShouldBe(run.RecordPath);
        }
        await Should.ThrowAsync<ResourceCapacityException>(() => f.Runtime.AcquireAsync());
    }

    [LinuxEncodingTheory]
    [InlineData("valid")]
    [InlineData("deadline")]
    [InlineData("wall-deadline")]
    [InlineData("malformed")]
    [InlineData("unsupported")]
    [InlineData("stopped-cancel")]
    [InlineData("verify-cancel")]
    [InlineData("unknown")]
    public async Task Encode_CompleteCd_WithIdenticalBinSources_PreservesSelectorsDescriptorsAndStoppedOutcome(string result)
    {
        var injected = Substitute.For<IMediaWorkerSupervisor>();
        string[] heldPaths = [];
        var certifiedCancellation = new MediaWorkerStoppedCancellationException(CancellationToken.None);
        var checkpointCancellation = new OperationCanceledException("cancelled between stopped encoding and verification");
        injected.EncodeChdCdAsync(Arg.Any<ITempFile>(), Arg.Any<IReadOnlyList<ITempFile>>(), Arg.Any<IWritableTempFile>(), Arg.Any<ChdmanCandidate>(), Arg.Any<CancellationToken>())
            .Returns(call =>
            {
                heldPaths = call.Arg<IReadOnlyList<ITempFile>>().Select(file => file.Path)
                    .Append(call.ArgAt<ITempFile>(0).Path).Append(call.Arg<IWritableTempFile>().Path).ToArray();
                return result switch
                {
                    "deadline" => Task.FromResult(new MediaWorkerResult(null, MediaWorkerFailure.CpuDeadline, null, ProcessTreeStopped: true)),
                    "wall-deadline" => Task.FromResult(new MediaWorkerResult(null, MediaWorkerFailure.WallDeadline, null, ProcessTreeStopped: true)),
                    "malformed" => Task.FromResult(new MediaWorkerResult(null, MediaWorkerFailure.Malformed, null, ProcessTreeStopped: true)),
                    "unsupported" => Task.FromResult(new MediaWorkerResult(null, MediaWorkerFailure.Unsupported, null, ProcessTreeStopped: true)),
                    "stopped-cancel" => Task.FromException<MediaWorkerResult>(certifiedCancellation),
                    _ => Task.FromException<MediaWorkerResult>(new IOException("unknown encode stop"))
                };
            });
        await using var f = CreateFixture(true, result is "valid" or "verify-cancel" ? null : injected);
        var source = f.Original(SyntheticPs1Cd.ToRaw(SyntheticPs1Cd.CodecImage()), "data.bin", MediaReconciliationSourceRole.Bin, 1);
        var second = new MediaReconciliationInput.Logical(MediaReconciliationSourceRole.Bin, "audio.bin", source.Graph, source.Output.Id, source.VerificationId);
        var cue = f.Stored(Encoding.UTF8.GetBytes("FILE \"data.bin\" BINARY\n TRACK 01 MODE1/2352\n INDEX 01 00:00:00\nFILE \"audio.bin\" BINARY\n TRACK 02 AUDIO\n INDEX 01 00:00:00\n"), "disc.cue", MediaReconciliationSourceRole.Cue, 2);
        var sidecar = f.Stored([0x53, 0x42, 0x49, 0, 0xfe], "disc.sbi", MediaReconciliationSourceRole.Sidecar, 3);
        var sources = new MediaReconciliationSources([source, second, cue, sidecar], new MediaReconciliationLayout.Original(42, Guid.NewGuid(), 1, 1, "fixture-catalog", "disc.cue"), [], null);
        var attempt = f.Attempt("ps1-cd-set", sources);
        var acquired = await f.Encoding(f.Profile).AcquireAsync(attempt);
        acquired.IsError.ShouldBeFalse();
        var lease = acquired.Value;
        if (result is "stopped-cancel" or "verify-cancel")
        {
            OperationCanceledException? cancelled = null;
            try
            { await lease.EncodeAndVerifyAsync(_ => Task.FromException(checkpointCancellation)); }
            catch (OperationCanceledException error) { cancelled = error; }
            cancelled.ShouldNotBeNull().ShouldBeSameAs(result == "stopped-cancel" ? certifiedCancellation : checkpointCancellation);
            lease.ProcessTreeStopped.ShouldBeTrue();
            (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
            await lease.DisposeAsync();
            using var afterCancellation = await f.Runtime.AcquireAsync();
            return;
        }
        var encoded = await lease.EncodeAndVerifyAsync(_ => Task.CompletedTask);
        if (result == "unknown")
        {
            encoded.FirstError.ShouldBe(RomMediaVerificationErrors.Custody);
            lease.ProcessTreeStopped.ShouldBeFalse();
            (await lease.ReleaseProcessingAsync()).FirstError.ShouldBe(RomMediaVerificationErrors.Custody);
            await lease.DisposeAsync();
            heldPaths.Length.ShouldBe(7);
            heldPaths.ShouldAllBe(path => File.Exists(path + ".quarantine"));
            await Should.ThrowAsync<ResourceCapacityException>(() => f.Runtime.AcquireAsync());
            return;
        }
        lease.ProcessTreeStopped.ShouldBeTrue();
        if (result == "deadline")
            encoded.FirstError.Code.ShouldBe("Rom.Media.CpuDeadline");
        else if (result == "wall-deadline")
            encoded.FirstError.Code.ShouldBe("Rom.Media.WallDeadline");
        else if (result == "malformed")
            encoded.FirstError.Code.ShouldBe("Rom.Media.Malformed");
        else if (result == "unsupported")
            encoded.FirstError.Code.ShouldBe("Rom.Media.Unsupported");
        else
        {
            encoded.IsError.ShouldBeFalse(encoded.IsError ? encoded.FirstError.ToString() : null);
            var output = encoded.Value.ShouldBeOfType<MediaReconciliationEncoded.Cd>();
            output.Artifact.DatHashes.ShouldBeNull();
            byte[] actualArtifact = await File.ReadAllBytesAsync(output.Artifact.Path);
            output.ArtifactMeasurement.Sha256.ShouldBe(Sha256.FromBytes(System.Security.Cryptography.SHA256.HashData(actualArtifact)));
            output.ArtifactMeasurement.Md5.ShouldBe(Md5.FromBytes(System.Security.Cryptography.MD5.HashData(actualArtifact)));
            output.ArtifactMeasurement.Sha1.ShouldBe(Sha1.FromBytes(System.Security.Cryptography.SHA1.HashData(actualArtifact)));
            output.ArtifactMeasurement.Size.ShouldBe(actualArtifact.LongLength);
            output.Measured.Measurement.Outputs.Count.ShouldBe(2);
            output.Measured.Measurement.Outputs.Select(member => member.Identity).Distinct().ShouldHaveSingleItem().ShouldBe(source.Output.Identity);
            output.Measured.Measurement.Outputs.Select(member => member.Selector).Distinct().Count().ShouldBe(2);
            output.StoredOriginals.Keys.ShouldBe(["disc.cue", "disc.sbi"], ignoreOrder: true);
            output.Observation.Recipe.ShouldBe(attempt.Capture.Identity.Recipe);
            output.Observation.Encoder.BuildLabel.ShouldBe(attempt.Capture.EncoderBuild);
            output.Measured.Measurement.Decoder.ShouldBe(attempt.Capture.Decoder);
            File.Exists(output.Artifact.Path).ShouldBeTrue();
            f.Catalog.ReceivedCalls().ShouldBeEmpty();
        }
        (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
        await lease.DisposeAsync();
        using var capacity = await f.Runtime.AcquireAsync();
    }

    [LinuxEncodingTheory]
    [InlineData(false, MediaWorkerFailure.Startup)]
    [InlineData(false, MediaWorkerFailure.Crash)]
    [InlineData(false, MediaWorkerFailure.Protocol)]
    [InlineData(false, MediaWorkerFailure.IoFailure)]
    [InlineData(false, MediaWorkerFailure.OutputLimit)]
    [InlineData(false, MediaWorkerFailure.CpuDeadline)]
    [InlineData(false, MediaWorkerFailure.WallDeadline)]
    [InlineData(true, MediaWorkerFailure.Startup)]
    [InlineData(true, MediaWorkerFailure.Crash)]
    [InlineData(true, MediaWorkerFailure.Protocol)]
    [InlineData(true, MediaWorkerFailure.IoFailure)]
    [InlineData(true, MediaWorkerFailure.OutputLimit)]
    [InlineData(true, MediaWorkerFailure.CpuDeadline)]
    [InlineData(true, MediaWorkerFailure.WallDeadline)]
    public async Task Encode_CdStoppedOperationalFailure_PreservesItsCodeAndReleasesAllStagingAndCapacity(bool verification, MediaWorkerFailure failure)
    {
        var injected = Substitute.For<IMediaWorkerSupervisor>();
        await using var f = CreateFixture(true, injected);
        var native = f.Deployment.Assets!.Native;
        var real = new MediaWorkerSupervisor(f.Child.Options, () => new MediaWorkerProcessLifetime(), runtime: f.Runtime, chdCandidate: native);
        string[] heldPaths = [];
        var stopped = new MediaWorkerResult(null, failure, null, ProcessTreeStopped: true);
        injected.EncodeChdCdAsync(Arg.Any<ITempFile>(), Arg.Any<IReadOnlyList<ITempFile>>(), Arg.Any<IWritableTempFile>(), Arg.Any<ChdmanCandidate>(), Arg.Any<CancellationToken>())
            .Returns(call =>
            {
                heldPaths = call.Arg<IReadOnlyList<ITempFile>>().Select(file => file.Path)
                    .Append(call.ArgAt<ITempFile>(0).Path).Append(call.Arg<IWritableTempFile>().Path).ToArray();
                return verification ? real.EncodeChdCdAsync(call.ArgAt<ITempFile>(0), call.Arg<IReadOnlyList<ITempFile>>(),
                    call.Arg<IWritableTempFile>(), call.Arg<ChdmanCandidate>(), call.Arg<CancellationToken>()) : Task.FromResult(stopped);
            });
        injected.VerifyChdCdAsync(Arg.Any<ITempFile>(), Arg.Any<ITempFile>(), Arg.Any<IReadOnlyList<ITempFile>>(), Arg.Any<CancellationToken>())
            .Returns(stopped);
        var bin = f.Original(SyntheticPs1Cd.ToRaw(SyntheticPs1Cd.CodecImage()), "disc.bin", MediaReconciliationSourceRole.Bin, 1);
        var cue = f.Stored(Encoding.UTF8.GetBytes("FILE \"disc.bin\" BINARY\n TRACK 01 MODE1/2352\n INDEX 01 00:00:00\n"), "disc.cue", MediaReconciliationSourceRole.Cue, 2);
        var attempt = f.Attempt("ps1-cd-set", new([bin, cue], new MediaReconciliationLayout.Original(42, Guid.NewGuid(), 1, 1, "fixture-catalog", "disc.cue"), [], null));
        attempt.Capture.Decoder.ShouldBe(new RomDecoderIdentity.Native(ChdBuildEvidence.Decoder(native.ExpectedIdentity)));
        var acquired = await f.Encoding(f.Profile).AcquireAsync(attempt);
        acquired.IsError.ShouldBeFalse();
        var lease = acquired.Value;
        int checkpoints = 0;
        var result = await lease.EncodeAndVerifyAsync(_ => { checkpoints++; return Task.CompletedTask; });
        result.FirstError.ShouldBe(MediaInspectionErrors.Failed(failure));
        checkpoints.ShouldBe(verification ? 1 : 0);
        lease.ProcessTreeStopped.ShouldBeTrue();
        (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
        await lease.DisposeAsync();
        heldPaths.ShouldNotBeEmpty();
        heldPaths.ShouldAllBe(path => !File.Exists(path));
        Directory.GetFiles(f.Root, "*.quarantine", SearchOption.AllDirectories).ShouldBeEmpty();
        using var next = await f.Runtime.AcquireAsync();
        await injected.Received(1).EncodeChdCdAsync(Arg.Any<ITempFile>(), Arg.Any<IReadOnlyList<ITempFile>>(), Arg.Any<IWritableTempFile>(), Arg.Any<ChdmanCandidate>(), Arg.Any<CancellationToken>());
        if (verification)
            await injected.Received(1).VerifyChdCdAsync(Arg.Any<ITempFile>(), Arg.Any<ITempFile>(), Arg.Any<IReadOnlyList<ITempFile>>(), Arg.Any<CancellationToken>());
        else
            await injected.DidNotReceiveWithAnyArgs().VerifyChdCdAsync(default!, default!, default!, default);
    }

    [LinuxEncodingTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Encode_DvdCodec_ReusesRetainedInspectionAndDecodesAStoredChdSourceOnce(bool storedSource)
    {
        await using var f = CreateFixture(true, null);
        byte[] original = SyntheticPs2Iso.CodecImage();
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        var inspection = await f.InspectAsync(original);
        var acquired = await f.Encoding(f.Profile).AcquireAsync(f.Attempt("ps2-dvd", f.Retained(source, inspection)));
        acquired.IsError.ShouldBeFalse();
        var lease = acquired.Value;
        var result = await lease.EncodeAndVerifyAsync(_ => Task.CompletedTask);
        result.IsError.ShouldBeFalse(result.IsError ? result.FirstError.ToString() : null);
        var output = result.Value.ShouldBeOfType<MediaReconciliationEncoded.Whole>();
        output.Measured.Measurement.Outputs.Single().Identity.ShouldBe(source.Output.Identity);
        output.SourceInspection.ShouldBeSameAs(inspection);
        output.Measurement.Inspection.Layout.ShouldBeOfType<RomPs2BootLayoutFacts>().ShouldBe(inspection.Layout);
        output.NativeEncoder.ShouldNotBeNull();
        f.Operations.ShouldBe(["encode-dvd", "inspect-chd"]);
        (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
        if (storedSource)
        {
            // Direct codec qualification deliberately exercises another invocation over measured CHD bytes.
            // It grants no planner, reference, ownership or publication authority.
            var captured = await f.RetainAsync(output, "disc.chd", 2, source.Output.RomId!.Value);
            f.Operations.Clear();
            var next = await f.Encoding(f.Profile).AcquireAsync(f.Attempt("ps2-dvd", f.Retained(captured, output.Measurement.Inspection)));
            next.IsError.ShouldBeFalse();
            var nextLease = next.Value;
            var repeated = await nextLease.EncodeAndVerifyAsync(_ => Task.CompletedTask);
            repeated.IsError.ShouldBeFalse(repeated.IsError ? repeated.FirstError.ToString() : null);
            var whole = repeated.Value.ShouldBeOfType<MediaReconciliationEncoded.Whole>();
            whole.SourceInspection.ShouldBeSameAs(output.Measurement.Inspection);
            whole.SourceArtifact.Sha256.ShouldBe(captured.Graph.ArtifactSha256);
            // The stored CHD is decoded once, by the SHA-256-checked extraction, before encoding.
            f.Operations.ShouldBe(["extract-dvd", "encode-dvd", "inspect-chd"]);
            repeated.Value.Measured.Measurement.Outputs.Single().Identity.ShouldBe(source.Output.Identity);
            repeated.Value.Artifact.FileSha256.ShouldBe(output.Artifact.FileSha256);
            repeated.Value.ComparedAt.ShouldBeGreaterThanOrEqualTo(output.ComparedAt);
            (await nextLease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
            await nextLease.DisposeAsync();
        }
        await lease.DisposeAsync();
        using var capacity = await f.Runtime.AcquireAsync();
    }

    [LinuxEncodingTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Encode_ActualEncoderReceiptContradictsCapturedBuild_RejectsMeasurementWithoutRequestingAnotherIdenticalInvocation(bool cd)
    {
        await using var f = CreateFixture(cd, null);
        string kind = cd ? "ps1-cd-set" : "gamecube-disc";
        var input = f.Original(cd ? SyntheticPs1Cd.ToRaw(SyntheticPs1Cd.CodecImage()) : SyntheticNintendoIso.GameCube(),
            cd ? "data.bin" : "disc.iso", cd ? MediaReconciliationSourceRole.Bin : MediaReconciliationSourceRole.Whole, 1);
        var inputs = new List<MediaReconciliationInput> { input };
        if (cd)
            inputs.Add(f.Stored(Encoding.UTF8.GetBytes("FILE \"data.bin\" BINARY\n TRACK 01 MODE1/2352\n INDEX 01 00:00:00\n"), "disc.cue", MediaReconciliationSourceRole.Cue, 2));
        var sources = cd ? new MediaReconciliationSources(inputs, new MediaReconciliationLayout.Original(42, Guid.NewGuid(), 1, 1, "fixture-catalog", "disc.cue"), [], null)
            : f.Retained(input, await f.InspectAsync(SyntheticNintendoIso.GameCube()));
        var expected = f.Attempt(kind, sources).Capture;
        var advertised = Substitute.For<IMediaReconciliationMediaProfile>();
        advertised.LimitsFingerprint.Returns(f.Profile.LimitsFingerprint);
        advertised.OriginalInspectionDecoder.Returns(f.Profile.OriginalInspectionDecoder);
        advertised.Encoder(kind).Returns(new MediaReconciliationEncoder("inconsistent-build-advertisement", expected.DiscKind));
        var capture = new MediaReconciliationCapture(expected.JobId, expected.RequestedVersion, sources, MediaReconciliationOperation.Encode, expected.Identity.Recipe,
            Hash('c'), expected.Identity.LimitsFingerprint, expected.Decoder, kind, "inconsistent-build-advertisement", expected.DiscKind);
        var acquired = await f.Encoding(advertised).AcquireAsync(new(1, capture, null));
        acquired.IsError.ShouldBeFalse();
        await using var lease = acquired.Value;
        var result = await lease.EncodeAndVerifyAsync(_ => Task.CompletedTask);
        result.FirstError.ShouldBe(MediaReconciliationErrors.Measurement);
        lease.ProcessTreeStopped.ShouldBeTrue();
        (await lease.ReleaseProcessingAsync()).IsError.ShouldBeFalse();
    }

    [Fact]
    public async Task Profile_ChangedStagingLimits_InvalidatesUnchangedFailureIdentityWithoutChangingRegisteredRecipes()
    {
        await using var f = CreateFixture(false, null);
        var before = f.Profile.LimitsFingerprint;
        var changed = new TempStorageOptions { MaximumFiles = f.Temporary.MaximumFiles + 1, MaximumBytes = f.Temporary.MaximumBytes, MinimumFreeBytes = 0, AdmissionTimeoutSeconds = 1 };
        var after = new MediaReconciliationMediaProfile(f.Child.Options, changed, f.Application, f.Deployment, f.Composition, f.Capabilities);
        before.ShouldNotBe(after.LimitsFingerprint);
        after.Encoder("gamecube-disc").ShouldBe(f.Profile.Encoder("gamecube-disc"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Profile_ChangedChdCpuOrWallBudget_InvalidatesFailureIdentityWithoutChangingEncoderRecipe(bool cpu)
    {
        await using var f = CreateFixture(false, null);
        var options = f.Child.Options.ValidatedCopy();
        if (cpu)
            options.ChdEncodeCpuTimeoutSeconds++;
        else
            options.ChdEncodeWallTimeoutSeconds++;
        var changed = new MediaReconciliationMediaProfile(options, f.Temporary, f.Application, f.Deployment, f.Composition, f.Capabilities);
        changed.LimitsFingerprint.ShouldNotBe(f.Profile.LimitsFingerprint);
        changed.Encoder("gamecube-disc").ShouldBe(f.Profile.Encoder("gamecube-disc"));
        changed.Encoder("ps1-cd-set").ShouldBe(f.Profile.Encoder("ps1-cd-set"));
    }

    private static Sha256 Hash(char value) => Sha256.Parse(new string(value, 64));
    private sealed class Bytes(byte[] bytes) : IRandomAccessContent, ISynchronousRawContent
    {
        public long Length => bytes.Length;
        public ContentReadIntegrity Integrity => ContentReadIntegrity.None;
        public ValueTask<int> ReadAtAsync(long offset, Memory<byte> destination, CancellationToken ct = default)
        {
            ct.ThrowIfCancellationRequested();
            int count = (int)Math.Min(destination.Length, Math.Max(0, bytes.Length - offset));
            if (count > 0)
                bytes.AsMemory(checked((int)offset), count).CopyTo(destination);
            return ValueTask.FromResult(count);
        }
        public int ReadAt(long offset, Span<byte> destination)
        {
            int count = (int)Math.Min(destination.Length, Math.Max(0, bytes.Length - offset));
            if (count > 0)
                bytes.AsSpan(checked((int)offset), count).CopyTo(destination);
            return count;
        }
        public void Dispose() { }
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
    private Fixture CreateFixture(bool useNative, IMediaWorkerSupervisor? supervisorOverride)
        => new(useNative, supervisorOverride, testOutput.WriteLine);

    private sealed class Fixture : IAsyncDisposable
    {
        public string Root { get; } = Directory.CreateTempSubdirectory("romd-reconciliation-codec-").FullName;
        public MediaWorkerTestFixture Child { get; } = new();
        public IRomdOptions Application { get; } = Substitute.For<IRomdOptions>();
        public TempStorageOptions Temporary { get; } = new() { MaximumFiles = 32, MaximumBytes = 256L << 20, MinimumFreeBytes = 0, AdmissionTimeoutSeconds = 1 };
        public RomMediaComposition Composition { get; } = RomMediaPolicyComposition.Create();
        public IMediaHostCapabilities Capabilities { get; } = Substitute.For<IMediaHostCapabilities>();
        public IFileStorageService Files { get; } = Substitute.For<IFileStorageService>();
        public IRomContentCatalog Catalog { get; } = Substitute.For<IRomContentCatalog>();
        public IRomRetainedLogicalInspectionReader Inspections { get; } = Substitute.For<IRomRetainedLogicalInspectionReader>();
        /// <summary>Supervised operations this fixture's encoder and verifiers started, in order.</summary>
        public ConcurrentQueue<string> Operations { get; } = new();
        public Dictionary<int, byte[]> Payloads { get; } = [];
        private readonly Dictionary<Guid, RomRetainedLogicalInspection> _inspections = [];
        private readonly Dictionary<StorageKey, byte[]> _objects = [];
        private readonly Dictionary<int, RomRepresentationFacts> _graphs = [];
        private readonly LocalTempFileFactory _staging;
        private readonly IMediaWorkerSupervisor _supervisor;
        private readonly RvzVerifier _rvz;
        private readonly RomRepresentationDecoder _decoder;
        private readonly ChdMediaAdapter? _nativeReader;
        private readonly RomContentReader _reader;
        public MediaProcessingRuntime Runtime { get; }
        public ChdDeploymentRuntime Deployment { get; }
        public MediaReconciliationMediaProfile Profile { get; }
        public Fixture(bool useNative, IMediaWorkerSupervisor? supervisorOverride, Action<string> write)
        {
            Application.DataDirectory.Returns(Root);
            Application.MaxUploadBytes.Returns(64L << 20);
            Child.Options.MaxArtifactBytes = 64L << 20;
            Child.Options.MaxLogicalBytes = 64L << 20;
            Child.Options.MaxConcurrent = 1;
            Child.Options.AdmissionTimeoutSeconds = 1;
            Runtime = new(Application, Child.Options);
            _staging = new(Application, new FileSystem(), Temporary);
            var nativeOptions = useNative ? new NativeToolOptions { LibchdrDirectory = NativeTestBuilds.LibchdrDirectory, ChdmanDirectory = NativeTestBuilds.ChdmanDirectory } : new NativeToolOptions();
            Deployment = new(nativeOptions, true);
            if (useNative)
                Deployment.Verify();
            Capabilities.CanEncode(Arg.Any<string>()).Returns(true);
            Capabilities.CanDecode(Arg.Any<string>()).Returns(true);
            Capabilities.ManagedDecoderBuild.Returns(MediaInspectionService.DecoderBuild);
            Capabilities.Qualifies(Arg.Any<string>(), Arg.Any<string>()).Returns(true);
            if (Deployment.Assets is { } assets)
                Capabilities.Decoder(RomRepresentationEncoding.Chd).Returns(ChdBuildEvidence.Decoder(assets.Native.ExpectedIdentity));
            Profile = new(Child.Options, Temporary, Application, Deployment, Composition, Capabilities);
            _supervisor = new RecordingMediaWorkerSupervisor(supervisorOverride ?? new MediaWorkerSupervisor(Child.Options, () => new MediaWorkerProcessLifetime(), runtime: Runtime, chdCandidate: Deployment.Assets?.Native),
                line => { Operations.Enqueue(line[..line.IndexOf(':')]); write(line); });
            _rvz = new(Child.Options, _supervisor, Runtime);
            Inspections.ReadManyAsync(Arg.Any<IReadOnlyCollection<Guid>>(), Arg.Any<CancellationToken>())
                .Returns(call => ErrorOrFactory.From<IReadOnlyList<RomRetainedLogicalInspection>>(call.Arg<IReadOnlyCollection<Guid>>()
                    .Where(_inspections.ContainsKey).Select(id => _inspections[id]).ToArray()));
            Files.RetrieveByIdAsync(Arg.Any<int>(), Arg.Any<CancellationToken>()).Returns(call => Payloads.TryGetValue(call.Arg<int>(), out var bytes) ? new MemoryStream(bytes) : null);
            var cas = Substitute.For<IContentAddressableStore>();
            cas.OpenRandomAccessAsync(Arg.Any<StorageKey>(), Arg.Any<CancellationToken>()).Returns(call => _objects.TryGetValue(call.Arg<StorageKey>(), out var bytes) ? new Bytes(bytes) : null);
            cas.OpenSynchronousRaw(Arg.Any<StorageKey>()).Returns(call => _objects.TryGetValue(call.Arg<StorageKey>(), out var bytes) ? new Bytes(bytes) : null);
            if (Deployment.Assets is { } ready)
            {
                var limits = new ReadDecoderOptions { MaxConcurrent = 1, MaxIdle = 0, CacheBytes = 1 << 20 };
                var cache = new MediaBlockCache(limits.CacheBytes);
                _nativeReader = new(ready.Native, cache, limits);
                _decoder = new(new RomMediaAdapterRegistry(_nativeReader), limits, cache);
                var admission = Substitute.For<IRomChdDeliveryAdmission>();
                var build = ChdBuildEvidence.Decoder(ready.Native.ExpectedIdentity);
                admission.AdmitsCd(Arg.Any<RomReconstruction.CdMember>()).Returns(call => call.Arg<RomReconstruction.CdMember>().HasDecoder(build));
                admission.AssessCd(Arg.Any<RomReconstruction.CdMember>()).Returns(call => call.Arg<RomReconstruction.CdMember>().HasDecoder(build) ? build : null);
                _reader = new(Catalog, cas, _decoder, admission);
            }
            else
            { _decoder = new(); _reader = new(Catalog, cas, _decoder); }
        }
        public MediaReconciliationInput.Logical Original(byte[] bytes, string path, MediaReconciliationSourceRole role, int id)
        {
            var identity = MediaFactFixtures.Identity(bytes);
            Payloads.Add(id, bytes);
            _objects.TryAdd(StorageKey.FromHash(identity.Sha256), bytes);
            var proof = MediaFactFixtures.WholeMeasurement(Guid.NewGuid(), identity.Sha256, identity.Size, identity, RomContainerFacts.Identity.Instance,
                new RomDecoderIdentity.Managed("retained-hasher"), "identity/v1", "fixture", DateTimeOffset.UnixEpoch, null, null);
            var graph = new RomRepresentationFacts(id, id, identity.Sha256, identity.Size, RomContainerFacts.Identity.Instance, RomReconstructionManifest.WholeFile.Instance,
                [new(100 + id, id, RomOutputSelector.Whole.Instance, identity)], [proof], []);
            _graphs.Add(id, graph);
            return new(role, path, graph, 100 + id, proof.Id);
        }
        public async Task<MediaReconciliationInput.Logical> RetainAsync(MediaReconciliationEncoded.Whole encoded, string path, int file, int romId)
        {
            byte[] bytes = await File.ReadAllBytesAsync(encoded.Artifact.Path);
            Payloads.Add(file, bytes);
            var measured = encoded.Measured;
            var identity = measured.Measurement.Outputs.Single().Identity;
            var graph = new RomRepresentationFacts(file, file, encoded.Artifact.FileSha256, encoded.Artifact.FileSize, measured.Container, measured.Manifest,
                [new(100 + file, romId, RomOutputSelector.Whole.Instance, identity)], [measured.Measurement], []);
            _graphs.Add(file, graph);
            return new(MediaReconciliationSourceRole.Whole, path, graph, 100 + file, measured.Measurement.Id);
        }
        /// <summary>The current-build import inspection, from a separately supervised child outside the encoding under test.</summary>
        public async Task<RomLogicalInspection> InspectAsync(byte[] original)
        {
            await using var source = Child.Source(original);
            using var verifier = Child.Verifier();
            var identified = await new RomOriginalMediaIdentifier(verifier).IdentifyAsync(source);
            identified.IsError.ShouldBeFalse(identified.IsError ? identified.FirstError.ToString() : null);
            return identified.Value.Inspection;
        }
        public MediaReconciliationSources Retained(MediaReconciliationInput.Logical source, params RomLogicalInspection[] inspections)
        {
            foreach (var inspection in inspections)
                _inspections.Add(inspection.Id, new(source.Output.RomId!.Value, inspection));
            return new([source], null, inspections.Select(row => row.Id).ToArray(), null);
        }
        public MediaReconciliationInput.Stored Stored(byte[] bytes, string path, MediaReconciliationSourceRole role, int file)
        {
            var identity = MediaFactFixtures.Identity(bytes);
            Payloads.Add(file, bytes);
            return new(role, path, file, new(identity.Size, identity.Sha256, identity.Sha1, identity.Md5, identity.Crc32));
        }
        public MediaReconciliationAttempt Attempt(string kind, MediaReconciliationSources sources)
        {
            var policy = Composition.Reconciliation[kind];
            var encoder = Profile.Encoder(kind).ShouldNotBeNull();
            RomDecoderIdentity decoder = policy.Kind.StoredEncoding == RomRepresentationEncoding.Chd ? new RomDecoderIdentity.Native(Capabilities.Decoder(RomRepresentationEncoding.Chd)!) : new RomDecoderIdentity.Managed(Capabilities.ManagedDecoderBuild);
            return new(1, new(Guid.NewGuid(), 1, sources, MediaReconciliationOperation.Encode, policy.Recipe, Hash('c'), Profile.LimitsFingerprint, decoder, kind, encoder.Build, encoder.WholeDiscKind), null);
        }
        public MediaReconciliationInput.Logical CdSource(RomRepresentationFacts graph, byte[] bytes, string path)
        {
            _objects.Add(StorageKey.FromHash(graph.ArtifactSha256), bytes);
            _graphs.Add(graph.Id, graph);
            var output = graph.Outputs.Single();
            return new(MediaReconciliationSourceRole.Bin, path, graph, output.Id, graph.Verifications.Single().Id);
        }
        public RomCdReconciliationAdoption Adoption(IMediaReconciliationMediaProfile executionProfile, IMediaWorkerSupervisor? supervisor)
            => new(Composition, Capabilities, executionProfile, _staging, Files, _reader, supervisor ?? _supervisor, Runtime, TimeProvider.System);
        public MediaReconciliationEncoding Encoding(IMediaReconciliationMediaProfile executionProfile, IRomRetainedLogicalInspectionReader? inspections = null)
        {
            var facts = Substitute.For<IMediaFactReader>();
            facts.ReadAsync(Arg.Any<IReadOnlyCollection<int>>(), Arg.Any<CancellationToken>()).Returns(_graphs);
            var whole = new RomWholeReconciliationEncoding(_staging, Files, Runtime, Child.Options, inspections ?? Inspections, () => _rvz,
                () => new ChdVerifier(Child.Options, _supervisor, Runtime, Deployment.Assets!.Native),
                () => new ChdArtifactEncoder(_supervisor, Child.Options, Deployment.Assets!.Tool!), executionProfile, TimeProvider.System);
            var cd = new RomCdReconciliationEncoding(_staging, Files, _reader, _supervisor, Runtime, Deployment, TimeProvider.System);
            return new(Composition, Capabilities, executionProfile, facts, whole, cd);
        }
        public async ValueTask DisposeAsync()
        { _rvz.Dispose(); await _decoder.DisposeAsync(); if (_nativeReader is not null) await _nativeReader.DisposeAsync(); Child.Dispose(); if (Directory.Exists(Root)) Directory.Delete(Root, true); }
    }
}
