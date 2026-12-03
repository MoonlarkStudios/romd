using System.IO.Compression;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using NSubstitute;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Classification;
using Romd.Admin.Application.Ingestion.Extraction;
using Romd.Admin.Application.Ingestion.Import;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Dat;
using Romd.Admin.Application.Source.Dat.Commands.IngestDat;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Commands.IngestRom;
using Romd.Domain.Hashing;
using Romd.Domain.Jobs;
using Romd.Domain.Source.Dat;
using Romd.Infrastructure.Import;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Tests.Helpers;
using Romd.Infrastructure.Tests.Import;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Jobs;

public sealed partial class UploadCapacityRecoveryTests
{
    [Theory]
    [InlineData(MixedArchiveScenario.RomsOnly)]
    [InlineData(MixedArchiveScenario.DatsPreserveMatch)]
    [InlineData(MixedArchiveScenario.DatsAddMatch)]
    [InlineData(MixedArchiveScenario.InterruptedClassification)]
    [InlineData(MixedArchiveScenario.LostReceiptAcknowledgement)]
    [InlineData(MixedArchiveScenario.InterruptedSecondFallback)]
    [InlineData(MixedArchiveScenario.SourceGoesOffline)]
    [InlineData(MixedArchiveScenario.ArchivePathCollision)]
    public async Task PathImport_MixedArchives_UseIndependentProofsAfterExtractionAndDat(MixedArchiveScenario scenario)
    {
        bool dat = scenario is MixedArchiveScenario.DatsPreserveMatch or MixedArchiveScenario.DatsAddMatch
            or MixedArchiveScenario.LostReceiptAcknowledgement or MixedArchiveScenario.InterruptedSecondFallback
            or MixedArchiveScenario.SourceGoesOffline;
        bool newMatch = scenario is MixedArchiveScenario.DatsAddMatch or MixedArchiveScenario.InterruptedSecondFallback
            or MixedArchiveScenario.SourceGoesOffline;
        bool interruptClassification = scenario == MixedArchiveScenario.InterruptedClassification;
        bool loseAcknowledgement = scenario == MixedArchiveScenario.LostReceiptAcknowledgement;
        bool interruptSecondFallback = scenario == MixedArchiveScenario.InterruptedSecondFallback;
        bool archivePathCollision = scenario == MixedArchiveScenario.ArchivePathCollision;
        bool sourceGoesOffline = scenario == MixedArchiveScenario.SourceGoesOffline;
        bool hasLooseCue = scenario == MixedArchiveScenario.DatsAddMatch;
        var job = await SeedAsync();
        string source = Directory.CreateDirectory(Path.Combine(_root, "mixed-archives")).FullName;
        string offlineSource = source + "-offline";
        _options.AllowedImportPaths.Returns([source]);
        string known = Path.Combine(source, "known.zip");
        string changed = Path.Combine(source, "changed.zip");
        string secondRelative = Path.Combine("later", "second.zip");
        string? second = interruptSecondFallback ? Path.Combine(source, secondRelative) : null;
        if (archivePathCollision)
            changed = Path.Combine(source, "changed.zip.zip");
        using (var zip = ZipFile.Open(known, ZipArchiveMode.Create))
            WriteMember(zip, "known.rom", [1, 2, 3]);
        using (var zip = ZipFile.Open(changed, ZipArchiveMode.Create))
        {
            WriteMember(zip, "changed.rom", [4, 5]);
            if (dat)
                WriteMember(zip, "changed.dat", "<datafile/>"u8);
        }
        if (second is not null)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(second)!);
            using var zip = ZipFile.Open(second, ZipArchiveMode.Create);
            WriteMember(zip, "second.rom", [7, 8, 9]);
        }
        string? colliding = archivePathCollision ? Path.Combine(source, "changed.zip") : null;
        if (colliding is not null)
        {
            using var zip = ZipFile.Open(colliding, ZipArchiveMode.Create);
            WriteMember(zip, "collision.rom", [6]);
        }
        if (hasLooseCue)
        {
            await File.WriteAllTextAsync(Path.Combine(source, "disc.cue"), "FILE \"disc.bin\" BINARY");
            _handler.HandleAsync(Arg.Is<IngestRomCommand>(command => command.OriginalFilename == "disc.cue"),
                Arg.Any<CancellationToken>()).Returns(_ =>
                {
                    _attempts.Add("disc.cue");
                    return (ErrorOr<RomIngestResult>)Error.Validation("Fixture.Cue", "Processed by ordinary ROM intake.");
                });
        }
        _clock.SetUtcNow(TimeProvider.System.GetUtcNow() + SourceFileIdentity.ImportIndexQuietWindow + TimeSpan.FromSeconds(1));
        if (new DriveInfo(source).DriveFormat is "apfs" or "ext4")
            PathImportFiles.ReadCacheIdentity(known, _clock).ShouldNotBeNull();
        if (PathImportFiles.ReadCacheIdentity(known, _clock) is null)
            return;

        job.SetImportSource(source, move: false);
        await using (var db = _database.CreateContext())
            await new UploadJobRepository(db, _clock).CommitCheckpointAsync(db, job);
        Guid priorJobId = Guid.NewGuid();
        var archiveOutcome = new ImportSourceArchiveOutcome(priorJobId, 12, "known.rom");
        var hash = Sha1.FromBytes(System.Security.Cryptography.SHA1.HashData([1, 2, 3]));
        var secondHash = Sha1.FromBytes(System.Security.Cryptography.SHA1.HashData([7, 8, 9]));
        var priorArchives = new Dictionary<string, ImportSourceMatch>
        {
            [known] = new([new("known.rom", 12)], true, priorJobId)
        };
        if (second is not null)
            priorArchives.Add(second, new([new("second.rom", 13)], true, priorJobId));
        if (archivePathCollision)
            priorArchives.Add(changed, new([new("changed.rom", 14)], true, priorJobId));
        var priorSizes = new Dictionary<ImportSourceArchiveOutcome, long> { [archiveOutcome] = 3 };
        var priorTitles = new Dictionary<ImportSourcePriorRom, IReadOnlySet<int>>
        {
            [new(priorJobId, 12)] = new HashSet<int> { 41 }
        };
        var currentMatches = new Dictionary<Sha1, IReadOnlyList<int>> { [hash] = newMatch ? [41, 42] : [41] };
        if (second is not null)
        {
            priorSizes.Add(new(priorJobId, 13, "second.rom"), 3);
            priorTitles.Add(new(priorJobId, 13), new HashSet<int> { 41 });
            currentMatches.Add(secondHash, [41, 42]);
        }
        var index = Substitute.For<IImportSourceIndex>();
        index.FindUnchangedAsync(Arg.Any<IReadOnlyCollection<ImportSourceProbe>>(), Arg.Any<CancellationToken>())
            .Returns(priorArchives);
        index.LockLiveRomsStagedAsync(Arg.Any<int[]>(), Arg.Any<CancellationToken>())
            .Returns(call => (IReadOnlyList<ImportSourceRom>)[.. call.Arg<int[]>()
                .Where(id => id is 12 or 13).Select(id => new ImportSourceRom(id, id == 12 ? hash : secondHash))]);
        index.ReadArchiveOutcomeSizesStagedAsync(Arg.Any<IReadOnlyCollection<ImportSourceArchiveOutcome>>(), Arg.Any<CancellationToken>())
            .Returns(priorSizes);
        index.ReadPriorTrackedTitlesStagedAsync(Arg.Any<IReadOnlyCollection<ImportSourcePriorRom>>(), Arg.Any<CancellationToken>())
            .Returns(priorTitles);
        var matches = Substitute.For<IImportSourceCatalogMatchReader>();
        matches.ReadIdentifiedAsync(Arg.Any<IReadOnlyCollection<Sha1>>(), Arg.Any<CancellationToken>())
            .Returns((IReadOnlySet<Sha1>)currentMatches.Keys.ToHashSet());
        matches.ReadCurrentMatchesAsync(Arg.Any<IReadOnlyCollection<Sha1>>(), Arg.Any<CancellationToken>())
            .Returns(currentMatches);
        _datHandler.HandleAsync(Arg.Any<IngestDatCommand>(), Arg.Any<CancellationToken>())
            .Returns(async call =>
            {
                var input = call.Arg<IngestDatCommand>().UploadItem.ShouldNotBeNull();
                await using var db = _database.CreateContext();
                db.JobItems.Add(JobItemEntity.FromDomain(JobItem.ForDat(job.Id, input.RelativePath, 11,
                    success: true, routed: false, platformId: null, datFileId: null, gameCount: 1, error: null,
                    createdAt: _clock.GetUtcNow()).WithUploadIdentity()));
                await db.SaveChangesAsync();
                if (sourceGoesOffline)
                    Directory.Move(source, offlineSource);
                return (ErrorOr<DatIngestResult>)new DatIngestResult
                {
                    DatFile = DatFile.CreateNew("Fixture", "Fixture", DatType.NoIntro, "changed.dat", 1, _clock.GetUtcNow()),
                    Warnings = []
                };
            });
        var copies = new PathCopyFailureFileSystem { SourceDirectory = source };
        if (interruptSecondFallback)
            copies.CopyFailures.Add("second.zip", new IOException("The second deferred copy stopped before its rename."));
        long copiedBytes = 0;
        copies.AfterTargetSettled = path => copiedBytes += new FileInfo(path).Length;
        var extractor = new MeasuredArchiveExtractor();
        var resolver = new ArchiveExtractorResolver([extractor]);
        var classifier = Substitute.For<IFileClassifier>();
        using var interrupt = new CancellationTokenSource();
        bool stopped = false;
        classifier.ClassifyAsync(Arg.Any<Stream>(), Arg.Any<string>(), Arg.Any<CancellationToken>()).Returns(call =>
        {
            if (interruptClassification && !stopped)
            {
                stopped = true;
                interrupt.Cancel();
                throw new OperationCanceledException(interrupt.Token);
            }
            return new FileClassification(call.Arg<string>().EndsWith(".dat", StringComparison.Ordinal)
                ? FileType.Dat : FileType.Rom, null, 1);
        });

        bool lost = false;
        await using (var host = Host(configure: services =>
        {
            RegisterProofs(services);
            if (loseAcknowledgement)
                services.AddScoped<IUnitOfWork>(provider => new JournalBoundaryProbe(
                    new EfUnitOfWork(provider.GetRequiredService<RomdDbContext>()), afterCommit: async () =>
                    {
                        await using var read = _database.CreateContext();
                        if (!lost && await read.JobItems.AnyAsync(item => item.Reason == JobItemReason.UnchangedSource))
                        {
                            lost = true;
                            throw new IOException("Lost the committed archive outcome acknowledgement.");
                        }
                    }));
        }))
        {
            var runner = Runner(host, resolver, sourceFiles: copies.FileSystem, classifier: classifier);
            if (interruptClassification)
                await Should.ThrowAsync<OperationCanceledException>(() => runner.RunAsync(job.Id, "interrupted", interrupt.Token));
            else
                await runner.RunAsync(job.Id, "first", default);
        }

        if (interruptClassification || loseAcknowledgement || interruptSecondFallback || sourceGoesOffline)
        {
            stopped.ShouldBe(interruptClassification);
            lost.ShouldBe(loseAcknowledgement);
            if (interruptSecondFallback)
            {
                extractor.Extracted["known.zip"].ShouldBe(3);
                extractor.Extracted.ContainsKey("second.zip").ShouldBeFalse();
                File.Exists(Path.Combine(Workspace(job), secondRelative)).ShouldBeFalse();
                copies.CopyFailures.Remove("second.zip").ShouldBeTrue();
            }
            if (sourceGoesOffline)
            {
                Directory.Exists(source).ShouldBeFalse();
                var manifest = await ImportManifest.ReadAsync(ImportManifest.PathForWorkspace(Workspace(job)), default);
                manifest.ShouldNotBeNull().StagedRoot.ShouldNotBeNull();
                extractor.Extracted.ContainsKey("known.zip").ShouldBeFalse();
                Directory.Move(offlineSource, source);
            }
            await using (var db = _database.CreateContext())
            {
                var row = await db.Set<UploadJobEntity>().SingleAsync();
                row.Phase.ShouldBe(interruptClassification ? "Classifying" : "IngestingRoms");
                _clock.SetUtcNow(row.NextAttemptAtUtc ?? _clock.GetUtcNow().Add(new JobExecutionClaimOptions().LeaseDuration));
            }
            await using var host = Host(configure: RegisterProofs);
            await Runner(host, resolver, sourceFiles: copies.FileSystem, classifier: classifier)
                .RunAsync(job.Id, "redelivered", default);
        }

        await using var observed = _database.CreateContext();
        var saved = await observed.Set<UploadJobEntity>().SingleAsync();
        saved.Phase.ShouldBe(hasLooseCue ? "CompletedWithErrors" : "Completed",
            saved.GetErrors().LastOrDefault()?.Message);
        var outcomes = await observed.JobItems.ToDictionaryAsync(item => item.FileName);
        string knownPath = Path.Combine("known", "known.rom");
        outcomes[knownPath].SizeBytes.ShouldBe(3);
        if (!newMatch)
            outcomes[knownPath].Id.ShouldBe(JobItem.UploadIdentity(job.Id, JobItemKind.Rom, knownPath));
        outcomes[knownPath].Reason.ShouldBe(newMatch ? JobItemReason.NoCatalogMatch : JobItemReason.UnchangedSource);
        extractor.Extracted[Path.GetFileName(changed)].ShouldBe(dat ? 13 : 2);
        extractor.Extracted.GetValueOrDefault("known.zip").ShouldBe(newMatch ? 3 : 0);
        copies.Streams.Count(stream => stream.IsSource && stream.FaultName == "known.zip").ShouldBe(newMatch ? 1 : 0);
        if (!interruptSecondFallback)
            copiedBytes.ShouldBe(new FileInfo(changed).Length + (newMatch ? new FileInfo(known).Length : 0)
                + (colliding is null ? 0 : new FileInfo(colliding).Length));
        var expectedAttempts = new List<string> { "changed.rom" };
        if (newMatch)
            expectedAttempts.Add("known.rom");
        if (interruptSecondFallback)
        {
            expectedAttempts.Add("second.rom");
            extractor.Extracted["second.zip"].ShouldBe(3);
            outcomes[Path.Combine("later", "second", "second.rom")].Reason.ShouldBe(JobItemReason.NoCatalogMatch);
        }
        if (archivePathCollision)
        {
            expectedAttempts.Add("collision.rom");
            extractor.Extracted["changed.zip"].ShouldBe(1);
        }
        if (hasLooseCue)
        {
            expectedAttempts.Add("disc.cue");
            outcomes["disc.cue"].Error.ShouldBe("Processed by ordinary ROM intake.");
        }
        _attempts.ShouldBe(expectedAttempts, ignoreOrder: true);
        if (newMatch)
        {
            var evidence = _handler.ReceivedCalls().Select(call => call.GetArguments()[0]).OfType<IngestRomCommand>()
                .Single(command => command.OriginalFilename == "known.rom").PriorTracking.ShouldNotBeNull();
            evidence.RomId.ShouldBe(12);
            evidence.TitleIds.ShouldBe([41]);
        }

        void RegisterProofs(IServiceCollection services) => services.AddSingleton(index).AddSingleton(matches);
    }

    public enum MixedArchiveScenario
    {
        RomsOnly,
        DatsPreserveMatch,
        DatsAddMatch,
        InterruptedClassification,
        LostReceiptAcknowledgement,
        InterruptedSecondFallback,
        SourceGoesOffline,
        ArchivePathCollision
    }

    private static void WriteMember(ZipArchive zip, string path, ReadOnlySpan<byte> bytes)
    {
        using var member = zip.CreateEntry(path).Open();
        member.Write(bytes);
    }

    private sealed class MeasuredArchiveExtractor : IArchiveExtractor
    {
        private readonly ZipArchiveExtractor _inner = new();
        internal Dictionary<string, long> Extracted { get; } = new(StringComparer.Ordinal);
        public IReadOnlyList<string> SupportedExtensions => _inner.SupportedExtensions;
        public bool CanHandle(string filename) => _inner.CanHandle(filename);
        public IAsyncEnumerable<ArchiveEntry> EnumerateAsync(Stream archive, CancellationToken ct = default) =>
            _inner.EnumerateAsync(archive, ct);
        public Task<Stream> ExtractAsync(Stream archive, string path, CancellationToken ct = default) =>
            _inner.ExtractAsync(archive, path, ct);
        public async Task<IReadOnlyList<ExtractedEntry>> ExtractAllAsync(Stream archive, string target,
            IExtractionQuota quota, CancellationToken ct = default)
        {
            var entries = await _inner.ExtractAllAsync(archive, target, quota, ct);
            Extracted.Add(Path.GetFileName(((FileStream)archive).Name), entries.Sum(entry => entry.Size));
            return entries;
        }
    }
}
