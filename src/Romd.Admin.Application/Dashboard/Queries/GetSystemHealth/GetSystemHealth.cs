using ErrorOr;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Security;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Source.Rom;
using Romd.Contracts.Management.Models;

namespace Romd.Admin.Application.Dashboard.Queries.GetSystemHealth;

public sealed record GetSystemHealthQuery(RomStatusCounts Counts) : IQuery<SystemHealth>;

public sealed class GetSystemHealthQueryHandler(
    ICurrentUser user,
    IJobRepository jobRepository)
    : IQueryHandler<GetSystemHealthQuery, SystemHealth>
{
    public async Task<ErrorOr<SystemHealth>> HandleAsync(GetSystemHealthQuery query, CancellationToken ct = default)
    {
        var stats = query.Counts;
        int failedJobCount = await jobRepository.CountFailedAsync(JobVisibility.ScopeFor(user), ct);

        return new SystemHealth
        {
            TotalRoms = stats.TotalRomFiles,
            IdentifiedCount = stats.IdentifiedCount,
            UnidentifiedCount = stats.UnidentifiedCount,
            RoutedCount = stats.CatalogedCount,
            UnroutedCount = stats.UnroutedCount,
            FailedJobCount = failedJobCount
        };
    }
}
