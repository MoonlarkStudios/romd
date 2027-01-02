using System.Text.Json.Serialization;

namespace Romd.Contracts.Management.Bundles;

public sealed record BundleSummary(string Id, string Name, string Revision, int CollectionCount, int GameCount, int LibraryCount);

public sealed record BundleMember(string Id, string Name, string Behavior, int GameCount);

public sealed record BundleUsage(string Id, string Name);

public sealed record BundleDetail(string Id, string Name, string Revision, int GameCount,
    IReadOnlyList<BundleMember> Collections, IReadOnlyList<BundleUsage> Libraries);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record PreviewBundleRequest(string Name, IReadOnlyList<string> CollectionIds, string? BundleId = null);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record SaveBundleRequest(string Name, IReadOnlyList<string> CollectionIds, string ReviewKey);

/// <summary>Hidden and retained count distinct games in the changed collections only.</summary>
public sealed record BundleAudience(string Id, string Name, int DraftGains, int DraftLosses, int Hidden, int Retained,
    IReadOnlyList<BundleMember> DisplayOnly);

public sealed record BundlePreview(string ReviewKey, int GameCount, IReadOnlyList<BundleMember> Added,
    IReadOnlyList<BundleMember> Removed, IReadOnlyList<BundleAudience> Audiences);
