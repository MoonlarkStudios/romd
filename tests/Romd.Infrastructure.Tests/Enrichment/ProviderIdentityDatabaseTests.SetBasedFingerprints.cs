using Microsoft.EntityFrameworkCore;
using Romd.Domain.Catalog;
using Romd.Domain.Source.Dat;
using Romd.Infrastructure.Tests.Enrichment.Helpers;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.MetadataProviders;
using Shouldly;
using Xunit;

namespace Romd.Infrastructure.Tests.Enrichment;

public sealed partial class ProviderIdentityDatabaseTests
{
    private const string VersionBeforeSetBasedFingerprints = "20261130120000_MediaFactRepresentationIndexes";
    private static readonly int[] VariantTitles = [1, 2, 3, 4];

    [Fact]
    public async Task Fingerprints_EvidenceAcrossTitles_EqualTheScalarFingerprintOfEachTitle()
    {
        await using var db = _database.CreateContext();
        await Seed(db);
        await SeedIdentityVariantsAsync(db);

        var original = await ReadAgreeingFingerprintsAsync(db);
        original.Distinct().Count().ShouldBe(VariantTitles.Length);

        // The competing hash match, the confirmed links and the local names each change one title's evidence.
        await db.CatalogSources.Where(source => source.Id == 2).ExecuteUpdateAsync(set => set.SetProperty(source => source.Status, "Paused"));
        await db.TitleExternalIds.Where(link => link.TitleId == 2).ExecuteUpdateAsync(set => set.SetProperty(link => link.IsConfirmed, false));
        await db.CatalogSources.Where(source => source.Id == 3).ExecuteUpdateAsync(set => set.SetProperty(source => source.Status, "Active"));
        var changed = await ReadAgreeingFingerprintsAsync(db);
        changed[0].ShouldNotBe(original[0]);
        changed[1].ShouldNotBe(original[1]);
        changed[2].ShouldBe(original[2]);
        changed[3].ShouldNotBe(original[3]);

        int[] repeatedAndUnknown = [2, 1, 2, 999];
        (await db.Database.SqlQuery<int>($"""
            SELECT f."TitleId" AS "Value" FROM romd.provider_identity_fingerprints({repeatedAndUnknown}, {ProviderIdentityPolicy.Version}) f
            ORDER BY f."TitleId"
            """).ToListAsync()).ShouldBe([1, 2]);
    }

    [Fact]
    public async Task Downgrade_SetBasedFingerprintMigration_KeepsRequirementFactsAndTrust()
    {
        await using (var db = _database.CreateContext())
        {
            await Seed(db);
            await SeedIdentityVariantsAsync(db);
            await AddAutomatic(db, "igdb", "42");
            var fingerprints = await ReadAgreeingFingerprintsAsync(db);
            db.TitleExternalIds.AddRange(new[] { 2, 3, 4 }.Select(title =>
                TitleExternalIdEntity.FromDomain(TitleExternalId.CreateNew(title, "igdb", "42", 1, createdAt: DateTimeOffset.UnixEpoch))));
            db.AddRange(
                MatchState(2, "stale", ProviderIdentityPolicy.Version),
                MatchState(3, fingerprints[2], ProviderIdentityPolicy.Version, suppressed: true),
                MatchState(4, fingerprints[3], ProviderIdentityPolicy.Version + "-previous"));
            await db.SaveChangesAsync();
        }
        var current = await ReadFactsAndTrustAsync();
        current.Facts.Single(row => row.Key == (1, 0, "igdb")).SatisfiedBy.ShouldBe("Trusted");
        current.Facts.Single(row => row.Key == (2, 0, "igdb")).Cause.ShouldBe("Discover");
        current.Facts.Single(row => row.Key == (3, 0, "igdb")).SatisfiedBy.ShouldBe("ProviderSuppressed");
        current.Facts.Single(row => row.Key == (4, 0, "igdb")).Cause.ShouldBe("Discover");
        current.Trusted.ShouldBe([true, false, false, false]);

        await EnrichmentFactsParity.MigrateAsync(_database, VersionBeforeSetBasedFingerprints);

        var previous = await ReadFactsAndTrustAsync();
        previous.Facts.ShouldBe(current.Facts);
        previous.Trusted.ShouldBe(current.Trusted);
        await using var downgraded = _database.CreateContext();
        (await downgraded.Database.SqlQuery<bool>($"""
            SELECT to_regprocedure('romd.provider_identity_fingerprints(integer[],text)') IS NULL AS "Value"
            """).SingleAsync()).ShouldBeTrue();
    }

    private async Task<(IReadOnlyList<EnrichmentFactsParity.FactRow> Facts, List<bool> Trusted)> ReadFactsAndTrustAsync()
    {
        await using var db = _database.CreateContext();
        await db.Database.OpenConnectionAsync();
        var facts = await EnrichmentFactsParity.ReadAsync(db.Database.GetDbConnection(), VariantTitles, media: true,
            EnrichmentFactsParity.ProviderSets[0], current: true);
        var trusted = await db.Titles.OrderBy(title => title.Id)
            .Select(title => ProviderIdentityDatabaseFunctions.IsTrusted(title.Id, "igdb", ProviderIdentityPolicy.Version)).ToListAsync();
        return (facts.OrderBy(row => row.Key).ToArray(), trusted);
    }

    /// <summary>The fingerprint of each variant title, after proving the set-based function returns the scalar one.</summary>
    private static async Task<List<string>> ReadAgreeingFingerprintsAsync(RomdDbContext db)
    {
        var scalar = await db.Titles.OrderBy(title => title.Id)
            .Select(title => ProviderIdentityDatabaseFunctions.Fingerprint(title.Id, ProviderIdentityPolicy.Version)).ToListAsync();
        var set = await db.Database.SqlQuery<string>($"""
            SELECT f."Fingerprint" AS "Value" FROM romd.provider_identity_fingerprints({VariantTitles}, {ProviderIdentityPolicy.Version}) f
            ORDER BY f."TitleId"
            """).ToListAsync();
        set.ShouldBe(scalar);
        return set;
    }

    private static TitleProviderMatchStateEntity MatchState(int titleId, string fingerprint, string matcherVersion, bool suppressed = false) => new()
    {
        TitleId = titleId,
        ProviderId = "igdb",
        AutomaticallyTrusted = true,
        SuppressAutomaticMatch = suppressed,
        InputFingerprint = fingerprint,
        MatcherVersion = matcherVersion,
        GameJson = """{"Id":"42","Name":"Game"}""",
        DecisionJson = """{"State":"AutoMatched","Candidates":[],"Dependencies":[]}"""
    };

    /// <summary>
    /// Title 1 gains a hash match that a second source also declares, and a superseded version. Title 2 has two
    /// releases, one undated, and confirmed links. Title 3 has no evidence. Title 4's only source is paused.
    /// </summary>
    private static async Task SeedIdentityVariantsAsync(RomdDbContext db)
    {
        await AddFamilyRom(db);
        db.DatSources.AddRange(
            new DatSourceEntity { Id = 2, CatalogSource = new CatalogSourceEntity { Id = 2, Kind = "Dat", Status = "Active" } },
            new DatSourceEntity { Id = 3, CatalogSource = new CatalogSourceEntity { Id = 3, Kind = "Dat", Status = "Paused" } });
        db.Titles.AddRange(
            new TitleEntity { Id = 2, PlatformId = 1, Name = "Other", NormalizedName = "other", EnrichmentStatus = "None" },
            new TitleEntity { Id = 3, PlatformId = 1, Name = "Bare", NormalizedName = "bare", EnrichmentStatus = "None" },
            new TitleEntity { Id = 4, PlatformId = 1, Name = "Paused", NormalizedName = "paused", EnrichmentStatus = "None" });
        db.SourceEntries.AddRange(
            new SourceEntryEntity { Id = 3, CatalogSourceId = 2, EntryKey = "game", Name = "Game", PlatformId = 1 },
            new SourceEntryEntity { Id = 20, CatalogSourceId = 1, EntryKey = "other-usa", Name = "Other (USA)", PlatformId = 1 },
            new SourceEntryEntity { Id = 21, CatalogSourceId = 1, EntryKey = "other-europe", Name = "Other (Europe)", PlatformId = 1 },
            new SourceEntryEntity { Id = 40, CatalogSourceId = 3, EntryKey = "paused", Name = "Paused", PlatformId = 1 });
        db.DatGames.AddRange(
            new DatGameEntity { Id = 20, DatFileId = 1, SourceEntryId = 20, Name = "Other (USA)" },
            new DatGameEntity { Id = 21, DatFileId = 1, SourceEntryId = 21, Name = "Other (Europe)", Year = "1991" });
        db.TitleSourceLinks.AddRange(
            new TitleSourceLinkEntity { SourceEntryId = 20, TitleId = 2 },
            new TitleSourceLinkEntity { SourceEntryId = 21, TitleId = 2 },
            new TitleSourceLinkEntity { SourceEntryId = 40, TitleId = 4 });
        db.TitleExternalIds.AddRange(new[] { "b", "a" }.Select(provider =>
            TitleExternalIdEntity.FromDomain(TitleExternalId.CreateNew(2, provider, provider, 1, createdAt: DateTimeOffset.UnixEpoch))));
        await db.SaveChangesAsync();
        await db.TitleExternalIds.ExecuteUpdateAsync(set => set.SetProperty(link => link.IsConfirmed, true));
        await AddDatVersion(db, 2, DatFileLifecycle.Active, 1990, datSourceId: 2, sourceEntryId: 3);
        await AddDatVersion(db, 4, DatFileLifecycle.Active, 1993, datSourceId: 3, sourceEntryId: 40);
        await AddDatVersion(db, 5, DatFileLifecycle.Superseded, 1985);
        db.DatRoms.AddRange(MatchedRom(1), MatchedRom(102));
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
    }
}
