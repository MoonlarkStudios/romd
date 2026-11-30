using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Domain.Source.Rom;
using Romd.Media.TestSupport;
using Romd.Persistence;
using Romd.Persistence.MediaFacts;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Storage;

public sealed partial class MediaReconciliationEncodingTests
{
    [Theory]
    [InlineData(1)]
    [InlineData(4)]
    [InlineData(12)]
    public async Task Acquire_RetainedHistoricalBuilds_ReadsTheCapturedInspectionsInOneSnapshotWithConstantQueries(int historicalBuilds)
    {
        await using var database = PostgreSqlTestDatabase.Create();
        await using var f = CreateFixture(false, null);
        byte[] original = SyntheticNintendoIso.GameCube();
        var source = f.Original(original, "disc.iso", MediaReconciliationSourceRole.Whole, 1);
        var current = await f.InspectAsync(original);
        var historical = Enumerable.Range(1, historicalBuilds).Select(build => new RomLogicalInspection(Guid.NewGuid(), current.Identity, current.Profile,
            $"older-original-inspector-{build}", current.ObservedAt.AddDays(-build), current.Prefix, new RomNintendoLayoutFacts(build, build, 0))).ToArray();
        Guid[] captured = await SeedRetainedInspectionsAsync(database, source, [current, .. historical]);
        var commands = new RetainedInspectionCommands();
        await using var db = new RomdDbContext(database.CreateOptions(options => options.AddInterceptors(commands)));
        var reader = new RomRetainedLogicalInspectionReader(db, database.CreateOptions());

        var acquired = await f.Encoding(f.Profile, reader).AcquireAsync(f.Attempt("gamecube-disc", new([source], null, captured, null)));

        acquired.IsError.ShouldBeFalse(acquired.IsError ? acquired.FirstError.ToString() : null);
        await acquired.Value.DisposeAsync();
        // One read-only snapshot and a fixed set of reads, whatever the number of retained decoder builds.
        commands.Snapshots.ShouldBe(1);
        commands.Reads.Count.ShouldBe(3);
        commands.RowsRead.ShouldBeLessThanOrEqualTo(captured.Length + 1);
    }

    private static async Task<Guid[]> SeedRetainedInspectionsAsync(PostgreSqlTestDatabase database, MediaReconciliationInput.Logical source,
        IReadOnlyList<RomLogicalInspection> inspections)
    {
        var identity = source.Output.Identity;
        await using var db = database.CreateContext();
        db.Files.Add(new() { Id = source.Graph.FileId, Sha256 = source.Graph.ArtifactSha256, Size = source.Graph.ArtifactSize, SizeOnDisk = source.Graph.ArtifactSize });
        await db.SaveChangesAsync();
        await using var transaction = await db.Database.BeginTransactionAsync();
        var publisher = new MediaFactPublisher(db);
        int romId = await publisher.CreateLogicalAsync("disc.iso", identity, Guid.Empty, DateTimeOffset.UnixEpoch);
        romId.ShouldBe(source.Output.RomId!.Value);
        var proof = new RomRepresentationVerification(Guid.NewGuid(), identity.Sha256, identity.Size, new RomDecoderIdentity.Managed("retained-hasher"),
            "identity/v1", "fixture", DateTimeOffset.UnixEpoch, [new(RomOutputSelector.Whole.Instance, identity)], RomContainerFacts.Identity.Instance);
        var published = await publisher.PublishAsync(source.Graph.FileId, RomContainerFacts.Identity.Instance, RomReconstructionManifest.WholeFile.Instance,
            proof, [new(RomOutputSelector.Whole.Instance, romId, true)], []);
        var receipt = new RomRetainedMeasurement(published.Id, published.Outputs.Single().Id, published.FileId, published.Verifications.Single().Id);
        var store = new RomMediaObservationStore(db);
        foreach (var inspection in inspections)
            (await store.StageAsync(romId, receipt, inspection)).IsError.ShouldBeFalse();
        await db.SaveChangesAsync();
        await transaction.CommitAsync();
        return inspections.Select(inspection => inspection.Id).ToArray();
    }

    private sealed class RetainedInspectionCommands : DbCommandInterceptor
    {
        public List<(string Text, int ReadCount)> Reads { get; } = [];
        public int Snapshots { get; private set; }

        // ReadCount includes the final Read() call that reports the end of each fully read result.
        public int RowsRead => Reads.Sum(command => command.ReadCount - 1);

        public override InterceptionResult DataReaderDisposing(DbCommand command, DataReaderDisposingEventData eventData, InterceptionResult result)
        {
            Reads.Add((command.CommandText, eventData.ReadCount));
            return base.DataReaderDisposing(command, eventData, result);
        }

        public override ValueTask<int> NonQueryExecutedAsync(DbCommand command, CommandExecutedEventData eventData, int result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("SET TRANSACTION READ ONLY", StringComparison.Ordinal))
                Snapshots++;
            return base.NonQueryExecutedAsync(command, eventData, result, cancellationToken);
        }
    }
}
