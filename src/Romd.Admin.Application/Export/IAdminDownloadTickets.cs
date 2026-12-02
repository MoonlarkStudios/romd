using ErrorOr;

namespace Romd.Admin.Application.Export;

public sealed record AdminDownloadPlan(string Filename, IReadOnlyList<ExportArchiveEntry> Entries, bool IsArchive,
    CompletedExportArtifact? CompletedExport = null);
public sealed record CompletedExportArtifact(string Path, DateTimeOffset CompletedAt);
public sealed record AdminDownloadTicket(string DownloadUrl, DateTimeOffset ExpiresAt);

public interface IAdminDownloadTickets
{
    AdminDownloadTicket Issue(AdminDownloadPlan plan);
    ErrorOr<AdminDownloadTicket> IssueCompletedExport(CompletedExportArtifact artifact);
    AdminDownloadPlan? Resolve(string token);
}
