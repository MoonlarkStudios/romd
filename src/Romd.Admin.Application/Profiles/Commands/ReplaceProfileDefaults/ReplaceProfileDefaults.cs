using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Profiles;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Management.Profiles;

namespace Romd.Admin.Application.Profiles.Commands.ReplaceProfileDefaults;

public sealed record ReplaceProfileDefaultsCommand(ProfileAppearanceSelection Selection, RevisionPrecondition Precondition)
    : ICommand<ProfileAppearanceDefaults>;

public sealed class ReplaceProfileDefaultsCommandHandler(IAdminProfileAppearanceStore store, IUnitOfWork work,
    ILogger<ReplaceProfileDefaultsCommandHandler> logger)
    : ICommandHandler<ReplaceProfileDefaultsCommand, ProfileAppearanceDefaults>
{
    public Task<ErrorOr<ProfileAppearanceDefaults>> HandleAsync(ReplaceProfileDefaultsCommand command,
        CancellationToken ct = default)
    {
        var selection = ProfileSelection.Parse(command.Selection);
        return selection.IsError
            ? Task.FromResult<ErrorOr<ProfileAppearanceDefaults>>(selection.Errors)
            : work.ExecuteInTransactionAsync(
                token => store.StageDefaultsAsync(selection.Value, command.Precondition, token), logger, ct);
    }
}
