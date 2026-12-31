using ErrorOr;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Common.Realtime;
using Romd.Application.Common.Concurrency;
using Romd.Application.Common.Content;
using Romd.Application.Common.Cqrs;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Contracts.Management.Libraries;
using Romd.Domain.Libraries;

using ContractLibrary = Romd.Contracts.Management.Libraries.Library;

using LibraryConfiguration = Romd.Domain.Libraries.LibraryConfiguration;

using Library = Romd.Domain.Libraries.Library;

namespace Romd.Admin.Application.Libraries.Commands.UpdateLibrary;

public sealed record UpdateLibraryCommand(
    int LibraryId,
    string Name,
    LibraryConfiguration? Configuration,
    bool? IsDefault, bool PreserveHandpicks = false, RevisionPrecondition? SetupPrecondition = null) : ICommand<ContractLibrary>;

public sealed record UpdateLibraryPicksCommand(int LibraryId, IReadOnlyList<int> Add, IReadOnlyList<int> Remove,
    RevisionPrecondition Precondition) : ICommand<LibraryPickSummary>;

public sealed class UpdateLibraryCommandHandler(IReferenceCatalogService referenceCatalog,
    ILibraryRepository libraryRepository,
    IAdminEventOutbox outbox,
    IUnitOfWork unitOfWork,
    ILogger<UpdateLibraryCommandHandler> logger,
    RomDeliveryPolicy deliveryPolicy,
    TimeProvider clock)
    : ICommandHandler<UpdateLibraryCommand, ContractLibrary>, ICommandHandler<UpdateLibraryPicksCommand, LibraryPickSummary>
{
    async Task<ErrorOr<LibraryPickSummary>> ICommandHandler<UpdateLibraryPicksCommand, LibraryPickSummary>.HandleAsync(
        UpdateLibraryPicksCommand command, CancellationToken ct)
    {
        if (command.Add.Count + command.Remove.Count is 0 or > 1000 ||
            command.Add.Concat(command.Remove).Distinct().Count() != command.Add.Count + command.Remove.Count)
            return Error.Validation("Libraries.InvalidPicks", "Choose between 1 and 1,000 different games.");

        // Prepare the source lock set from the saved draft. Recheck the same revision under
        // the graph lock before writing so another editor's rules or picks cannot be lost.
        var saved = await libraryRepository.GetByIdAsync(command.LibraryId, ct);
        if (saved is null)
            return LibraryErrors.NotFound();
        if (!command.Precondition.IsSatisfiedBy(saved.MaterializationRevision))
            return PicksChanged();
        if (!saved.HasValidConfiguration)
            return LibraryErrors.InvalidConfiguration();

        var config = saved.Configuration;
        var picks = config.IncludeTitleIds.ToHashSet();
        if (command.Add.Any(picks.Contains) || !command.Remove.All(picks.Contains) ||
            command.Add.Intersect(config.ExcludeTitleIds).Any())
            return Error.Conflict("Libraries.InvalidSelection", "Review existing picks and individual exclusions.");

        var changed = config with { IncludeTitleIds = [.. config.IncludeTitleIds.Except(command.Remove), .. command.Add] };
        var result = await SaveAsync(new(command.LibraryId, saved.Name, changed, null), saved.MaterializationRevision, ct);
        return result.IsError ? result.Errors :
            new LibraryPickSummary(result.Value.MaterializationRevision.ToString(), changed.IncludeTitleIds.Count);
    }

    private static Error PicksChanged() => Error.Custom(412, "Libraries.PreconditionFailed",
        "This draft changed. Refresh the game list before saving.");

    public async Task<ErrorOr<ContractLibrary>> HandleAsync(
        UpdateLibraryCommand command,
        CancellationToken ct = default)
    {
        var systemKeys = await referenceCatalog.GetSystemKeysAsync(ct);
        var receipt = await SaveAsync(command, null, ct);
        return receipt.IsError ? receipt.Errors : receipt.Value.ToContract(systemKeys, deliveryPolicy, setupOnly: command.SetupPrecondition is not null);
    }

    private async Task<ErrorOr<Library>> SaveAsync(UpdateLibraryCommand command, Guid? expectedRevision, CancellationToken ct)
    {
        if (command.SetupPrecondition is null && string.IsNullOrWhiteSpace(command.Name))
        {
            return LibraryErrors.NameRequired();
        }

        if (command.Configuration is not null
            && LibraryConfigurationValidator.Validate(command.Configuration) is not null)
        {
            return LibraryErrors.InvalidConfiguration();
        }

        if (command.Configuration is { } proposedConfig && (proposedConfig.Inputs().Any() || proposedConfig.InheritCollections))
            return Error.Validation("Libraries.CollectionRequired", "Choose collections or bundles to share games. Keep shelf layout local.");

        ErrorOr<Library> receipt;
        try
        {
            receipt = await unitOfWork.ExecuteInTransactionAsync<Library>(async token =>
            {
                if (command.Configuration is { } proposed && proposed.CollectionInputs().Length > 0)
                    await libraryRepository.LockSelectionSourcesAsync(proposed.CollectionInputs(), token);
                if (command.Configuration is { Bundles.Count: > 0 } linked)
                    await libraryRepository.LockBundlesAsync(linked.Bundles.Select(b => b.BundleId).ToArray(), token);
                await libraryRepository.LockLibraryGraphAsync(command.Configuration?.SourceLibraryId, token,
                    command.Configuration?.LibraryInputs.Select(i => i.LibraryId).ToArray());
                var library = await libraryRepository.GetByIdAsync(command.LibraryId, token);
                if (library is null)
                {
                    return LibraryErrors.NotFound();
                }

                if (expectedRevision.HasValue && library.MaterializationRevision != expectedRevision)
                    return PicksChanged();

                var previous = library.Configuration;
                // Full, unversioned edits from an older tab must never detach a newly linked bundle.
                if (command.SetupPrecondition is null && command.Configuration is { } replacement &&
                    previous.Bundles.Count > 0 && !previous.Bundles.Select(b => b.BundleId)
                        .SequenceEqual(replacement.Bundles.Select(b => b.BundleId)))
                    return Error.Conflict("Libraries.BundleChanged", "Review bundle changes in Composition and save the current draft.");
                // Catalog rules are edited only by the reviewed picker. A settings
                // edit must preserve the current server-owned filters and exceptions.
                var configuration = (command.Configuration ?? previous) with { CatalogRules = previous.CatalogRules };
                if (command.SetupPrecondition is { } condition)
                {
                    if (!condition.IsSatisfiedBy(library.MaterializationRevision))
                        return Error.Custom(412, "Libraries.PreconditionFailed", "This draft changed. Reload the saved setup before continuing.");
                    if (command.PreserveHandpicks || command.Configuration is null || command.IsDefault.HasValue)
                        return LibraryErrors.InvalidConfiguration();
                    var merged = LibrarySetup.Resolve(library, configuration);
                    if (merged.IsError)
                        return merged.Errors;
                    configuration = merged.Value;
                }
                if (configuration.IncludeMatchingGames && (!previous.IncludeMatchingGames ||
                    !previous.MatchingPlatformIds.SequenceEqual(configuration.MatchingPlatformIds) ||
                    !previous.MatchingGenres.SequenceEqual(configuration.MatchingGenres)))
                    return Error.Validation("Libraries.CollectionRequired", "Create a Dynamic collection to keep a filter updated.");
                if (configuration.Bundles.Count > 0 && await libraryRepository.HasDerivedLibrariesAsync(library.Id, token))
                    return Error.Conflict("Libraries.Dependents", "Rebuild dependent libraries before adding a bundle.");

                if (command.PreserveHandpicks && !await libraryRepository.PreservesHandpicksAsync(previous, configuration, token))
                    return Error.Conflict("Libraries.SelectionChanged", "The selections changed. Check handpicks against the collections again.");

                bool resetShelves = library.Configuration.InheritCollections != configuration.InheritCollections ||
                    (configuration.InheritCollections && library.Configuration.SourceLibraryId != configuration.SourceLibraryId);
                if (LibraryConfigurationValidator.Validate(configuration) is not null
                    || await libraryRepository.ValidateConfigurationReferencesAsync(configuration, token, command.LibraryId) is not null)
                {
                    return LibraryErrors.InvalidConfiguration();
                }

                var now = clock.GetUtcNow();
                library.UpdateConfiguration(command.SetupPrecondition is null ? command.Name : library.Name, configuration, now);
                if (command.IsDefault == true)
                {
                    library.MarkAsDefault(now);
                }
                else if (command.IsDefault == false && library.IsDefault)
                {
                    library.UnmarkAsDefault(now);
                }

                if (command.IsDefault == true)
                {
                    await libraryRepository.ClearDefaultAsync(token);
                }

                await libraryRepository.UpdateStagedAsync(library, token);
                if (command.Configuration is not null)
                {
                    await unitOfWork.FlushAsync(token);
                    await libraryRepository.InvalidateLiveDependentsAsync(library.Id, previous, configuration, token);
                }
                if (resetShelves)
                {
                    var shelves = await libraryRepository.ResetInheritedShelvesAsync(library.Id, token);
                    if (shelves.IsError)
                        return shelves.Errors;
                }
                await outbox.EnqueueAsync(
                    AdminRealtimeEventTypes.LibraryUpdated,
                    library.ToUpdatedPayload(),
                    token);
                // The store issues its own materialization revision when flushing a draft.
                // Return that exact validator while the transaction still owns the write.
                if (expectedRevision.HasValue || command.SetupPrecondition is not null)
                    return await libraryRepository.GetByIdAsync(library.Id, token) ??
                        throw new InvalidOperationException("The staged library was not found.");
                return library;
            }, logger, ct);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Failed to update library");
            return LibraryErrors.PersistenceFailed();
        }

        return receipt;
    }
}
