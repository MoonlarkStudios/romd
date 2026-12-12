using ErrorOr;
using Romd.Admin.Application.Source.Rom;
using Romd.Application.Common.Cqrs;

namespace Romd.Admin.Application.Dashboard.Queries.GetRomStatusCounts;

public sealed record GetRomStatusCountsQuery : IQuery<RomStatusCounts>;

public sealed class GetRomStatusCountsQueryHandler(IRomRepository romRepository)
    : IQueryHandler<GetRomStatusCountsQuery, RomStatusCounts>
{
    public async Task<ErrorOr<RomStatusCounts>> HandleAsync(GetRomStatusCountsQuery query, CancellationToken ct = default) =>
        await romRepository.GetStatusCountsAsync(ct);
}
