using Romd.Contracts.Management.Models;
using Romd.Host.Endpoints;

namespace Romd.Hosting;

public static class RomdAdminEndpointRouteExtensions
{
    public static RouteGroupBuilder MapRomdAdminHttp(this RouteGroupBuilder api, ServerInfo serverInfo)
    {
        // Any admin route that fails to declare its own authorization decision is denied for
        // anonymous callers (docs/decisions/api-contract-policy.md, "Protected By Default").
        // The authorization-inventory test additionally requires every /api route to carry a
        // named policy or an explicit AllowAnonymous, so this fallback never decides silently.
        api.RequireAuthorization();
        api.WithRomdParameterValidation();

        api.MapAuthEndpoints();
        api.MapUserEndpoints();
        api.MapLibraryEndpoints();
        api.MapLiveCurationEndpoints();
        api.MapUploadEndpoints();
        api.MapJobEndpoints();
        api.MapDatEndpoints();
        api.MapAdminDiscSetEndpoints();
        api.MapAdminOriginalDiscLayoutEndpoints();
        api.MapRomEndpoints();
        api.MapPlatformEndpoints();
        api.MapSystemSetupEndpoints();
        api.MapTitleEndpoints();
        api.MapTrackedCollectionEndpoints();
        api.MapCollectionEndpoints();
        api.MapBundleEndpoints();
        api.MapEnrichmentEndpoints();
        api.MapExportEndpoints();
        api.MapSearchEndpoints();
        api.MapCatalogEndpoints();
        api.MapDatCatalogEnrollmentEndpoints();
        api.MapAdminEndpoints();
        api.MapMediaReconciliationEndpoints();
        api.MapMetadataProviderEndpoints();
        api.MapArtworkCurationEndpoints();
        api.MapProviderMatchEndpoints();
        api.MapDashboardEndpoints();
        api.MapServerInfoEndpoint(serverInfo);
        api.MapSignInMessageEndpoints();
        api.MapAdminProfileAppearanceEndpoints();
        api.MapSystemEndpoints();
        api.MapDiagnosticsEndpoints();

        api.MapReferenceCatalogEndpoints(admin: true);
        api.MapConsumerWebAppRegistrationEndpoints();
        return api;
    }
}
