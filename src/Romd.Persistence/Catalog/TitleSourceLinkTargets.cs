using Microsoft.EntityFrameworkCore;
using Romd.Admin.Application.Common.Persistence;

namespace Romd.Persistence.Catalog;

public static class TitleSourceLinkTargets
{
    /// <summary>
    ///     Resolves existing name matches to surviving titles and pins them until the caller commits.
    /// </summary>
    public static async Task<IReadOnlyDictionary<int, int>> PinAsync(RomdDbContext context, int[] titleIds,
        CancellationToken ct)
    {
        if (context.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Title link targets require the caller's transaction.");

        var remaining = titleIds.ToDictionary(id => id, id => id);
        var resolved = new Dictionary<int, int>(remaining.Count);
        for (int attempt = 0; remaining.Count > 0 && attempt < 3; attempt++)
        {
            int[] candidates = remaining.Values.Distinct().ToArray();
            var locked = (await context.Database.SqlQuery<int>($"""
                    SELECT "Id" AS "Value" FROM romd."Titles"
                    WHERE "Id" = ANY({candidates})
                    ORDER BY "Id" FOR KEY SHARE
                    """).ToListAsync(ct)).ToHashSet();

            // Read redirects in a fresh Read Committed snapshot after taking the row locks.
            // An absorbed title may remain for tracking, and a merge can commit while we are
            // waiting to lock the row. The FK's key-share lock alone would allow the old link.
            var redirects = await context.TitleMergeRedirects
                .Where(redirect => candidates.Contains(redirect.SourceTitleId))
                .ToDictionaryAsync(redirect => redirect.SourceTitleId, redirect => redirect.TargetTitleId, ct);

            foreach (var (matchedId, candidate) in remaining.ToArray())
            {
                if (redirects.TryGetValue(candidate, out int survivor))
                {
                    remaining[matchedId] = survivor;
                }
                else if (locked.Contains(candidate))
                {
                    resolved.Add(matchedId, candidate);
                    remaining.Remove(matchedId);
                }
                else
                {
                    throw new PersistenceConflictException(new DbUpdateConcurrencyException(
                        "A matched title was removed before its source link could be written."));
                }
            }
        }

        if (remaining.Count > 0)
            throw new PersistenceConflictException(new DbUpdateConcurrencyException(
                "Matched titles kept merging before their source links could be written."));

        return resolved;
    }
}
