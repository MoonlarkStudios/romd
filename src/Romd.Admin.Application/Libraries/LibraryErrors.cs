using ErrorOr;

namespace Romd.Admin.Application.Libraries;

public static class LibraryErrors
{
    public static Error NotFound() =>
        Error.NotFound("Libraries.NotFound", "Library not found.");

    public static Error NameRequired() =>
        Error.Validation("Libraries.NameRequired", "Name is required.");

    public static Error InvalidConfiguration() =>
        Error.Validation("Libraries.InvalidConfiguration", "Library configuration is invalid.");

    public static Error DefaultLibraryUndeletable() =>
        Error.Conflict(
            "Libraries.DefaultLibraryUndeletable",
            "Cannot delete the default library. Assign another library as default or clear the flag first.");

    public static Error SourceUnavailable() =>
        Error.Conflict("Libraries.SourceUnavailable", "Choose a valid source outside this library’s descendants. To use an unpublished source, choose Live rules.");

    public static Error SourceInUse() =>
        Error.Conflict("Libraries.SourceInUse", "Change the source of dependent libraries before deleting this library.");

    public static Error PersistenceFailed() =>
        Error.Failure("Libraries.PersistenceFailed", "Library operation failed.");

    public static Error PublicationReviewExpired() =>
        Error.Conflict("Libraries.PublicationReviewExpired", "The library changed. Review publication changes again.");

    public static Error MaterializationInputsChanging() =>
        Error.Conflict("Libraries.MaterializationInputsChanging", "Library inputs are changing. Try again.");
}
