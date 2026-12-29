using System.Security.Cryptography;
using Microsoft.Extensions.DependencyInjection;
using Romd.Application.Common.Ids;
using Romd.Domain.Catalog;
using Romd.Domain.Catalog.Ratings;
using Romd.Domain.Hashing;
using Romd.Domain.ReferenceData;
using Romd.Hosting.IntegrationTests.Infrastructure;
using Romd.Persistence;
using Romd.Persistence.Entities;
using Romd.Persistence.Identity;
using Romd.PostgreSql.TestSupport;
using Romd.Storage;
using Shouldly;

namespace Romd.Hosting.IntegrationTests.Endpoints;

internal static class EssentialsCatalog
{
    // Tnn has internal ID nn. Title names, collection creation order and placement order differ.
    internal const string PrivateNote = "Private editorial note for T08";
    internal const string FamilyDescription = "Games for the whole family";
    internal static readonly IReadOnlyList<string> Selection = Enumerable.Range(1, 67).Select(IdCoder.Encode).ToArray();

    internal sealed record Shelf(int Id, string Name, bool Featured, IReadOnlyList<int> Titles)
    {
        public string PublicId => IdCoder.Encode(Id);
    }

    internal static readonly IReadOnlyList<Shelf> Shelves =
    [
        new(108, "First Picks", true, [.. Enumerable.Range(1, 10)]),
        new(107, "Family Night", true, [17, .. Enumerable.Range(8, 9)]),
        new(106, "C", false, [.. Enumerable.Range(16, 10)]),
        new(105, "D", true, [.. Enumerable.Range(24, 10)]),
        new(104, "E", false, [.. Enumerable.Range(32, 10)]),
        new(103, "F", true, [.. Enumerable.Range(40, 10)]),
        new(102, "G", false, [.. Enumerable.Range(48, 10)]),
        new(101, "H", true, [.. Enumerable.Range(58, 10)])
    ];

    internal static async Task<IReadOnlyDictionary<int, int>> SeedAsync(
        ConsumerDeliveryEndpointsTests.ConsumerDeliveryFixture fixture, Guid adminId)
    {
        await using var db = fixture.CreateSetupDbContext();
        await using var scope = fixture.Factory.Services.CreateAsyncScope();
        var storage = scope.ServiceProvider.GetRequiredService<IContentAddressableStore>();
        var now = fixture.TimeProvider.GetUtcNow();
        // Materialization records the authenticated requester on the durable job.
        var curator = RomdUser.Create("curator", "curator@localhost", fixture.TimeProvider);
        curator.Id = adminId;
        db.Users.Add(curator);
        foreach (var (id, key) in new[] { (1, "snes"), (2, "nes"), (3, "gb") })
        {
            db.Platforms.Add(new PlatformEntity
            {
                Id = id,
                Name = key,
                ShortName = key,
                CanonicalKey = key,
                BaseName = key,
                BaseCompactLabel = key,
                Ownership = ReferenceOwnership.Romd,
                BuiltInVersion = 1,
                CreatedAt = now,
                CreatedByUserId = adminId
            });
        }

        db.RatingBoards.Add(new RatingBoardEntity
        {
            Key = "Pegi",
            BaseName = "PEGI",
            Ownership = ReferenceOwnership.Romd,
            BuiltInVersion = 1
        });
        foreach (var age in new[] { 7, 12 })
        {
            db.Ratings.Add(new RatingEntity
            {
                Key = $"Pegi:PEGI {age}",
                BoardKey = "Pegi",
                Code = $"PEGI {age}",
                BaseName = $"PEGI {age}",
                MinimumAge = age,
                Ownership = ReferenceOwnership.Romd,
                BuiltInVersion = 1
            });
        }

        for (int id = 1; id <= 68; id++)
        {
            string name = $"Game {69 - id:D2}";
            int age = id == 68 ? 12 : 7;
            db.Titles.Add(new TitleEntity
            {
                Id = id,
                Name = name,
                NormalizedName = name.ToLowerInvariant(),
                PlatformId = id <= 34 ? 1 : 2,
                ConservativeMinimumAge = age,
                EnrichmentStatus = "Completed",
                CreatedAt = now,
                CreatedByUserId = adminId
            });
            db.TitleContentRatings.Add(new TitleContentRatingEntity
            {
                TitleId = id,
                Board = (int)RatingBoard.Pegi,
                Code = $"PEGI {age}",
                MinimumAge = age,
                Designation = (int)RatingDesignation.Rated,
                SourceId = "user",
                CreatedAt = now,
                CreatedByUserId = adminId
            });
            db.TrackedTitles.Add(new TrackedTitleEntity { TitleId = id, CreatedAt = now, UpdatedAt = now });
        }

        await AddSourcesAsync(db, storage, adminId, now);
        await AddArtworkAsync(db, storage, adminId, now);
        foreach (var shelf in Shelves.Reverse())
        {
            db.Collections.Add(new CollectionEntity
            {
                Id = shelf.Id,
                Name = shelf.Name,
                SortOrder = shelf.Id,
                Description = shelf == Shelves[1] ? FamilyDescription : null,
                CoverMediaId = shelf == Shelves[1] ? 17 : null,
                CreatedAt = now,
                CreatedByUserId = adminId,
                Items = shelf.Titles.Select((titleId, index) => new CollectionItemEntity
                {
                    TitleId = titleId,
                    SortOrder = index,
                    Note = titleId == 8 ? PrivateNote : null,
                    AddedAt = now,
                    CreatedAt = now,
                    CreatedByUserId = adminId
                }).ToList()
            });
        }

        await db.PublishOriginalRomsAsync();
        var releases = await TestHelpers.BuildCatalogAndMapReleasesAsync(db, 1, 2);
        releases[69].ShouldNotBe(releases[1]);
        releases[70].ShouldBe(releases[2]);
        return releases;
    }

    private static async Task AddSourcesAsync(RomdDbContext db, IContentAddressableStore storage,
        Guid adminId, DateTimeOffset now)
    {
        // T11 has its own DAT and two required files. A fourth DAT also asserts T02's release.
        foreach (var (id, platform, games, roms) in new[] { (1, 1, 34, 34), (2, 2, 34, 34), (3, 1, 1, 2), (4, 1, 1, 1) })
        {
            await StoreAsync(db, storage, 100 + id, adminId, now);
            db.DatFiles.Add(new DatFileEntity
            {
                Id = id,
                Name = $"DAT {id}",
                Type = "NoIntro",
                PlatformId = platform,
                Description = "Essentials",
                OriginalFilename = $"{id}.dat",
                FileId = 100 + id,
                GameCount = games,
                RomCount = roms,
                CreatedAt = now,
                CreatedByUserId = adminId,
                Source = new DatSourceEntity
                {
                    CatalogSource = new CatalogSourceEntity { Id = id, Kind = "Dat", Status = "Active" }
                }
            });
        }

        var files = new Dictionary<int, OriginalRomFixture>();
        for (int id = 1; id <= 70; id++)
        {
            var bytes = await StoreAsync(db, storage, id, adminId, now);
            var rom = new OriginalRomFixture
            {
                Id = id,
                FileId = id,
                OriginalFilename = $"{id}.bin",
                CreatedAt = now,
                CreatedByUserId = adminId,
                Sha1 = Sha1.FromSpan(SHA1.HashData(bytes)),
                Md5 = Md5.FromSpan(MD5.HashData(bytes)),
                Crc32 = Crc32.FromUInt32(System.IO.Hashing.Crc32.HashToUInt32(bytes)),
                ContentSize = bytes.Length
            };
            db.StageOriginalRom(rom);
            files.Add(id, rom);
        }

        for (int entry = 1; entry <= 70; entry++)
        {
            int title = entry switch { 69 => 1, 70 => 2, _ => entry };
            int dat = entry switch { 11 => 3, 70 => 4, _ => title <= 34 ? 1 : 2 };
            string name = $"T{title:D2}" + (entry == 69 ? " (Rev 1)" : "");
            db.SourceEntries.Add(new SourceEntryEntity
            {
                Id = entry,
                CatalogSourceId = dat,
                EntryKey = name,
                Name = name,
                PlatformId = title <= 34 ? 1 : 2,
                CreatedAt = now,
                CreatedByUserId = adminId
            });
            db.TitleSourceLinks.Add(new TitleSourceLinkEntity
            {
                SourceEntryId = entry,
                TitleId = title,
                CreatedAt = now,
                CreatedByUserId = adminId
            });
            int[] romIds = entry switch { 11 => [11, 70], 70 => [2], _ => [entry] };
            db.DatGames.Add(new DatGameEntity
            {
                Id = entry,
                SourceEntryId = entry,
                DatFileId = dat,
                Name = name,
                CreatedAt = now,
                CreatedByUserId = adminId,
                Roms = romIds.Select(id => new DatRomEntity
                {
                    RomFileId = id,
                    Name = files[id].OriginalFilename,
                    Size = files[id].ContentSize!.Value,
                    Crc = files[id].Crc32,
                    Md5 = files[id].Md5,
                    Sha1 = files[id].Sha1,
                    CreatedAt = now,
                    CreatedByUserId = adminId
                }).ToList()
            });
        }
    }

    private static async Task AddArtworkAsync(RomdDbContext db, IContentAddressableStore storage,
        Guid adminId, DateTimeOffset now)
    {
        await StoreAsync(db, storage, 200, adminId, now);
        db.TitleMedia.Add(new TitleMediaEntity
        {
            Id = 17,
            TitleId = 17,
            Type = "Cover",
            SourceId = "user",
            IsPrimary = true,
            FileId = 200,
            CreatedAt = now,
            CreatedByUserId = adminId
        });
        var roles = new[] { ArtworkRole.Poster, ArtworkRole.Hero, ArtworkRole.Backdrop, ArtworkRole.Logo };
        foreach (var (index, role) in roles.Index())
        {
            int id = index + 1;
            await StoreAsync(db, storage, 200 + id, adminId, now);
            db.ArtworkAssets.Add(new ArtworkAssetEntity
            {
                Id = id,
                TitleId = 17,
                Role = role,
                SourceId = "user",
                OriginalFileId = 200 + id,
                ContentVersion = "original",
                ContentType = "image/jpeg",
                Width = 600,
                Height = 900,
                IsEligible = true,
                CreatedAt = now,
                Variants = [new ArtworkVariantEntity
                {
                    Name = "card", FileId = 200 + id, ContentVersion = "v1", ContentType = "image/jpeg",
                    Width = 300, Height = 450
                }]
            });
        }
        db.ArtworkSelections.Add(new ArtworkSelectionEntity
        {
            TitleId = 17,
            Role = ArtworkRole.Poster,
            Mode = ArtworkSelectionMode.Pinned,
            PinnedAssetId = 1,
            Revision = 1,
            FocalX = 35,
            FocalY = 60
        });
    }

    private static async Task<byte[]> StoreAsync(RomdDbContext db, IContentAddressableStore storage,
        int id, Guid adminId, DateTimeOffset now)
    {
        byte[] bytes = [0x45, 0x53, (byte)id];
        using var stream = new MemoryStream(bytes);
        var stored = await storage.StoreAsync(stream);
        db.Files.Add(new FileEntityPersistence
        {
            Id = id,
            Sha256 = stored.Key.Hash,
            Size = stored.Size,
            SizeOnDisk = stored.Size,
            CreatedAt = now,
            CreatedByUserId = adminId
        });
        return bytes;
    }
}
