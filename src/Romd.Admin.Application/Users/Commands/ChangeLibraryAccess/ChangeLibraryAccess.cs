using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Application.Common.Validation;
using Romd.Contracts.Management.Users;
using Romd.Domain.Identity;

namespace Romd.Admin.Application.Users.Commands.ChangeLibraryAccess;

public sealed record ChangeLibraryAccessCommand(Guid UserId, ChangeLibraryAccessRequest Change,
    RevisionPrecondition Precondition) : ICommand<UserLibraryAccess>;

public sealed class ChangeLibraryAccessCommandHandler(
    IUserLibraryAccessStore store, ILibraryRepository libraries, IUnitOfWork work, TimeProvider clock,
    ILogger<ChangeLibraryAccessCommandHandler> logger) : ICommandHandler<ChangeLibraryAccessCommand, UserLibraryAccess>
{
    public async Task<ErrorOr<UserLibraryAccess>> HandleAsync(ChangeLibraryAccessCommand command, CancellationToken ct = default)
    {
        if (command.UserId == SystemActor.UserId)
            return UserErrors.ProtectedUser("The ROMD system account cannot be edited.");
        var change = command.Change;
        if (!IdCoder.TryDecode(change.LibraryId, out var id))
            return UserErrors.InvalidLibraryId(change.LibraryId);

        try
        {
            return await work.ExecuteInTransactionAsync<UserLibraryAccess>(async token =>
            {
                var read = await store.ReadAsync(command.UserId, true, token);
                if (read.IsError)
                    return read.Errors;
                var current = read.Value.ToResponse();
                if (!command.Precondition.IsSatisfiedBy(current.Revision))
                    return LibraryAccessSnapshot.Changed();

                var grants = read.Value.Grants.Select(row => row.Id).ToHashSet();
                int? start = read.Value.StartingId;
                bool needsReplacement = change.Action == LibraryAccessAction.Remove && start == id && grants.Count > 1;
                if (!needsReplacement && change.ReplacementLibraryId is not null)
                    return InvalidReplacement();
                switch (change.Action)
                {
                    case LibraryAccessAction.Add:
                        if (!grants.Add(id))
                            return current;
                        var library = await libraries.GetByIdAsync(id, token);
                        if (library is null)
                            return UserErrors.LibraryNotFound();
                        if (!library.HasValidConfiguration)
                            return UserErrors.InvalidLibraryConfiguration();
                        start ??= id;
                        break;
                    case LibraryAccessAction.Remove:
                        if (!grants.Remove(id))
                            return current;
                        if (needsReplacement)
                        {
                            if (!IdCoder.TryDecode(change.ReplacementLibraryId, out var replacement) || !grants.Contains(replacement))
                                return InvalidReplacement();
                            start = replacement;
                        }
                        else if (grants.Count == 0)
                            start = null;
                        break;
                    case LibraryAccessAction.SetStarting:
                        if (!grants.Contains(id))
                            return FieldErrors.Validation("Users.NotMember", "Choose a library this person belongs to.", "libraryId");
                        if (start == id)
                            return current;
                        start = id;
                        break;
                    default:
                        return FieldErrors.Validation("Users.InvalidAction", "Choose a library access action.", "action");
                }

                var staged = await store.StageAsync(read.Value, grants.ToArray(), start, clock.GetUtcNow(), token);
                if (staged.IsError)
                    return staged.Errors;
                await work.FlushAsync(token);
                var result = await store.ReadAsync(command.UserId, false, token);
                return result.IsError ? result.Errors : result.Value.ToResponse();
            }, logger, ct);
        }
        catch (OperationCanceledException) { throw; }
        catch (Exception ex)
        {
            logger.LogError(ex, "Failed to change library access for {UserId}", command.UserId);
            return UserErrors.PersistenceFailed();
        }
    }

    private static Error InvalidReplacement() => FieldErrors.Validation("Users.InvalidReplacement",
        "Choose a remaining library as the new starting library when removing the current one.", "replacementLibraryId");
}
