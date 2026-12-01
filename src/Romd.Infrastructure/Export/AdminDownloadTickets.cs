using System.Security.Cryptography;
using Microsoft.Extensions.Caching.Memory;
using Romd.Admin.Application.Export;

namespace Romd.Infrastructure.Export;

/// <summary>Short-lived capabilities for this Admin host only. No bearer token enters a URL.
/// Tickets survive retries until expiry but intentionally do not survive a host restart.</summary>
public sealed class AdminDownloadTickets(TimeProvider time) : IAdminDownloadTickets, IDisposable
{
    private readonly MemoryCache _cache = new(new MemoryCacheOptions { SizeLimit = 100_000 });
    private static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(2);

    public AdminDownloadTicket Issue(AdminDownloadPlan plan)
    {
        if (plan.CompletedExport is not null || plan.Entries.Count is 0 or > 10_000)
            throw new ArgumentException("Invalid download plan.", nameof(plan));
        var snapshot = plan with { Entries = Array.AsReadOnly(plan.Entries.ToArray()) };
        return Remember(snapshot, time.GetUtcNow(), Lifetime, snapshot.Entries.Count);
    }

    public AdminDownloadTicket? TryIssueCompletedExport(CompletedExportArtifact artifact)
    {
        if (!Path.IsPathFullyQualified(artifact.Path))
            throw new ArgumentException("A completed export requires an absolute path.", nameof(artifact));

        var now = time.GetUtcNow();
        var remaining = artifact.CompletedAt + ExportArtifactRetention.MaximumAge - now;
        return remaining > TimeSpan.Zero
            ? Remember(new("romd-export.zip", [], IsArchive: true, artifact), now, remaining, size: 1)
            : null;
    }

    private AdminDownloadTicket Remember(AdminDownloadPlan plan, DateTimeOffset now, TimeSpan lifetime, int size)
    {
        var token = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        var expires = now.Add(lifetime);
        _cache.Set(token, (plan, expires), new MemoryCacheEntryOptions
        {
            AbsoluteExpirationRelativeToNow = lifetime,
            Size = size
        });
        return new($"/api/download-tickets/{token}", expires);
    }

    public AdminDownloadPlan? Resolve(string token) => token.Length == 64 &&
        _cache.TryGetValue<(AdminDownloadPlan Plan, DateTimeOffset Expires)>(token, out var ticket) &&
        ticket.Expires > time.GetUtcNow() ? ticket.Plan : null;

    public void Dispose() => _cache.Dispose();
}
