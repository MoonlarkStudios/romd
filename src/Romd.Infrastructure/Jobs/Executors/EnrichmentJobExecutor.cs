using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Titles.Enrichment;
using Romd.Domain.Catalog;
using Romd.Domain.Jobs;

namespace Romd.Infrastructure.Jobs.Executors;

public sealed class EnrichmentJobExecutor(ITitleEnrichmentPipeline pipeline, TimeProvider clock) : IJobExecutor<EnrichmentJob>
{
    public async Task ExecuteAsync(EnrichmentJob job, JobContext context)
    {
        var outcome = await pipeline.EnrichAsync(job.TitleId, job.PlatformId, context,
            TitleEnrichmentLockMode.Session, job.ArtworkOnly);
        if (outcome == MetadataExecutionOutcome.Failed && context.DeferredUntil is null)
            job.RecordError(job.SourceFilename, "All metadata providers failed.", clock.GetUtcNow());
    }
}
