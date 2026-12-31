using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Common.Realtime;
using Romd.Admin.Application.Libraries;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Security;
using Romd.Application.Common.Validation;
using Romd.Contracts.Management.Bundles;

namespace Romd.Admin.Application.Bundles.Commands.SaveBundle;

public sealed record SaveBundleCommand(SaveBundleRequest Request, int? Id = null, RevisionPrecondition? Condition = null)
    : ICommand<BundleDetail>;

public sealed class SaveBundleCommandHandler(IBundleRepository bundles, IBundlePlanner planner, IAuditContext audit,
    ILibraryRepository libraries, IAdminEventOutbox outbox, IUnitOfWork unitOfWork, TimeProvider clock,
    ILogger<SaveBundleCommandHandler> logger) : ICommandHandler<SaveBundleCommand, BundleDetail>
{
    public async Task<ErrorOr<BundleDetail>> HandleAsync(SaveBundleCommand command, CancellationToken ct = default)
    {
        if (command.Request.ReviewKey is not { Length: 32 })
            return FieldErrors.Validation("Bundles.ReviewRequired", "Review this bundle before saving.", "reviewKey");
        var parsed = BundleChange.Read(command.Id, command.Request.Name, command.Request.CollectionIds);
        if (parsed.IsError)
            return parsed.Errors;

        var change = parsed.Value;
        return await unitOfWork.ExecuteInTransactionAsync<BundleDetail>(async token =>
        {
            var locked = await bundles.LockAsync(change.BundleId, change.CollectionIds, command.Condition, token);
            if (locked.IsError)
                return locked.Errors;
            var plan = await planner.PlanBundleAsync(change, audit.ActorId, token);
            if (plan.IsError)
                return plan.Errors;
            var preview = plan.Value.Preview;
            if (preview.ReviewKey != command.Request.ReviewKey)
                return BundleErrors.Changed();

            var now = clock.GetUtcNow();
            var saved = await bundles.SaveStagedAsync(change, now, audit.ActorId, token);
            await unitOfWork.FlushAsync(token);
            if (plan.Value.LinkedLibraries.Length > 0 && (preview.Added.Count > 0 || preview.Removed.Count > 0))
            {
                await bundles.InvalidateStagedAsync(plan.Value.LinkedLibraries, preview.Removed.Count > 0, now, token);
                foreach (var libraryId in plan.Value.LinkedLibraries)
                {
                    var updated = await libraries.GetByIdAsync(libraryId, token);
                    if (updated is null)
                        return BundleErrors.Changed();
                    await outbox.EnqueueAsync(AdminRealtimeEventTypes.LibraryUpdated, updated.ToUpdatedPayload(), token);
                }
            }
            return await bundles.GetAsync(saved.ReadIdAfterFlush(), token);
        }, logger, ct);
    }
}
