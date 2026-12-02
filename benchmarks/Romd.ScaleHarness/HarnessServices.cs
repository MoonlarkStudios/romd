using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Romd.Admin.Application.Export;
using Romd.Admin.Application.Common.Persistence;
using Romd.Admin.Application.Ingestion.Jobs;
using Romd.Admin.Application.Ingestion.Jobs.Queries.ExportJobItems;
using Romd.Admin.Application.Libraries;
using Romd.Admin.Application.Search;
using Romd.Admin.Application.Source.Rom;
using Romd.Admin.Application.Titles;
using Romd.Admin.Application.Titles.Matching;
using Romd.Application.Common.Security;
using Romd.Application.Common.Cqrs;
using Romd.Domain.Jobs;
using Romd.Consumer.Application.Browse;
using Romd.Persistence;
using Romd.Persistence.Catalog;
using Romd.Persistence.Repositories;
using Romd.Persistence.Search;
using Romd.Infrastructure.Catalog;
using Romd.Admin.Application.Catalog;
using Romd.Infrastructure.Source;
using Romd.Application.Common.Content;

namespace Romd.ScaleHarness;

/// <summary>
///     Minimal DI container mirroring the production persistence registration in
///     <c>Romd.Infrastructure.DependencyInjection.AddRomdPersistence</c>: same Npgsql configuration
///     (schema, history table, MaxBatchSize), same audit and search-document interceptors, plus the
///     harness-only SQL capture interceptor. Only the repositories exercised by the scenarios are
///     registered. A scenario that measures through its own interceptor or timed ports builds its own
///     container and adds them through <c>configure</c>.
/// </summary>
public static class HarnessServices
{
    public static ServiceProvider Build(string connectionString, Action<IServiceCollection>? configure = null)
    {
        var services = new ServiceCollection();

        services.AddLogging(builder => builder.SetMinimumLevel(LogLevel.Warning));
        services.AddSingleton(TimeProvider.System);
        services.AddSingleton<SqlCaptureInterceptor>();
        services.AddSingleton<SearchDocumentInterceptor>();
        services.AddScoped<IAuditContext, HarnessAuditContext>();
        services.AddScoped<AuditInterceptor>();

        services.AddDbContext<RomdDbContext>((sp, options) =>
        {
            PostgreSqlConfiguration.Configure(options, connectionString);
            options.UseOpenIddict();
            options.AddInterceptors(
                sp.GetRequiredService<AuditInterceptor>(),
                sp.GetRequiredService<SearchDocumentInterceptor>(),
                sp.GetRequiredService<SqlCaptureInterceptor>());
            options.AddInterceptors(sp.GetServices<IInterceptor>());
        });

        services.AddSingleton<IConsumerReleaseSelector, ConsumerReleaseSelector>();
        services.AddScoped<ITitleCreationStore, TitleRepository>();
        services.AddScoped<ITitleMatcher, TitleMatcher>();
        services.AddScoped<ISearchRepository, SearchRepository>();
        services.AddScoped<IExportRepository, ExportRepository>();
        services.AddScoped<IRomContentCatalog, RomContentCatalog>();
        services.AddScoped<IJobItemRepository, JobItemRepository>();
        services.AddScoped<IUnitOfWork, EfUnitOfWork>();
        services.AddScoped<IReadSnapshotTransactionFactory, EfReadSnapshotTransactionFactory>();
        services.AddScoped<IQueryHandler<ExportJobItemsQuery, JobItemExport>, ExportJobItemsQueryHandler>();
        services.AddScoped<ILibraryRepository, LibraryRepository>();
        services.AddScoped<ICatalogSourceSnapshotProvider, DatCatalogSourceSnapshotProvider>();
        services.AddScoped<ICatalogSourceSnapshotReader, CatalogSourceSnapshotReader>();
        services.AddScoped<IDiscSetProposalStore, DiscSetService>();
        services.AddScoped<ICatalogProjectionService, CatalogProjectionService>();
        services.AddScoped<IRomRepository, RomRepository>();
        services.AddScoped<ICatalogPayloadAssertionProvider, DatCatalogPayloadAssertionProvider>();
        services.AddScoped<ICatalogPayloadAssertionReader, CatalogPayloadAssertionReader>();
        services.AddScoped<ICatalogPayloadAssertionSynchronizer, CatalogPayloadAssertionSynchronizer>();
        services.AddScoped<ITitlePayloadAvailabilityProjection, TitlePayloadAvailabilityProjection>();

        configure?.Invoke(services);
        return services.BuildServiceProvider();
    }
}

/// <summary>Fixed synthetic actor so the production audit interceptor runs unchanged.</summary>
public sealed class HarnessAuditContext : IAuditContext
{
    public Guid ActorId => DeterministicDataset.SystemUserId;
    public bool IsSystem => true;
}
