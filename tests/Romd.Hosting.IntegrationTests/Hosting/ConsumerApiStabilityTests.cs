using System.Text.Json;
using Shouldly;
using Xunit;

namespace Romd.Hosting.IntegrationTests.Hosting;

/// <summary>
///     Enforces the stability tiers
///     (docs/decisions/consumer-api-stability.md, "Two Stability Tiers") over the live documents:
///     every consumer operation declares a tier, the stable operations are exactly the reviewed
///     inventory below, and the admin document carries no tiers.
/// </summary>
public sealed class ConsumerApiStabilityTests(ApiContractPolicyGuardrailTests.LiveOpenApiDocuments documents)
    : IClassFixture<ApiContractPolicyGuardrailTests.LiveOpenApiDocuments>
{
    private const string StabilityExtension = "x-stability";

    /// <summary>
    ///     Every stable consumer operation. Adding one is a compatibility promise to independent
    ///     clients and takes review.
    /// </summary>
    private static readonly string[] StableOperations =
    [
        "GET /api/releases/{releaseId}/access",
        "GET /api/server/identity"
    ];

    [Fact]
    public void ConsumerOpenApi_EveryOperation_DeclaresStabilityTier()
    {
        string[] undeclared =
        [
            .. Operations("consumer")
                .Where(operation => Tier(operation.Definition) is not ("stable" or "experimental"))
                .Select(operation => operation.Key)
        ];

        undeclared.ShouldBeEmpty();
    }

    [Fact]
    public void ConsumerOpenApi_StableOperations_AreTheReviewedInventory()
    {
        string[] stable =
        [
            .. Operations("consumer")
                .Where(operation => Tier(operation.Definition) == "stable")
                .Select(operation => operation.Key)
                .Order(StringComparer.Ordinal)
        ];

        stable.ShouldBe(StableOperations);
    }

    [Fact]
    public void AdminOpenApi_Operations_CarryNoStabilityTier()
    {
        Operations("admin")
            .Where(operation => operation.Definition.TryGetProperty(StabilityExtension, out _))
            .Select(operation => operation.Key)
            .ShouldBeEmpty();
    }

    private IEnumerable<(string Key, JsonElement Definition)> Operations(string host) =>
        ApiContractPolicyRules.Members(documents.Documents[host].RootElement, "paths")
            .SelectMany(path => ApiContractPolicyRules.HttpOperations(path.Value)
                .Select(operation => ($"{operation.Name.ToUpperInvariant()} {path.Name}", operation.Value)));

    private static string? Tier(JsonElement operation) =>
        operation.TryGetProperty(StabilityExtension, out JsonElement tier) && tier.ValueKind == JsonValueKind.String
            ? tier.GetString()
            : null;
}
