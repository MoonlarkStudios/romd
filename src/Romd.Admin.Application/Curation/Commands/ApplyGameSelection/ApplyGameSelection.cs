using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Collections;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Common.Realtime;
using Romd.Admin.Application.Curation.Queries.PreviewGameSelection;
using Romd.Admin.Application.Curation.Queries.CaptureCatalogGames;
using Romd.Application.Common.Pagination;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Libraries.Queries.BrowseLibrary;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.Ids;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Application.Common.Security;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Libraries;
using Library = Romd.Domain.Libraries.Library;

namespace Romd.Admin.Application.Curation.Commands.ApplyGameSelection;

public sealed record ApplyGameSelectionCommand(ApplyGameSelectionRequest Request) : ICommand<LibraryPickSummary>;

public sealed class ApplyGameSelectionCommandHandler(ILibraryBrowser browser, IReferenceCatalogService catalog,
    IAuditContext audit, ILibraryRepository libraries, ICollectionRepository collections, IUnitOfWork unitOfWork,
    IAdminEventOutbox outbox, TimeProvider clock, CatalogCaptureService captures, ISelectionReceipts receipts, ILiveCuration selections,
    ILogger<ApplyGameSelectionCommandHandler> logger)
    : ICommandHandler<ApplyGameSelectionCommand, LibraryPickSummary>
{
    public async Task<ErrorOr<LibraryPickSummary>> HandleAsync(ApplyGameSelectionCommand command, CancellationToken ct = default)
    {
        if (command.Request.ReviewKey is not { Length: 32 })
            return Error.Validation("Selection.ReviewRequired", "Review the selection before saving.");
        var parsed = await SelectionInput.ReadAsync(new(command.Request.Selection, true, Catalog: command.Request.Catalog), catalog, audit.ActorId, ct);
        if (parsed.IsError)
            return parsed.Errors;

        var input = parsed.Value;
        var id = input.TargetId;
        // Determine lock order before acquiring any locks. Check this draft again under the graph guard.
        var baseline = input.IsCollection ? null : await libraries.GetByIdAsync(id, ct);
        if (!input.IsCollection && baseline is null)
            return LibraryErrors.NotFound();
        return await unitOfWork.ExecuteInTransactionAsync<LibraryPickSummary>(async token =>
        {
            var create = input.Catalog?.Create;
            string? intent = null;
            if (create is not null)
            {
                intent = KeysetCursor.Fingerprint("catalog.creation.v1", command.Request);
                var prior = await receipts.ReplayAsync(create.RequestId, audit.ActorId, intent, token);
                if (prior.IsError)
                    return prior.Errors;
                if (prior.Value is { } saved)
                    return saved;
                if (input.Catalog?.Handpicks is not null)
                {
                    baseline = await libraries.GetByIdAsync(input.TargetId, token);
                    if (baseline is null)
                        return LibraryErrors.NotFound();
                    await libraries.LockSelectionSourcesAsync(baseline.Configuration.CollectionInputs(), token);
                }
            }
            else if (input.IsCollection)
            {
                if (!await collections.LockForAppendStagedAsync(id, token))
                    return CollectionErrors.NotFound();
            }
            else
            {
                var sources = baseline!.Configuration.CollectionInputs();
                if (input.Source?.CollectionId is int existing)
                    sources = [.. sources, existing];
                await libraries.LockSelectionSourcesAsync(sources, token);
            }
            await libraries.LockLibraryGraphAsync(baseline?.Configuration.SourceLibraryId, token,
                baseline?.Configuration.LibraryInputs.Select(i => i.LibraryId).ToArray());

            // Publication may change Live shelf visibility without taking the graph guard.
            // Serialize it with the final review through the end of this transaction.
            if (create is null || input.Catalog?.Handpicks is not null)
                await libraries.LockSelectionAudiencesAsync(input.TargetId, input.IsCollection && create is null, token);
            if (input.Catalog?.Live is { } live && IdCoder.TryDecode(live.LibraryId, out int sourceLibrary))
                await libraries.LockSelectionAudiencesAsync(sourceLibrary, false, token);
            var checkedPlan = await (input with { LockLiveSelection = true }).PlanAsync(browser, captures, token);
            if (checkedPlan.IsError)
                return checkedPlan.Errors;
            var plan = checkedPlan.Value;
            if (plan.Preview.ReviewKey != command.Request.ReviewKey)
                return SelectionInput.Changed();
            if (!input.IsCollection && plan.Preview.Audiences.SelectMany(a => a.Exceptions)
                .Any(game => game.Reasons.Contains("RefusedClassification")))
                return Error.Validation("Selection.RefusedClassification", "Remove games with a refused classification before allowing this selection.");

            if (input.IsCollection)
            {
                if (plan.Write.SmartObservation is { } observation && !await collections.CanActivateSmartAsync(observation, token))
                    return SelectionInput.Changed();
                var now = clock.GetUtcNow();
                if (create is not null)
                {
                    var creation = await collections.AddStagedAsync(Domain.Collections.Collection.CreateNew(create.Name.Trim(), now), token);
                    await unitOfWork.FlushAsync(token);
                    id = creation.ReadAfterFlush().Id;
                }
                var revision = await collections.AppendStagedAsync(id, plan.Write, audit.ActorId, now, token);
                if (input.Catalog?.Live is { } consumed &&
                    !await selections.ConsumeStagedAsync(input.ActorId, consumed.Version, token))
                    return SelectionInput.Changed();
                var result = new LibraryPickSummary(revision.ToString(), await collections.CountItemsAsync(id, token),
                    create is null ? null : IdCoder.Encode(id));
                if (create is not null)
                {
                    receipts.Record(create.RequestId, audit.ActorId, intent!, result);
                    await unitOfWork.FlushAsync(token);
                }
                return result;
            }

            var library = await libraries.GetByIdAsync(id, token);
            if (library is null || library.MaterializationRevision != baseline!.MaterializationRevision ||
                input.Catalog is null && library.MaterializationRevision.ToString() != input.Revision)
                return SelectionInput.Changed();
            int? sourceId = input.Source?.CollectionId;
            if (plan.Source is { } source && sourceId is null)
            {
                if (source.Observation is { } version && !await collections.CanActivateSmartAsync(version, token))
                    return SelectionInput.Changed();

                // Flush for the generated ID. A failed link rolls back both the list and its items.
                var now = clock.GetUtcNow();
                var creation = await collections.AddStagedAsync(Domain.Collections.Collection.CreateNew(source.Preview.Name, now), token);
                await unitOfWork.FlushAsync(token);
                sourceId = creation.ReadAfterFlush().Id;
                var change = new SelectionWrite(source.Members, [], source.Members, [], source.Rules, [], [], [],
                    source.Preview.Behavior, source.Observation);
                await collections.AppendStagedAsync(sourceId.Value, change, audit.ActorId, now, token);
            }
            return await SavePicksAsync(library, plan, sourceId, token);
        }, logger, ct);
    }

    private async Task<ErrorOr<LibraryPickSummary>> SavePicksAsync(Library library, SelectionPlan plan,
        int? sourceId, CancellationToken ct)
    {
        var previous = library.Configuration;
        var configuration = plan.Write.Apply(previous);
        if (sourceId is int linkedId)
            configuration = configuration with { SourceCollectionIds = [.. previous.SourceCollectionIds, linkedId] };
        if (LibraryConfigurationValidator.Validate(configuration) is not null ||
            await libraries.ValidateConfigurationReferencesAsync(configuration, ct, library.Id) is not null)
            return LibraryErrors.InvalidConfiguration();

        library.UpdateConfiguration(library.Name, configuration, clock.GetUtcNow());
        await libraries.UpdateStagedAsync(library, ct);
        await unitOfWork.FlushAsync(ct);
        await libraries.InvalidateLiveDependentsAsync(library.Id, previous, configuration, ct);
        await outbox.EnqueueAsync(AdminRealtimeEventTypes.LibraryUpdated, library.ToUpdatedPayload(), ct);
        var saved = await libraries.GetByIdAsync(library.Id, ct);
        return saved is null ? LibraryErrors.NotFound() :
            new LibraryPickSummary(saved.MaterializationRevision.ToString(), configuration.IncludeTitleIds.Count,
                sourceId is int linked ? IdCoder.Encode(linked) : null);
    }
}
