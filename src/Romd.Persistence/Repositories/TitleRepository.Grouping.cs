using Microsoft.EntityFrameworkCore;
using Romd.Persistence.Catalog;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed partial class TitleRepository
{
    private async Task<bool> ValidateDatGroupingAsync(int sourceTitleId, int targetTitleId, string evidence, CancellationToken cancellationToken)
    {
        var reader = new DatTitleGroupingReader(_context);
        var source = (await reader.ReadAsync(sourceTitleId, cancellationToken))?.Suggestion;
        if (source?.ParentTitleId == targetTitleId && source.Fingerprint == evidence)
            return true;

        var target = (await reader.ReadAsync(targetTitleId, cancellationToken))?.Suggestion;
        return target?.ParentTitleId == sourceTitleId && target.Fingerprint == evidence;
    }

    public async Task ReassignTitleReferencesAsync(int sourceTitleId, int targetTitleId, CancellationToken cancellationToken)
    {
        RequireTransaction();
        await CatalogTopologyFence.AcquireAsync(_context, cancellationToken);

        // Flatten earlier redirects so even long sequences of merges need one lookup.
        await _context.TitleMergeRedirects.Where(redirect => redirect.TargetTitleId == sourceTitleId)
            .ExecuteUpdateAsync(set => set.SetProperty(redirect => redirect.TargetTitleId, targetTitleId), cancellationToken);
        _context.TitleMergeRedirects.Add(new TitleMergeRedirectEntity
        {
            SourceTitleId = sourceTitleId,
            TargetTitleId = targetTitleId
        });

        // Transfer release ownership before deleting the source. The catalog rebuild keeps
        // these rows by fingerprint and refreshes their provenance and library projection.
        await _context.CatalogReleases.Where(release => release.CatalogTitleId == sourceTitleId)
            .ExecuteUpdateAsync(set => set.SetProperty(release => release.CatalogTitleId, targetTitleId), cancellationToken);
        await _context.PlaySessions.Where(session => session.TitleId == sourceTitleId)
            .ExecuteUpdateAsync(set => set.SetProperty(session => session.TitleId, targetTitleId), cancellationToken);

        await ReassignPlayLaterEntriesAsync(sourceTitleId, targetTitleId, cancellationToken);

        var sourceNames = _context.TitleLookupNames.Where(name => name.TitleId == sourceTitleId);
        var targetNames = _context.TitleLookupNames.Where(name => name.TitleId == targetTitleId);
        await sourceNames.Where(name => targetNames.Any(target => target.SearchDocument == name.SearchDocument))
            .ExecuteDeleteAsync(cancellationToken);
        await sourceNames.ExecuteUpdateAsync(set => set.SetProperty(name => name.TitleId, targetTitleId), cancellationToken);

        // For duplicate memberships, retain the surviving title's position and prefer its
        // note. Source-only memberships retain their identity, note and position.
        var sourceItems = _context.CollectionItems.Where(item => item.TitleId == sourceTitleId);
        var targetItems = _context.CollectionItems.Where(item => item.TitleId == targetTitleId);
        await targetItems.Where(item => item.Note == null &&
                sourceItems.Any(source => source.CollectionId == item.CollectionId && source.Note != null))
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.Note,
                item => sourceItems.Where(source => source.CollectionId == item.CollectionId)
                    .Select(source => source.Note).FirstOrDefault()), cancellationToken);
        // A duplicate handpick (including a note) survives a merge with an automatic title.
        await targetItems.Where(item => item.FollowsRule && sourceItems.Any(source =>
                source.CollectionId == item.CollectionId && (!source.FollowsRule || source.Note != null)))
            .ExecuteUpdateAsync(set => set.SetProperty(item => item.FollowsRule, false), cancellationToken);
        await sourceItems.Where(item => targetItems.Any(target => target.CollectionId == item.CollectionId))
            .ExecuteDeleteAsync(cancellationToken);
        await sourceItems.ExecuteUpdateAsync(set => set.SetProperty(item => item.TitleId, targetTitleId), cancellationToken);

        // Transfer a skip to the surviving catalog identity unless the editor kept it by hand.
        // Change only the exception array, retaining any concurrent rule and identity edits.
        await _context.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE romd."Collections" c
            SET "MembershipRevision" = gen_random_uuid(),
                "CatalogRulesJson" = jsonb_set(c."CatalogRulesJson"::jsonb, ARRAY['Skipped'], (
                    SELECT COALESCE(jsonb_agg(DISTINCT game ORDER BY game), '[]'::jsonb)
                    FROM (SELECT CASE WHEN value::integer = {sourceTitleId} THEN {targetTitleId} ELSE value::integer END AS game
                          FROM jsonb_array_elements_text(c."CatalogRulesJson"::jsonb->'Skipped')) merged
                    WHERE game <> {targetTitleId} OR NOT EXISTS (
                        SELECT FROM romd."CollectionItems" i WHERE i."CollectionId" = c."Id"
                        AND i."TitleId" = {targetTitleId} AND NOT i."FollowsRule")
                ))::text
            WHERE c."CatalogRulesJson" IS NOT NULL AND (
                (c."CatalogRulesJson"::jsonb->'Skipped') @> jsonb_build_array({sourceTitleId}::integer)
                OR ((c."CatalogRulesJson"::jsonb->'Skipped') @> jsonb_build_array({targetTitleId}::integer)
                    AND EXISTS (SELECT FROM romd."CollectionItems" i WHERE i."CollectionId" = c."Id"
                                AND i."TitleId" = {targetTitleId} AND NOT i."FollowsRule")))
            """, cancellationToken);
    }

    private async Task ReassignPlayLaterEntriesAsync(int sourceTitleId, int targetTitleId, CancellationToken ct)
    {
        // The exclusive topology lock keeps consumer writes out while duplicates are
        // collapsed. The merged title retains the latest original addition.
        var source = _context.PlayLaterEntries.Where(entry => entry.TitleId == sourceTitleId);
        var target = _context.PlayLaterEntries.Where(entry => entry.TitleId == targetTitleId);
        await target.Where(entry => source.Any(duplicate => duplicate.UserId == entry.UserId && duplicate.AddedAt > entry.AddedAt))
            .ExecuteUpdateAsync(update => update.SetProperty(entry => entry.AddedAt,
                entry => source.Where(duplicate => duplicate.UserId == entry.UserId).Select(duplicate => duplicate.AddedAt).First()), ct);
        await source.Where(entry => target.Any(duplicate => duplicate.UserId == entry.UserId)).ExecuteDeleteAsync(ct);
        await source.ExecuteUpdateAsync(update => update.SetProperty(entry => entry.TitleId, targetTitleId), ct);
    }
}
