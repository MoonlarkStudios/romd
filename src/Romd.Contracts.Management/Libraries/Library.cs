using Romd.Contracts.Management.Export;

namespace Romd.Contracts.Management.Libraries;

public sealed record Library
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    /// <summary>Attached collection IDs, populated by the library list query.</summary>
    public IReadOnlyList<string>? CollectionIds { get; init; }
    public LibraryConfiguration? Configuration { get; init; }
    /// <summary>Compact setup reads omit both individual ID lists. Supply the revision in If-Match to edit sources and limits.</summary>
    public string? Revision { get; init; }
    public int HandpickedCount { get; init; }
    public int ExcludedCount { get; init; }
    public int CatalogRuleCount { get; init; }
    public required string ConfigurationState { get; init; }
    public string? ConfigurationError { get; init; }
    /// <summary>Whether the bootstrap library has ever been published. Null for other libraries.</summary>
    public bool? StarterSetupComplete { get; init; }
    public required bool IsDefault { get; init; }
    public required bool NeedsMaterialization { get; init; }
    public DateTimeOffset? LastMaterializedAt { get; init; }
    public required int ItemCount { get; init; }
    /// <summary>Distinct games with owned releases in the published library. Null for unpublished or invalid libraries.</summary>
    public int? PublishedGameCount { get; init; }

    /// <summary>
    ///     The formats this library's export can be requested in: original, then the stored format of each of its systems.
    ///     An export binds a stored format where a file has it and falls back to the original otherwise.
    /// </summary>
    public required IReadOnlyList<ArchiveFormat> ExportFormats { get; init; }

    public required DateTimeOffset CreatedAt { get; init; }
    public DateTimeOffset? UpdatedAt { get; init; }
}
