using System.Collections.Immutable;

namespace Romd.Domain.Libraries;

// One filter is a conjunction. Filters form a union, with exceptions local to
// the destination's catalog rules. Manual picks and other inputs are independent.
public sealed record CatalogFilter(int? PlatformId, string? Genre, bool LocalFilesOnly)
{
    public bool Matches(TitleCandidates title) =>
        (PlatformId is null || PlatformId == title.PlatformId) &&
        (Genre is null || Genre == (title.CatalogGenre ?? title.Genre)) &&
        (!LocalFilesOnly || title.HasLocalPayload);
}

public sealed record CatalogRuleSet(ImmutableList<CatalogFilter> Filters, ImmutableSortedSet<int> Skipped)
{
    public const int Limit = 32;
    public static CatalogRuleSet Empty { get; } = new([], []);

    public bool IsValid() => Filters is { Count: <= Limit } && Skipped is not null &&
        Filters.All(f => f is not null && f.PlatformId is not <= 0 &&
            (f.Genre is null || f.Genre.Length <= 200 && !string.IsNullOrWhiteSpace(f.Genre))) &&
        Filters.Distinct().Count() == Filters.Count && Skipped.All(id => id > 0);

    public bool Includes(TitleCandidates title) => Filters.Count > 0 &&
        !Skipped.Contains(title.TitleId) && Filters.Any(filter => filter.Matches(title));
}
