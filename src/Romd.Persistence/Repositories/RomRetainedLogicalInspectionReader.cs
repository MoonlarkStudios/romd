using System.Data;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Romd.Admin.Application.Source.Rom;
using Romd.Persistence.Entities;
using Romd.Persistence.MediaFacts;

namespace Romd.Persistence.Repositories;

/// <summary>Reads exact immutable logical observations from one snapshot while refusing caller-only staged authority.</summary>
public sealed class RomRetainedLogicalInspectionReader(RomdDbContext context, DbContextOptions<RomdDbContext> readOptions) : IRomRetainedLogicalInspectionReader
{
    public async Task<ErrorOr<RomRetainedLogicalInspection?>> ReadAsync(Guid inspectionId, CancellationToken ct = default)
    {
        var read = await ReadManyAsync([inspectionId], ct);
        return read.IsError ? read.Errors : read.Value.SingleOrDefault();
    }
    public async Task<ErrorOr<IReadOnlyList<RomRetainedLogicalInspection>>> ReadManyAsync(IReadOnlyCollection<Guid> inspectionIds, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(inspectionIds);
        Guid[] ids = inspectionIds.Distinct().ToArray();
        ArgumentOutOfRangeException.ThrowIfGreaterThan(ids.Length, 256, nameof(inspectionIds));
        if (ids.Contains(Guid.Empty))
            return RomRetainedLogicalInspectionErrors.InvalidIdentity;
        if (ids.Length == 0)
            return Array.Empty<RomRetainedLogicalInspection>();
        var visible = await ReadSnapshotAsync(context, ids, ct);
        if (context.Database.CurrentTransaction is null || visible.IsError)
            return visible;
        await using var committed = new RomdDbContext(readOptions);
        if (context.Database.ProviderName != committed.Database.ProviderName || ReferenceEquals(context.Database.GetDbConnection(), committed.Database.GetDbConnection()))
            return RomRetainedLogicalInspectionErrors.Unavailable;
        var retained = await ReadSnapshotAsync(committed, ids, ct);
        if (retained.IsError)
            return retained.Errors;
        if (visible.Value.Count != retained.Value.Count || !visible.Value.Zip(retained.Value).All(pair => Same(pair.First, pair.Second)))
            return RomRetainedLogicalInspectionErrors.StagedChanges;
        return retained;
    }
    private static bool Same(RomRetainedLogicalInspection first, RomRetainedLogicalInspection second) =>
        first.RomId == second.RomId && first.Observation.Id == second.Observation.Id &&
        first.Observation.ObservedAt == second.Observation.ObservedAt && first.Observation.SameObservation(second.Observation);
    private static async Task<ErrorOr<IReadOnlyList<RomRetainedLogicalInspection>>> ReadSnapshotAsync(RomdDbContext db, Guid[] inspectionIds, CancellationToken ct)
    {
        await using var snapshot = db.Database.CurrentTransaction is null ? await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct) : null;
        if (snapshot is not null)
            await db.Database.ExecuteSqlRawAsync("SET TRANSACTION READ ONLY", ct);
        int[] romIds = await db.Database.SqlQuery<int>($"""SELECT DISTINCT "RomId" AS "Value" FROM romd."LogicalInspections" WHERE "Id" = ANY ({inspectionIds})""")
            .ToArrayAsync(ct);
        if (romIds.Length == 0)
            return Array.Empty<RomRetainedLogicalInspection>();
        if (db.ChangeTracker.Entries<RomFileEntity>().Any(entry => romIds.Contains(entry.Entity.Id) && entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted))
            return RomRetainedLogicalInspectionErrors.StagedChanges;
        try
        {
            var rows = await new LogicalInspectionReader(db).ReadInspectionsAsync(inspectionIds,
                db.Database.CurrentTransaction!.GetDbTransaction().IsolationLevel == IsolationLevel.ReadCommitted, ct);
            if (snapshot is not null)
                await snapshot.CommitAsync(ct);
            return rows.SelectMany(owner => owner.Value.Select(observation => new RomRetainedLogicalInspection(owner.Key, observation)))
                .OrderBy(row => row.Observation.Id).ToArray();
        }
        catch (InvalidDataException) { return RomRetainedLogicalInspectionErrors.Conflicting; }
    }
}
