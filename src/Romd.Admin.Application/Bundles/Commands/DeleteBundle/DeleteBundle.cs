using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Cqrs;

namespace Romd.Admin.Application.Bundles.Commands.DeleteBundle;

public sealed record DeleteBundleCommand(int Id, RevisionPrecondition Condition) : ICommand<Deleted>;

public sealed class DeleteBundleCommandHandler(IBundleRepository bundles, IUnitOfWork unitOfWork,
    ILogger<DeleteBundleCommandHandler> logger) : ICommandHandler<DeleteBundleCommand, Deleted>
{
    public Task<ErrorOr<Deleted>> HandleAsync(DeleteBundleCommand command, CancellationToken ct = default) =>
        unitOfWork.ExecuteInTransactionAsync<Deleted>(async token =>
        {
            var locked = await bundles.LockAsync(command.Id, [], command.Condition, token);
            if (locked.IsError)
                return locked.Errors;
            return await bundles.DeleteStagedAsync(command.Id, token);
        }, logger, ct);
}
