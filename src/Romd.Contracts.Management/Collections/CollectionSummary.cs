namespace Romd.Contracts.Management.Collections;

public sealed record CollectionSummary
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public string? Description { get; init; }
    public string? SystemKey { get; init; }
    public string? CoverUrl { get; init; }
    public int ItemCount { get; init; }
    public bool IsSystem { get; init; }
    public string? Behavior { get; init; }
    public string? RefreshState { get; init; }
    public DateTimeOffset? LastRefreshedAt { get; init; }
    public int RuleCount { get; init; }
    public int PendingAddCount { get; init; }
    public int PendingRemoveCount { get; init; }
    public int SortOrder { get; init; }
    public DateTimeOffset CreatedAt { get; init; }
}
