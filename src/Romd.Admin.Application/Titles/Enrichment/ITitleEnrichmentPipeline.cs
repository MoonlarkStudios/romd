using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Domain.Catalog;

namespace Romd.Admin.Application.Titles.Enrichment;

/// <summary>Shared metadata, artwork, materialization and storage lifecycle for one title.</summary>
public interface ITitleEnrichmentPipeline
{
    Task<MetadataExecutionOutcome> EnrichAsync(int titleId, int? platformId, JobContext context, TitleEnrichmentLockMode lockMode,
        bool artworkOnly = false);
}
