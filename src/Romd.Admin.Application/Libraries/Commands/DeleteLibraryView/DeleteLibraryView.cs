using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Security;
using Romd.Contracts.Management.Libraries;
using Romd.Application.Common.Concurrency;

namespace Romd.Admin.Application.Libraries.Commands.DeleteLibraryView;

public sealed record DeleteLibraryViewCommand(int Id, RevisionPrecondition Condition) : ICommand<Success>;

public sealed class DeleteLibraryViewHandler(ILiveCuration store, ICurrentUser actor, IUnitOfWork work,
    ILogger<DeleteLibraryViewHandler> logger) : ICommandHandler<DeleteLibraryViewCommand, Success>
{
    public async Task<ErrorOr<Success>> HandleAsync(DeleteLibraryViewCommand input, CancellationToken ct = default)
    {
        if (actor.UserId is not Guid owner)
            return LiveCurationInput.Unauthorized();
        return await work.ExecuteInTransactionAsync<Success>(token =>
            store.DeleteViewStagedAsync(owner, input.Id, input.Condition, token), logger, ct);
    }
}
