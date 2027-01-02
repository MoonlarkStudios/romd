using Microsoft.EntityFrameworkCore;
using Romd.Consumer.Application.Libraries;
using Romd.Domain.Libraries;

namespace Romd.Persistence.Queries;

public sealed class ConsumerLibraryDirectoryReader(RomdDbContext context) : IConsumerLibraryDirectoryReader
{
    private static readonly string ValidConfigurationState = LibraryConfigurationState.Valid.ToString();

    public async Task<LibraryDirectoryData> ListLibrariesAsync(
        Guid userId, int? afterId, bool afterStarting, int take, CancellationToken ct)
    {
        var query = from user in context.Users
                    where user.Id == userId && user.LibraryId != null
                    from library in context.Libraries
                    where (library.Id == user.LibraryId || context.AdditionalLibraryMemberships.Any(
                              row => row.UserId == user.Id && row.LibraryId == library.Id)) &&
                          library.ConfigurationState == ValidConfigurationState &&
                          !(library.NeedsMaterialization && library.LastMaterializedAt == null)
                    select new { library.Id, library.Name, IsStarting = user.LibraryId == library.Id };
        if (afterId.HasValue)
            query = query.Where(item => !item.IsStarting && (afterStarting || item.Id > afterId.Value));

        var rows = await query.OrderByDescending(item => item.IsStarting).ThenBy(item => item.Id)
            .Take(take).Select(item => new LibraryChoiceData(item.Id, item.Name, item.IsStarting)).ToListAsync(ct);
        bool hasMembership = rows.Count > 0 || await context.Users.AnyAsync(user => user.Id == userId && user.LibraryId != null, ct);
        return new LibraryDirectoryData(hasMembership, rows);
    }
}
