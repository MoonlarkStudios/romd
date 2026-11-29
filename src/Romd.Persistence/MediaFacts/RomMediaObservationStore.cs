using ErrorOr;
using Romd.Admin.Application.Source.Rom;
using Romd.Domain.Source.Rom;

namespace Romd.Persistence.MediaFacts;

/// <summary>Publishes immutable raw facts in the caller transaction. The caller owns the single subject demand decision.</summary>
public sealed class RomMediaObservationStore : IRomMediaObservationStore
{
    private readonly RomdDbContext _context;
    public RomMediaObservationStore(RomdDbContext context) => this._context = context;
    public async Task<ErrorOr<Success>> StageAsync(int romId, RomRetainedMeasurement retained, RomLogicalInspection observation, CancellationToken ct = default)
    {
        var result = await new LogicalInspectionFactWriter(_context).StageAsync(romId, retained, observation, ct);
        return result.IsError ? result.Errors : Result.Success;
    }
}
