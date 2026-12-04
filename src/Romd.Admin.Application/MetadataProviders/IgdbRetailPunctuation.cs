using System.Text.RegularExpressions;
using Romd.Domain.Catalog;

namespace Romd.Admin.Application.MetadataProviders;

internal static partial class IgdbRetailPunctuation
{
    internal static IReadOnlyList<string> Queries(string name)
    {
        if (name.Length is 0 or > 200 || name.Any(char.IsControl))
            return [];
        var acronym = ExpandedInitialism().Match(name);
        if (acronym.Success)
        {
            var head = acronym.Groups["head"].Value;
            var subtitle = acronym.Groups["subtitle"].Value;
            var initials = string.Concat(subtitle.Split(' ').Select(word => char.ToUpperInvariant(word[0])));
            if (head != initials)
                return [];
            var dotted = string.Join(".", head.ToCharArray()) + ".";
            var separator = acronym.Groups["separator"].Value;
            var dash = separator == ": " ? " - " : separator;
            return [head + dash + subtitle, head + ": " + subtitle, dotted + dash + subtitle, dotted + ": " + subtitle];
        }

        return ElisionQueries(name);
    }

    internal static IReadOnlyList<string> ElisionQueries(string name)
    {
        if (name.Length is 0 or > 200 || name.Any(char.IsControl))
            return [];
        var joins = ElidedConjunction().Matches(name);
        if (joins.Count != 1)
            return [];
        var join = joins[0];
        var before = name[..join.Index];
        var after = name[(join.Index + join.Length)..];
        return new[] { "'n", " 'n", "’n", " ’n" }.Select(joiner => before + joiner + after).ToArray();
    }

    internal static bool OnDifferentSystem(ProviderGame game, IReadOnlySet<string> localSystems)
    {
        // Missing system evidence cannot disqualify a rival. Conflicting platform and release rows cannot either.
        return game.Platforms is { Count: > 0 } platforms &&
            !platforms.Any(p => localSystems.Contains(ArtworkIdentityMatcher.Normalize(p))) &&
            !(game.Releases ?? []).Any(r => r.Platform is not null && localSystems.Contains(ArtworkIdentityMatcher.Normalize(r.Platform)));
    }

    [GeneratedRegex(@"\A(?<head>[A-Z]{3,8})(?<separator> [-–—] |: )(?<subtitle>[A-Za-z]+(?: [A-Za-z]+){2,7})\z", RegexOptions.CultureInvariant)]
    private static partial Regex ExpandedInitialism();

    [GeneratedRegex(@"(?<=\p{L}) ?['’][nN](?= \p{L})", RegexOptions.CultureInvariant)]
    private static partial Regex ElidedConjunction();
}
