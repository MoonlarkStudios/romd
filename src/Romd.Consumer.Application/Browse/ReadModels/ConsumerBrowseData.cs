using Romd.Application.Common.Systems;
using Romd.Application.Common.ReferenceCatalog;
using Romd.Domain.ReferenceData;
using Romd.Domain.Catalog;
using Romd.Domain.Hashing;

namespace Romd.Consumer.Application.Browse.ReadModels;

public sealed record ConsumerReleaseData
{
    public required int Id { get; init; }
    public required string Name { get; init; }
    public string? Revision { get; init; }
    public required IReadOnlyList<string> Regions { get; init; }
    public required IReadOnlyList<string> Languages { get; init; }
    public required long SizeBytes { get; init; }
    public required bool IsComplete { get; init; }
    public ConsumerReleaseRomData? OriginalRom { get; init; }
}

public sealed record ConsumerReleaseRomData(Sha1 Sha1, long SizeBytes, string FileExtension);

public sealed record ConsumerPlatformSummaryData
{
    public required string Key { get; init; }
    public required int Id { get; init; }
    public required string Name { get; init; }
    public required string ShortName { get; init; }
    public string? Manufacturer { get; init; }
    public int? ReleaseYear { get; init; }
    public required int TitleCount { get; init; }
    public int? CoverMediaId { get; init; }
    public ReferenceAssetData? ConsoleArtwork { get; init; }
    public ReferenceAssetData? Icon { get; init; }
}

public sealed record ConsumerPlatformDetailData
{
    public const int MaximumEraPeers = 3;

    public required string Key { get; init; }
    public required int Id { get; init; }
    public required string Name { get; init; }
    public required string ShortName { get; init; }
    public string? Manufacturer { get; init; }
    public required int TitleCount { get; init; }
    public required IReadOnlyList<ConsumerMediaData> Media { get; init; }
    public ReferenceAssetData? ConsoleArtwork { get; init; }
    public ReferenceAssetData? ControllerArtwork { get; init; }
    public ReferenceAssetData? Icon { get; init; }
    public string? Description { get; init; }
    public SystemHardware? Hardware { get; init; }
    public IReadOnlyList<ConsumerPlatformSummaryData> EraPeers { get; init; } = [];
}

public sealed record ConsumerTitleCardData
{
    public IReadOnlyList<ArtworkResolution> Artwork { get; init; } = [];
    public required int Id { get; init; }
    public required int PlatformId { get; init; }
    public required SystemSummaryData System { get; init; }
    public IReadOnlyList<ConsumerContentRatingData> ContentRatings { get; init; } = [];
    public required string Name { get; init; }
    public string? MatchedName { get; init; }
    public int? CoverMediaId { get; init; }
    public string? Genre { get; init; }
    public DateOnly? ReleaseDate { get; init; }
    public int? Players { get; init; }
    public string? EsrbRating { get; init; }
    public double? Rating { get; init; }
    public required int ReleaseCount { get; init; }
    public int? DefaultReleaseId { get; init; }
}

public sealed record ConsumerTitleDetailData
{
    public IReadOnlyList<ArtworkResolution> Artwork { get; init; } = [];
    public required int Id { get; init; }
    public required int PlatformId { get; init; }
    public required SystemSummaryData System { get; init; }
    public IReadOnlyList<ConsumerContentRatingData> ContentRatings { get; init; } = [];
    public required string Name { get; init; }
    public string? Description { get; init; }
    public string? Publisher { get; init; }
    public string? Developer { get; init; }
    public string? Genre { get; init; }
    public DateOnly? ReleaseDate { get; init; }
    public int? Players { get; init; }
    public double? Rating { get; init; }
    public required IReadOnlyList<ConsumerMediaData> Media { get; init; }
    public required IReadOnlyList<ConsumerReleaseData> Releases { get; init; }
    public string? MediaNextCursor { get; init; }
    public bool MediaHasNextPage { get; init; }
    public string? ReleasesNextCursor { get; init; }
    public bool ReleasesHasNextPage { get; init; }
    public int? DefaultReleaseId { get; init; }
}

public sealed record ConsumerMediaData
{
    public required int Id { get; init; }
    public required string Type { get; init; }
    public required bool IsPrimary { get; init; }
}

public sealed record ConsumerContentRatingData
{
    public required Romd.Domain.Catalog.Ratings.RatingBoard Board { get; init; }
    public required string Code { get; init; }
    public string? BoardName { get; init; }
    public string? Name { get; init; }
    public string? Description { get; init; }
    public Romd.Application.Common.ReferenceCatalog.ReferenceAssetData? Icon { get; init; }
}
