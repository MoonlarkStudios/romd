using Microsoft.EntityFrameworkCore;
using Romd.Application.Common.Concurrency;
using Romd.Persistence;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Source;

public sealed partial class CatalogProjectionServiceTests
{
    [Fact]
    public async Task RebuildPlatformForRequestAsync_TopologyFenceHeld_ThrowsBusy()
    {
        await using var blocker = CreateDb();
        await using var hold = await blocker.Database.BeginTransactionAsync();
        await CatalogTopologyFence.AcquireAsync(blocker, default);
        await using var request = CreateDb();
        request.Database.SetCommandTimeout(12);

        await Should.ThrowAsync<CatalogTopologyBusyException>(
            () => CreateService(request).RebuildPlatformForRequestAsync(PlatformId));
    }
}
