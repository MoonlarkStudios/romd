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
    // Legacy filters have condition-derived identities. Collections preserve these on
    // the first edit and retain the same keys as conditions change thereafter.
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public ImmutableList<string>? RuleKeys { get; init; }

    public const int Limit = 32;
    public static CatalogRuleSet Empty { get; } = new([], []);

    public bool IsValid() => Filters is { Count: <= Limit } && Skipped is not null &&
        (RuleKeys is null || RuleKeys.Count == Filters.Count && RuleKeys.All(key => key is { Length: 32 }) &&
            RuleKeys.Distinct(StringComparer.Ordinal).Count() == RuleKeys.Count) &&
        Filters.All(f => f is not null && f.PlatformId is not <= 0 &&
            (f.Genre is null || f.Genre.Length <= 200 && !string.IsNullOrWhiteSpace(f.Genre))) &&
        Filters.Distinct().Count() == Filters.Count && Skipped.All(id => id > 0);

    public bool Includes(TitleCandidates title) => Filters.Count > 0 &&
        !Skipped.Contains(title.TitleId) && Filters.Any(filter => filter.Matches(title));
}
