using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Security;
using Romd.Contracts.Management.Libraries;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Ids;

namespace Romd.Admin.Application.Libraries.Commands.ManageLibraryView;

public sealed record ManageLibraryViewCommand(string? LibraryId, int? ViewId, string Name, LibraryViewDefinition? Definition,
    RevisionPrecondition? Condition) : ICommand<SavedLibraryView>;

public sealed class ManageLibraryViewHandler(ILiveCuration store, ICurrentUser actor, IUnitOfWork work,
    ILogger<ManageLibraryViewHandler> logger) : ICommandHandler<ManageLibraryViewCommand, SavedLibraryView>
{
    public async Task<ErrorOr<SavedLibraryView>> HandleAsync(ManageLibraryViewCommand input, CancellationToken ct = default)
    {
        if (actor.UserId is not Guid owner)
            return LiveCurationInput.Unauthorized();
        if (string.IsNullOrWhiteSpace(input.Name) || input.Name.Trim().Length > 80)
            return Error.Validation("Libraries.ViewName", "Use a name between 1 and 80 characters.");
        bool create = input.ViewId is null;
        var validLibrary = IdCoder.TryDecode(input.LibraryId, out int library);
        if ((create && !validLibrary) || ((create || input.Definition is not null) && !LiveCurationInput.Valid(input.Definition)))
            return LiveCurationInput.Invalid();
        return await work.ExecuteInTransactionAsync<SavedLibraryView>(token => store.SaveViewStagedAsync(owner,
            create ? library : null, input.ViewId, input.Name.Trim(), input.Definition, input.Condition, token), logger, ct);
    }
}
