using System.Text.RegularExpressions;

namespace Romd.Domain.Catalog;

/// <summary>Conservative spelling equivalence; edition labels, numbers and + remain significant.</summary>
public static partial class ProviderIdentityNames
{
    public static string Normalize(string name)
    {
        var normalized = ArtworkIdentityMatcher.Normalize(name);
        // Keep the article when a DAT indexes it at the end of the main title, including before a subtitle.
        const string indexedArticle = ", THE";
        int titleEnd = normalized.EndsWith(indexedArticle, StringComparison.Ordinal)
            ? normalized.Length : Separators().Match(normalized).Index;
        if (normalized.AsSpan(0, titleEnd).EndsWith(indexedArticle, StringComparison.Ordinal))
            normalized = "THE " + normalized.Remove(titleEnd - indexedArticle.Length, indexedArticle.Length);
        normalized = Conjunction().Replace(normalized, "AND");
        return Whitespace().Replace(Separators().Replace(normalized, " "), " ").Trim();
    }

    [GeneratedRegex(@"(?<!\S)&(?!\S)", RegexOptions.CultureInvariant)]
    private static partial Regex Conjunction();

    // Separators between words are typographic. Embedded hyphens and all other
    // punctuation stay intact rather than broadening identity to fuzzy similarity.
    [GeneratedRegex(@"\s+[-–—]\s+|\s*:\s*", RegexOptions.CultureInvariant)]
    private static partial Regex Separators();

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant)]
    private static partial Regex Whitespace();
}
