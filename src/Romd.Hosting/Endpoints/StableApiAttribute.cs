namespace Romd.Host.Endpoints;

/// <summary>
///     Declares a consumer operation stable
///     (docs/decisions/consumer-api-stability.md, "Two Stability Tiers"). An operation without
///     it is experimental.
/// </summary>
[AttributeUsage(AttributeTargets.Method)]
public sealed class StableApiAttribute : Attribute;
