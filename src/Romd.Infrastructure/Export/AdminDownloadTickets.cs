using System.Security.Cryptography;
using ErrorOr;
using Microsoft.Extensions.Caching.Memory;
using Romd.Admin.Application.Export;

namespace Romd.Infrastructure.Export;

/// <summary>Download capabilities for this Admin host only. No bearer token enters a URL.
/// Tickets survive retries until expiry but intentionally do not survive a host restart.</summary>
public sealed class AdminDownloadTickets : IAdminDownloadTickets, IDisposable
{
    private const int DefaultCompletedCapacity = 4096;
    private readonly MemoryCache _cache = new(new MemoryCacheOptions { SizeLimit = 100_000 });
    private static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(2);
    private readonly TimeProvider _time;
    private readonly int _completedCapacity;
    private readonly Lock _completedLock = new();
    private readonly Dictionary<CompletedExportArtifact, CompletedTicket> _completedByArtifact = new();
    private readonly Dictionary<string, CompletedTicket> _completedByToken = new(StringComparer.Ordinal);
    private readonly PriorityQueue<CompletedTicket, DateTimeOffset> _completedExpirations = new();

    public AdminDownloadTickets(TimeProvider time) : this(time, DefaultCompletedCapacity) { }

    internal AdminDownloadTickets(TimeProvider time, int completedCapacity)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(completedCapacity);
        _time = time;
        _completedCapacity = completedCapacity;
    }

    public AdminDownloadTicket Issue(AdminDownloadPlan plan)
    {
        if (plan.CompletedExport is not null || plan.Entries.Count is 0 or > 10_000)
            throw new ArgumentException("Invalid download plan.", nameof(plan));
        var snapshot = plan with { Entries = Array.AsReadOnly(plan.Entries.ToArray()) };
        return Remember(snapshot, _time.GetUtcNow(), Lifetime, snapshot.Entries.Count);
    }

    public ErrorOr<AdminDownloadTicket> IssueCompletedExport(CompletedExportArtifact artifact)
    {
        if (!Path.IsPathFullyQualified(artifact.Path))
            throw new ArgumentException("A completed export requires an absolute path.", nameof(artifact));

        lock (_completedLock)
        {
            var now = _time.GetUtcNow();
            var expires = ExportArtifactRetention.ExpiresAt(artifact.CompletedAt);
            if (expires <= now)
                return ExportErrors.NotFound();

            while (_completedExpirations.TryPeek(out var expired, out var cutoff) && cutoff <= now)
            {
                _completedExpirations.Dequeue();
                _completedByArtifact.Remove(expired.Artifact);
                _completedByToken.Remove(expired.Token);
            }
            if (_completedByArtifact.TryGetValue(artifact, out var existing))
                return existing.Ticket;
            if (_completedByArtifact.Count >= _completedCapacity)
                return ExportErrors.TicketCapacity();

            string token = NewToken();
            var completed = new CompletedTicket(artifact, token, new(DownloadUrl(token), expires));
            _completedByArtifact.Add(artifact, completed);
            _completedByToken.Add(token, completed);
            _completedExpirations.Enqueue(completed, expires);
            return completed.Ticket;
        }
    }

    private AdminDownloadTicket Remember(AdminDownloadPlan plan, DateTimeOffset now, TimeSpan lifetime, int size)
    {
        var token = NewToken();
        var expires = now.Add(lifetime);
        _cache.Set(token, (plan, expires), new MemoryCacheEntryOptions
        {
            AbsoluteExpirationRelativeToNow = lifetime,
            Size = size
        });
        return new(DownloadUrl(token), expires);
    }

    public AdminDownloadPlan? Resolve(string token)
    {
        if (token.Length != 64)
            return null;
        var now = _time.GetUtcNow();
        if (_cache.TryGetValue<(AdminDownloadPlan Plan, DateTimeOffset Expires)>(token, out var ticket) && ticket.Expires > now)
            return ticket.Plan;

        lock (_completedLock)
        {
            return _completedByToken.TryGetValue(token, out var completed) && completed.Ticket.ExpiresAt > _time.GetUtcNow()
                ? completed.Plan
                : null;
        }
    }

    private static string NewToken() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
    private static string DownloadUrl(string token) => $"/api/download-tickets/{token}";

    private sealed record CompletedTicket(CompletedExportArtifact Artifact, string Token, AdminDownloadTicket Ticket)
    {
        public AdminDownloadPlan Plan { get; } = new("romd-export.zip", [], IsArchive: true, Artifact);
    }

    public void Dispose() => _cache.Dispose();
}
