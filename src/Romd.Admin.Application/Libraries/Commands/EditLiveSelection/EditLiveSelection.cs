using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Security;
using Romd.Contracts.Management.Libraries;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Ids;
using Romd.Application.Common.ReferenceCatalog;

namespace Romd.Admin.Application.Libraries.Commands.EditLiveSelection;

public sealed record EditLiveSelectionCommand(EditLiveSelectionRequest Change, RevisionPrecondition Condition)
    : ICommand<LiveSelectionReceipt>;

public sealed class EditLiveSelectionHandler(ILiveCuration store, ICurrentUser actor, IReferenceCatalogService catalog,
    IUnitOfWork work, ILogger<EditLiveSelectionHandler> logger)
    : ICommandHandler<EditLiveSelectionCommand, LiveSelectionReceipt>
{
    public async Task<ErrorOr<LiveSelectionReceipt>> HandleAsync(EditLiveSelectionCommand input, CancellationToken ct = default)
    {
        if (actor.UserId is not Guid owner)
            return LiveCurationInput.Unauthorized();
        var request = input.Change;
        var filters = await LiveCurationInput.ResolveAsync(catalog, request.LibraryId, request.Definition, ct);
        if (filters.IsError)
            return filters.Errors;
        var encoded = request.TitleIds ?? [];
        bool valid = request.Action switch
        {
            LiveSelectionAction.Include or LiveSelectionAction.Exclude or LiveSelectionAction.Restore => encoded.Length is >= 1 and <= 48,
            LiveSelectionAction.Range => encoded.Length == 2,
            LiveSelectionAction.All or LiveSelectionAction.KeepMatching or LiveSelectionAction.Clear => encoded.Length == 0,
            _ => false
        };
        if (!valid || (request.Replace && request.Action is not
            (LiveSelectionAction.Include or LiveSelectionAction.Range or LiveSelectionAction.All)))
            return LiveCurationInput.Invalid();
        var ids = new int[encoded.Length];
        for (int i = 0; i < ids.Length; i++)
            if (!IdCoder.TryDecode(encoded[i], out ids[i]))
                return LiveCurationInput.Invalid();
        if (ids.Distinct().Count() != ids.Length)
            return LiveCurationInput.Invalid();

        return await work.ExecuteInTransactionAsync<LiveSelectionReceipt>(token =>
            store.EditStagedAsync(owner, filters.Value, request, ids, input.Condition, token), logger, ct);
    }
}
