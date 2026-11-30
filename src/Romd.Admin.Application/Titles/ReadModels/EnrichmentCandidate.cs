namespace Romd.Admin.Application.Titles.ReadModels;

/// <summary>
///     A title selected for bulk enrichment, with its projection-owned local-payload fact and when its last enrichment
///     outcome committed.
/// </summary>
public sealed record EnrichmentCandidate(int TitleId, string Name, bool HasLocalPayload,
    DateTimeOffset? LastEnrichedAt = null);
