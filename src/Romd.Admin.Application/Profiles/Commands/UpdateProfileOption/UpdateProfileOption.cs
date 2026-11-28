using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Profiles;
using Romd.Contracts.Management.Profiles;

namespace Romd.Admin.Application.Profiles.Commands.UpdateProfileOption;

public sealed record UpdateProfileOptionCommand(int Id, ProfileOptionState? State, RevisionPrecondition Precondition)
    : ICommand<AdminProfileOption>;

public sealed class UpdateProfileOptionCommandHandler(IAdminProfileAppearanceStore store, IUnitOfWork work,
    ILogger<UpdateProfileOptionCommandHandler> logger) : ICommandHandler<UpdateProfileOptionCommand, AdminProfileOption>
{
    public Task<ErrorOr<AdminProfileOption>> HandleAsync(UpdateProfileOptionCommand command, CancellationToken ct = default)
    {
        if (command.State is not (ProfileOptionState.Published or ProfileOptionState.Retired))
            return Task.FromResult<ErrorOr<AdminProfileOption>>(
                ProfileAppearanceErrors.Invalid("state", "Choose Published or Retired."));
        return work.ExecuteInTransactionAsync(
            token => store.StageStateAsync(command.Id, command.State.Value, command.Precondition, token), logger, ct);
    }
}
