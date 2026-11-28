using ErrorOr;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Security;
using Romd.Contracts.Consumer.Account;

namespace Romd.Consumer.Application.Profiles.Queries.GetConsumerProfile;

public sealed record GetConsumerProfileQuery : IQuery<ConsumerProfile>;

public sealed class GetConsumerProfileQueryHandler(ICurrentUser currentUser, IConsumerProfileStore store)
    : IQueryHandler<GetConsumerProfileQuery, ConsumerProfile>
{
    public async Task<ErrorOr<ConsumerProfile>> HandleAsync(GetConsumerProfileQuery query, CancellationToken ct = default)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } userId)
            return ConsumerErrors.CurrentUserRequired();
        return await store.GetAsync(userId, ct);
    }
}
