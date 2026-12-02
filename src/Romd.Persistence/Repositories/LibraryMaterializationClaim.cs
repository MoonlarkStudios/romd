using System.Diagnostics;
using ErrorOr;
using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Libraries;

namespace Romd.Persistence.Repositories;

internal static class LibraryMaterializationClaim
{
    private static readonly TimeSpan RetryDelay = TimeSpan.FromMilliseconds(25);
    private static readonly TimeSpan WaitLimit = TimeSpan.FromSeconds(10);

    internal static async Task<ErrorOr<Guid>> GetRevisionAsync(RomdDbContext context, int libraryId, CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is not null)
            throw new InvalidOperationException("Library materialization claims must precede the caller's transaction.");

        long started = Stopwatch.GetTimestamp();
        while (true)
        {
            var claim = await context.Database.SqlQuery<ClaimAttempt>($"""
                SELECT "Revision", "Busy" FROM romd.claim_library_materialization_revision({libraryId})
                """).SingleAsync(ct);
            if (!claim.Busy)
                return claim.Revision is { } revision ? revision : LibraryErrors.NotFound();
            if (Stopwatch.GetElapsedTime(started) >= WaitLimit)
                return LibraryErrors.MaterializationInputsChanging();

            await Task.Delay(RetryDelay, ct);
        }
    }

    private sealed record ClaimAttempt(Guid? Revision, bool Busy);
}
