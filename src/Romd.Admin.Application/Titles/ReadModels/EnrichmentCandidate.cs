namespace Romd.Admin.Application.Titles.ReadModels;

/// <summary>
///     A title selected for bulk enrichment, with its projection-owned local-payload fact, when its last enrichment
///     outcome committed, and whether that outcome was a failed attempt.
/// </summary>
public sealed record EnrichmentCandidate(int TitleId, string Name, bool HasLocalPayload,
    DateTimeOffset? LastEnrichedAt = null, bool IsFailed = false);
