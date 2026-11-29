using ErrorOr;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Profiles;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Consumer.Account;

namespace Romd.Consumer.Application.Profiles;

public interface IConsumerProfileStore
{
    Task<ConsumerProfile> GetAsync(Guid userId, CancellationToken ct);
    Task<ProfileAppearanceCatalog> GetCatalogAsync(CancellationToken ct);
    Task<ErrorOr<ConsumerProfile>> StageSaveAsync(Guid userId, ProfileSelection selection,
        RevisionPrecondition precondition, CancellationToken ct);
}
