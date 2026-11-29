using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Domain.Source.Rom;
using Romd.Infrastructure.Storage;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.MediaFacts;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class MediaReconciliationPublicationIntegrationTests
{
    private static readonly TimeSpan LockWaitTimeout = TimeSpan.FromSeconds(30);

    [Fact]
    public async Task Import_OverlappingTracksOfOneRetainedChd_BothCommitAndStageDemand()
    {
        byte[][] tracks = [Cartridge(17 * 2352), Cartridge(13 * 2352)];
        await using var first = database.CreateContext();
        var firstWork = new EfUnitOfWork(first);
        await using var firstMedia = new PublicationMedia(first, firstWork, new NativeToolOptions());
        var (roms, representation) = await SeedRetainedChdAsync(first, firstWork, firstMedia, tracks);
        await using var second = database.CreateContext();
        var secondWork = new EfUnitOfWork(second);
        await using var secondMedia = new PublicationMedia(second, secondWork, new NativeToolOptions());
        var firstExisting = await MediaTestServices.CreateRomRepository(first).GetByIdAsync(roms[0]);
        var secondExisting = await MediaTestServices.CreateRomRepository(second).GetByIdAsync(roms[1]);
        await second.Database.OpenConnectionAsync();
        int secondBackend = await second.Database.SqlQueryRaw<int>("""SELECT pg_backend_pid() AS "Value" """).SingleAsync();
        var firstHoldsPublicationLocks = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var secondWaitsForRepresentation = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        // The first publication holds its ROM row and the shared representation, then pauses before its demand decision.
        var firstImport = ImportCartridgeAsync(first, firstWork, firstMedia, tracks[0], firstExisting, async (_, _, _) =>
        {
            firstHoldsPublicationLocks.SetResult();
            await secondWaitsForRepresentation.Task;
        });
        await Task.WhenAny(firstHoldsPublicationLocks.Task, firstImport).WaitAsync(LockWaitTimeout);
        firstImport.IsCompleted.ShouldBeFalse();
        // The sibling publication holds its own ROM row and waits for the shared representation the first one holds.
        var secondImport = ImportCartridgeAsync(second, secondWork, secondMedia, tracks[1], secondExisting);
        await WaitForRepresentationLockAsync(secondBackend, representation, secondImport);
        secondWaitsForRepresentation.SetResult();

        var published = await Task.WhenAll(firstImport, secondImport).WaitAsync(LockWaitTimeout);

        published.ShouldAllBe(result => !result.IsError);
        await using var observer = database.CreateContext();
        await ShouldHaveReconciliationRowsAsync(observer, 2);
        (await observer.Set<MediaReconciliationSubjectEntity>().OrderBy(row => row.SubjectId).Select(row => row.SubjectId).ToArrayAsync()).ShouldBe(roms);
        (await observer.Set<MediaReconciliationRequestEntity>().Select(row => row.Cause).ToArrayAsync())
            .ShouldAllBe(cause => cause == nameof(MediaReconciliationCause.Import));
    }

    [Theory]
    [InlineData(2)]
    [InlineData(1)]
    public async Task StageAsync_RetainedChdOutsidePublicationLocks_StagesDemandWithoutTheLockedFactRead(int trackCount)
    {
        byte[][] tracks = [.. new[] { Cartridge(17 * 2352), Cartridge(13 * 2352) }.Take(trackCount)];
        var statements = new StatementRecorder();
        await using var db = new RomdDbContext(database.CreateOptions(builder => builder.AddInterceptors(statements)));
        var work = new EfUnitOfWork(db);
        await using var media = new PublicationMedia(db, work, new NativeToolOptions());
        var (roms, _) = await SeedRetainedChdAsync(db, work, media, tracks);

        await using (var transaction = await work.BeginTransactionAsync())
        {
            // The publisher's lock set: the subject row, then every representation and artifact file the subject owns.
            await MediaTestServices.CreateRomRepository(db).ListRepresentationsAsync(roms[0]);
            statements.Recording = true;
            (await ImportDemand(db, media).StageAsync(ImportOf(roms[0]))).IsError.ShouldBeFalse();
            statements.Recording = false;
            await work.FlushAsync();
            await transaction.CommitAsync();
        }

        statements.Commands.ShouldContain(command => command.Contains("pg_advisory_xact_lock", StringComparison.Ordinal));
        statements.Commands.ShouldNotContain(command => command.Contains("FOR NO KEY UPDATE", StringComparison.Ordinal));
        await using var observer = database.CreateContext();
        await ShouldHaveReconciliationRowsAsync(observer, 1);
    }

    /// <summary>One retained CD CHD whose BIN outputs each own a logical ROM; its CUE is a stored member file.</summary>
    private static async Task<(int[] Roms, int Representation)> SeedRetainedChdAsync(RomdDbContext db, IUnitOfWork work, PublicationMedia media,
        IReadOnlyList<byte[]> tracks)
    {
        byte[] cue = "FILE \"track1.bin\" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n"u8.ToArray();
        byte[] chd = new byte[4096];
        new Random(0x434844).NextBytes(chd);
        await using var cueTemp = await media.Staging.CreateAsync(new MemoryStream(cue));
        await using var chdTemp = await media.Staging.CreateAsync(new MemoryStream(chd));
        await using var stagedCue = await media.Files.StageAsync(cueTemp);
        await using var stagedChd = await media.Files.StageAsync(chdTemp);
        await using var transaction = await work.BeginTransactionAsync();
        var files = await media.Files.PublishAndFlushAsync(db, [stagedCue, stagedChd]);
        var (cueFile, chdFile) = (files[0].File, files[1].File);
        var facts = new MediaFactPublisher(db);
        var identities = tracks.Select(track => MediaFactFixtures.Identity(track)).ToArray();
        var roms = new int[tracks.Count];
        for (int index = 0; index < tracks.Count; index++)
            roms[index] = await facts.CreateLogicalAsync($"track{index + 1}.bin", identities[index], Guid.Empty, DateTimeOffset.UnixEpoch);
        var cdTracks = new List<RomCdTrack>();
        long frames = 0;
        foreach (var identity in identities)
        {
            int trackFrames = checked((int)(identity.Size / 2352));
            cdTracks.Add(new(cdTracks.Count + 1, frames, trackFrames, cdTracks.Count == 0 ? RomCdTrackKind.Mode2Raw : RomCdTrackKind.Audio));
            frames += (trackFrames + 3) / 4 * 4;
        }
        var cueIdentity = Cd(MediaFactFixtures.Identity(cue));
        var manifest = new RomReconstructionManifest.CdTracks(frames, cdTracks,
            [.. identities.Select((identity, index) => (RomCdFileMember)new RomCdBinMember($"track{index + 1}.bin", Cd(identity), Cd(identity), [index + 1])),
                new RomCdStoredMember("disc.cue", cueIdentity, RomCdStoredRole.Cue)]);
        var digest = MediaFactFixtures.Identity(chd).Sha1;
        var container = MediaFactFixtures.Chd(frames * 2448, 4 * 2448, 2448, [0, 0, 0, 0], digest, digest, [new(0x43485432, 1, "TRACK:1 TYPE:MODE2_RAW"u8)]);
        var proof = new RomRepresentationVerification(Guid.NewGuid(), chdFile.Sha256, chdFile.Size, new RomDecoderIdentity.Native(new("linux-x64", digest, 1)),
            "measured/test", "verifier/test", DateTimeOffset.UnixEpoch,
            [.. identities.Select((identity, index) => new RomMeasuredOutput(new RomOutputSelector.Member(index), identity))], container, digest, digest);
        var published = await facts.PublishAsync(chdFile.Id, container, manifest, proof,
            [.. roms.Select((rom, index) => new MediaOutputOwner(new RomOutputSelector.Member(index), rom, true))],
            [new(tracks.Count, cueFile.Id, cueFile.Sha256, cueFile.Size)]);
        await work.FlushAsync();
        await transaction.CommitAsync();
        return (roms, published.Id);

        static RomCdFileIdentity Cd(RomLogicalIdentity identity) => new(identity.Size, identity.Sha256, identity.Sha1, identity.Md5, identity.Crc32);
    }

    /// <summary>Observes the backend queued on the representation's advisory lock, so the interleaving is explicit rather than timed.</summary>
    private async Task WaitForRepresentationLockAsync(int backend, int representation, Task publication)
    {
        await using var observer = database.CreateContext();
        var deadline = DateTimeOffset.UtcNow + LockWaitTimeout;
        while (!await observer.Database.SqlQuery<bool>($"""
                   SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid = {backend} AND NOT granted AND locktype = 'advisory'
                       AND classid = CAST(9415 AS oid) AND objid = CAST({representation} AS oid) AND objsubid = 2) AS "Value"
                   """).SingleAsync())
        {
            publication.IsCompleted.ShouldBeFalse();
            (DateTimeOffset.UtcNow < deadline).ShouldBeTrue("The sibling publication never queued on the shared representation.");
            await Task.Delay(TimeSpan.FromMilliseconds(20));
        }
    }

    private sealed class StatementRecorder : DbCommandInterceptor
    {
        private readonly List<string> commands = [];
        public bool Recording { get; set; }
        public IReadOnlyList<string> Commands => commands;

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command, CommandEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default) => Record(command, result);

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command, CommandEventData eventData,
            InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default) => Record(command, result);

        public override ValueTask<InterceptionResult<object>> ScalarExecutingAsync(DbCommand command, CommandEventData eventData,
            InterceptionResult<object> result, CancellationToken cancellationToken = default) => Record(command, result);

        private ValueTask<T> Record<T>(DbCommand command, T result)
        {
            if (Recording)
                commands.Add(command.CommandText);
            return ValueTask.FromResult(result);
        }
    }
}
