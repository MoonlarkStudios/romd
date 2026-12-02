using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Romd.Domain.Catalog;
using Romd.Domain.Libraries;
using Romd.Persistence.Catalog;
using Romd.Persistence.Entities;

namespace Romd.Persistence.Repositories;

public sealed partial class LibraryRepository
{
    private async Task PublishDiscSetsAsync(int libraryId, MaterializedLibraryProjection projection, CancellationToken ct)
    {
        // Activation revision-locks the library. Snapshot its accepted grouping with the release projections.
        string config = await context.Libraries.Where(library => library.Id == libraryId)
            .Select(library => library.ConfigurationJson).SingleAsync(ct);
        var selected = LibraryEntity.DeserializeConfig(config).SelectedDiscSetIds;
        var desired = await BuildPublishedDiscSetsAsync(selected, projection.Releases, ct);
        int[] desiredIds = desired.Select(set => set.DiscSetId).ToArray();

        await context.Database.ExecuteSqlInterpolatedAsync($"""
            DELETE FROM romd."MaterializedLibraryDiscSets"
            WHERE "LibraryId" = {libraryId} AND NOT ("DiscSetId" = ANY ({desiredIds}))
            """, ct);
        if (desired.Count == 0)
            return;

        // Exclude unchanged rows before INSERT so they never take an ON CONFLICT tuple lock.
        await context.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO romd."MaterializedLibraryDiscSets" AS stored ("LibraryId", "DiscSetId", "PlatformId", "TitleId", "Revision", "DefinitionJson")
            SELECT {libraryId}, desired."DiscSetId", desired."PlatformId", desired."TitleId", desired."Revision", desired."DefinitionJson"
            FROM unnest({desiredIds}, {desired.Select(set => set.PlatformId).ToArray()},
                {desired.Select(set => set.TitleId).ToArray()}, {desired.Select(set => set.Revision).ToArray()},
                {desired.Select(set => set.DefinitionJson).ToArray()})
                AS desired("DiscSetId", "PlatformId", "TitleId", "Revision", "DefinitionJson")
            LEFT JOIN romd."MaterializedLibraryDiscSets" AS existing
                ON existing."LibraryId" = {libraryId} AND existing."DiscSetId" = desired."DiscSetId"
            WHERE (existing."PlatformId", existing."TitleId", existing."Revision", existing."DefinitionJson")
                IS DISTINCT FROM (desired."PlatformId", desired."TitleId", desired."Revision", desired."DefinitionJson")
            ON CONFLICT ("LibraryId", "DiscSetId") DO UPDATE
            SET "PlatformId" = excluded."PlatformId", "TitleId" = excluded."TitleId",
                "Revision" = excluded."Revision", "DefinitionJson" = excluded."DefinitionJson"
            WHERE (stored."PlatformId", stored."TitleId", stored."Revision", stored."DefinitionJson")
                IS DISTINCT FROM (excluded."PlatformId", excluded."TitleId", excluded."Revision", excluded."DefinitionJson")
            """, ct);
    }

    private async Task<IReadOnlyList<PublishedDiscSet>> BuildPublishedDiscSetsAsync(
        IReadOnlyList<int> selected, IReadOnlyList<MaterializedLibraryRelease> releases, CancellationToken ct)
    {
        if (selected.Count == 0)
            return [];

        var accepted = await context.DiscSets
            .Where(set => selected.Contains(set.Id) && set.Decision == "accepted" && set.CorrectionJson != null)
            .Select(set => new { set.Id, set.PlatformId, set.CatalogSourceId, set.Revision, set.CorrectionJson })
            .ToListAsync(ct);
        if (accepted.Count == 0)
            return [];

        var sets = accepted.Select(set => (Set: set, Definition: DiscSetService.Decode(set.CorrectionJson!))).ToArray();
        var claimsByPlatform = await new DiscSetService(context).ReadPublicationClaimsAsync(sets.SelectMany(item =>
            item.Definition.Members.Select(member => (item.Set.PlatformId, item.Set.CatalogSourceId, member.EntryKey))), ct);
        // Group selection cannot grant a policy override or borrow a member from a different title or platform.
        var exposed = releases.Where(release => release.IsEligible && release.IsExposed && !release.IsBlocked)
            .ToLookup(release => (release.CatalogReleaseId, release.TitleId, release.PlatformId));

        var desired = new List<PublishedDiscSet>(sets.Length);
        foreach (var (set, definition) in sets)
        {
            if (!claimsByPlatform.TryGetValue(set.PlatformId, out var claims))
                continue;
            var resolved = DiscSetDecisionPolicy.Resolve(definition, set.CatalogSourceId, claims);
            if (resolved.Any(member => member.Issue is not null) || definition.Members.Count is < 1 or > 99
                || definition.Members.Select(member => member.TitleId).Distinct().Count() != 1)
                continue;
            var members = definition.Members.Zip(resolved, (member, match) => new PublishedDiscSetMember(
                match.ReleaseId!.Value, member.Fingerprint, member.Ordinal, member.TitleId))
                .OrderBy(member => member.Ordinal).ToArray();
            if (members.Any(member => exposed[(member.ReleaseId, member.TitleId, set.PlatformId)].Count() != 1))
                continue;

            desired.Add(new(set.Id, set.PlatformId, members[0].TitleId, set.Revision,
                JsonSerializer.Serialize(new PublishedDiscSetDefinition(definition.Name, definition.ExpectedDiscCount, members))));
        }
        return desired;
    }

    private sealed record PublishedDiscSet(int DiscSetId, int PlatformId, int TitleId, Guid Revision, string DefinitionJson);
}
