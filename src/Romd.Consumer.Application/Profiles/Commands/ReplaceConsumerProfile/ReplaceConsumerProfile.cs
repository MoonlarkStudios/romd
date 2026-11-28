using ErrorOr;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Profiles;
using Romd.Application.Common.Security;
using Romd.Consumer.Application.Common.Persistence;
using Romd.Contracts.Common.Profiles;
using Romd.Contracts.Consumer.Account;

namespace Romd.Consumer.Application.Profiles.Commands.ReplaceConsumerProfile;

public sealed record ReplaceConsumerProfileCommand(ProfileAppearanceSelection Selection, RevisionPrecondition Precondition)
    : ICommand<ConsumerProfile>;

public sealed class ReplaceConsumerProfileCommandHandler(ICurrentUser currentUser, IConsumerProfileStore store,
    IConsumerSecurityTransaction transaction)
    : ICommandHandler<ReplaceConsumerProfileCommand, ConsumerProfile>
{
    public Task<ErrorOr<ConsumerProfile>> HandleAsync(ReplaceConsumerProfileCommand command, CancellationToken ct = default)
    {
        if (!currentUser.IsAuthenticated || currentUser.UserId is not { } userId)
            return Task.FromResult<ErrorOr<ConsumerProfile>>(ConsumerErrors.CurrentUserRequired());

        var selection = ProfileSelection.Parse(command.Selection);
        return selection.IsError
            ? Task.FromResult<ErrorOr<ConsumerProfile>>(selection.Errors)
            : transaction.ExecuteAsync(token => store.StageSaveAsync(userId, selection.Value, command.Precondition, token), ct);
    }
}
