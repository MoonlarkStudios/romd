using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Source.Rom.Reconciliation;
using Romd.Infrastructure.Hashing;
using Romd.Infrastructure.Jobs;
using Romd.Infrastructure.Storage;
using Romd.Infrastructure.Tests.Storage;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Repositories;
using Romd.PostgreSql.TestSupport;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Persistence;

public sealed partial class MediaReconciliationPublicationIntegrationTests
{
    [Fact]
    public async Task Import_PrescreenedCartridge_CommitsOneNullLayoutInspectionAndOneDemandRequest()
    {
        await using var db = database.CreateContext();
        var work = new EfUnitOfWork(db);
        await using var media = new PublicationMedia(db, work, new NativeToolOptions());

        (await ImportCartridgeAsync(db, work, media, Cartridge(64 << 10))).IsError.ShouldBeFalse();

        await using var observer = database.CreateContext();
        var inspection = await PrescreenRows(observer).SingleAsync();
        inspection.Profile.ShouldBe("identity-prescreen/v1");
        inspection.InspectorBuild.ShouldBe("identity-prescreen/v1");
        inspection.HasLayout.ShouldBeFalse();
        (await observer.Set<MediaReconciliationRequestEntity>().SingleAsync()).Cause.ShouldBe(nameof(MediaReconciliationCause.Import));
        (await observer.Set<MediaReconciliationJobEntity>().CountAsync()).ShouldBe(1);
        media.ChildTrace.ShouldBeEmpty();
    }

    private static byte[] Cartridge(int length)
    {
        byte[] bytes = new byte[length];
        new Random(length).NextBytes(bytes);
        bytes.AsSpan(0x18, 8).Clear();
        bytes.AsSpan(16 * 2048, Math.Min(7, Math.Max(0, length - 16 * 2048))).Clear();
        return bytes;
    }

    private static async Task<ErrorOr.ErrorOr<Romd.Domain.Source.Rom.RomFile>> ImportCartridgeAsync(RomdDbContext db, Romd.Admin.Application.Common.Persistence.IUnitOfWork work,
        PublicationMedia media, byte[] bytes, Romd.Domain.Source.Rom.RomFile? existing = null)
    {
        await using var staged = await media.Staging.CreateAsync(new MemoryStream(bytes));
        var preparation = MediaInfrastructureTestServices.ManagedPreparation(new HashingService(),
            () => throw new InvalidOperationException("A cartridge import must not resolve media processing."), new MediaInfrastructureTestServices.EmptyReferences());
        await using var prepared = (await preparation.PrepareAsync(staged, "cartridge.bin")).Value.ShouldBeOfType<PreparedRom.WholeFile>();
        var publisher = MediaTestServices.CreatePublisher(db, media.Files, work, media.Composition.Registry, RomEncodingComposition.CreateRegistry(),
            new FileMutationLock(db), null, new JobAuditContext(), TimeProvider.System);
        return await publisher.PublishAsync(prepared, existing, true, (_, _, _) => Task.CompletedTask, _ => null, CancellationToken.None);
    }

    private static IQueryable<PrescreenRow> PrescreenRows(RomdDbContext db) => db.Database.SqlQueryRaw<PrescreenRow>("""
        SELECT "Profile", "InspectorBuild",
            ("NintendoPartitions" IS NOT NULL OR "HasPs2Boot" OR "PspVolumeBlocks" IS NOT NULL) AS "HasLayout"
        FROM romd."LogicalInspections"
        """);

    private sealed record PrescreenRow(string Profile, string InspectorBuild, bool HasLayout);
}
