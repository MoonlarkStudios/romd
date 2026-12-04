using ErrorOr;
using System.Text.Json;
using Romd.Admin.Application.MetadataProviders;

namespace Romd.Infrastructure.Providers.Igdb;

public sealed partial class IgdbMetadataProvider : IProviderIdentityAdapter
{
    string IProviderIdentityAdapter.Id => ProviderId;
    string IProviderIdentityAdapter.Name => DisplayName;
    IReadOnlyList<string> IProviderIdentityAdapter.Capabilities => ["metadata", "artwork", "search", "resolve"];

    async Task<ProviderAvailability> IProviderIdentityAdapter.GetAvailabilityAsync(CancellationToken ct)
    {
        if (_settingsService is not null)
        {
            var settings = await _settingsService.GetAsync(ct);
            return new(settings.Enabled, settings.IsConfigured);
        }
        return new(true, IsConfigured);
    }

    Task<ErrorOr<ProviderGameSearchResult>> IProviderIdentityAdapter.SearchAsync(string query, CancellationToken ct) =>
        SearchIdentityAsync(query, exactTitle: false, ct);

    Task<ErrorOr<ProviderGameSearchResult>> IProviderIdentityAdapter.SearchExactTitleAsync(string title, CancellationToken ct) =>
        SearchIdentityAsync(title, exactTitle: true, ct);

    private Task<ErrorOr<ProviderGameSearchResult>> SearchIdentityAsync(string query, bool exactTitle, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(query) || query.Length > 200 || query.Any(char.IsControl))
            return Task.FromResult<ErrorOr<ProviderGameSearchResult>>(ProviderMatchErrors.InvalidQuery);
        var escaped = EscapeQuery(query.Trim());
        // Relevance search may omit a known alternative name. Use the provider's
        // structured names when checking whether an alias belongs to another game.
        var titleQuery = exactTitle
            ? $"where name ~ \"{escaped}\" | alternative_names.name ~ \"{escaped}\";"
            : $"search \"{escaped}\";";
        return ReadIdentitySearchAsync(titleQuery, 100, 5, ct);
    }

    Task<ErrorOr<ProviderGameSearchResult>> IProviderIdentityAdapter.SearchBundleMembersAsync(string bundleId, CancellationToken ct)
    {
        if (!long.TryParse(bundleId, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture,
            out var id) || id <= 0)
            return Task.FromResult<ErrorOr<ProviderGameSearchResult>>(ProviderMatchErrors.InvalidInput);
        // Three rows already disprove a two-game pack.
        return ReadIdentitySearchAsync($"where bundles = ({id});", 3, 1, ct);
    }

    private async Task<ErrorOr<ProviderGameSearchResult>> ReadIdentitySearchAsync(string query, int pageSize, int maxPages, CancellationToken ct)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(10));
        try
        {
            await InitializeAsync(deadline.Token);
            if (!IsConfigured)
                return ProviderMatchErrors.NotConfigured;
            var games = new Dictionary<string, ProviderGame>(StringComparer.Ordinal);
            var complete = true;
            for (var page = 0; page < maxPages; page++)
            {
                var result = await QueryIdentityAsync($"{query} offset {page * pageSize};", pageSize, deadline.Token);
                if (result.IsError)
                    return result.Errors;
                foreach (var game in result.Value)
                    // Live relevance may move a game between responses. A repeated identity cannot prove exhaustion.
                    complete &= games.TryAdd(game.Id, game);
                if (result.Value.Count < pageSize)
                    return new ProviderGameSearchResult(games.Values.ToArray(), complete
                        ? ProviderGameSearchCompleteness.Complete : ProviderGameSearchCompleteness.ProviderLimited, maxPages * pageSize);
            }
            return new ProviderGameSearchResult(games.Values.ToArray(), ProviderGameSearchCompleteness.BudgetLimited, maxPages * pageSize);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (OperationCanceledException) { return ProviderMatchErrors.Unavailable; }
        catch (Exception e) when (e is HttpRequestException or IOException) { return ProviderMatchErrors.Unavailable; }
        catch (Exception e) when (e is JsonException or InvalidOperationException or ArgumentOutOfRangeException)
        { return ProviderMatchErrors.InvalidResponse; }
    }

    async Task<ErrorOr<ProviderGame>> IProviderIdentityAdapter.ResolveAsync(string idOrUrl, CancellationToken ct)
    {
        var key = ProviderIdentityInput.Parse(idOrUrl, "igdb.com", "/games/", allowSlug: true);
        if (key is null)
            return ProviderMatchErrors.InvalidInput;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(10));
        try
        {
            await InitializeAsync(deadline.Token);
            if (!IsConfigured)
                return ProviderMatchErrors.NotConfigured;
            var numeric = key.All(char.IsAsciiDigit);
            var query = numeric ? $"where id = {key};" : $"where slug = \"{key}\";";
            var result = await QueryIdentityAsync(query, 2, deadline.Token, includeReleaseDays: true);
            if (result.IsError)
                return result.Errors;
            if (result.Value.Count == 0)
                return ProviderMatchErrors.NotFound;
            if (result.Value.Count != 1 || (numeric ? result.Value[0].Id != key :
                !result.Value[0].Url.EndsWith("/" + key, StringComparison.Ordinal)))
                return ProviderMatchErrors.InvalidResponse;
            return result.Value[0];
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (OperationCanceledException) { return ProviderMatchErrors.Unavailable; }
        catch (Exception e) when (e is HttpRequestException or IOException) { return ProviderMatchErrors.Unavailable; }
        catch (Exception e) when (e is JsonException or InvalidOperationException or ArgumentOutOfRangeException)
        { return ProviderMatchErrors.InvalidResponse; }
    }

    private async Task<ErrorOr<IReadOnlyList<ProviderGame>>> QueryIdentityAsync(string query, int limit, CancellationToken ct,
        bool includeReleaseDays = false)
    {
        await _rateLimiter.AcquireAsync(ProviderId, ct);
        var dateFields = includeReleaseDays ? ",release_dates.date,release_dates.date_format.format" : "";
        var response = await ReadArtworkResponseAsync(query +
            $" fields id,name,slug,cover.image_id,first_release_date,game_type.type,parent_game,game_status.status,platforms.id,platforms.name,alternative_names.name,release_dates.y,release_dates.platform.id,release_dates.platform.name{dateFields}; limit {limit};", ct);
        if (response.IsError)
            return response.Errors.Select(error => error.Code switch
            {
                "Artwork.ProviderInvalidResponse" => ProviderMatchErrors.InvalidResponse,
                "Artwork.ProviderUnavailable" => ProviderMatchErrors.Unavailable,
                _ => error
            }).ToList();
        using var document = response.Value;
        var rows = document.RootElement;
        if (rows.ValueKind != JsonValueKind.Array || rows.GetArrayLength() > limit)
            return ProviderMatchErrors.InvalidResponse;
        var platformMap = await GetPlatformMapAsync(ct);
        var games = new List<ProviderGame>();
        foreach (var row in rows.EnumerateArray())
        {
            if (IdentityPreview(row, platformMap) is not { } game)
                return ProviderMatchErrors.InvalidResponse;
            games.Add(game);
        }
        if (games.Select(game => game.Id).Distinct(StringComparer.Ordinal).Count() != games.Count)
            return ProviderMatchErrors.InvalidResponse;
        return ErrorOrFactory.From<IReadOnlyList<ProviderGame>>(games);
    }

    private static ProviderGame? IdentityPreview(JsonElement game, IReadOnlyDictionary<string, int> platformMap)
    {
        if (game.ValueKind != JsonValueKind.Object || !game.TryGetProperty("id", out var id) || !id.TryGetInt64(out var number) || number <= 0 ||
            !game.TryGetProperty("name", out var name) || name.GetString() is not { Length: > 0 and <= 500 } title ||
            !game.TryGetProperty("slug", out var slug) || slug.GetString() is not { } path ||
            string.IsNullOrWhiteSpace(title) || title.Any(char.IsControl) ||
            !ProviderIdentityInput.IsGameSlug(path))
            return null;
        string? thumbnail = null;
        if (game.TryGetProperty("cover", out var cover) && cover.ValueKind != JsonValueKind.Null)
        {
            if (!cover.TryGetProperty("image_id", out var image) || image.GetString() is not { Length: > 0 and <= 100 } imageId ||
                !imageId.All(c => char.IsAsciiLetterOrDigit(c) || c == '_'))
                return null;
            thumbnail = $"https://images.igdb.com/igdb/image/upload/t_cover_small/{imageId}.jpg";
        }
        int? year = null;
        if (game.TryGetProperty("first_release_date", out var date) && date.ValueKind != JsonValueKind.Null)
        {
            if (!date.TryGetInt64(out var unix))
                return null;
            year = DateTimeOffset.FromUnixTimeSeconds(unix).Year;
        }
        var platforms = Names(game, "platforms").ToList();
        if (game.TryGetProperty("platforms", out var platformRows) && platformRows.ValueKind == JsonValueKind.Array)
            foreach (var platform in platformRows.EnumerateArray())
                platforms.AddRange(MappedPlatformKeys(platform, platformMap));
        var aliases = Names(game, "alternative_names");
        var releases = new List<ProviderRelease>();
        if (game.TryGetProperty("release_dates", out var releaseRows) && releaseRows.ValueKind != JsonValueKind.Null)
        {
            if (releaseRows.ValueKind != JsonValueKind.Array)
                return null;
            foreach (var release in releaseRows.EnumerateArray())
            {
                if (release.ValueKind != JsonValueKind.Object)
                    return null;
                int? releaseYear = null;
                if (release.TryGetProperty("y", out var y) && y.ValueKind != JsonValueKind.Null)
                {
                    if (!y.TryGetInt32(out var knownYear) || knownYear is < 1 or > 9999)
                        return null;
                    releaseYear = knownYear;
                }
                string? platform = null;
                if (release.TryGetProperty("platform", out var p) && p.ValueKind != JsonValueKind.Null)
                    platform = Name(p);
                // Keep provider display evidence and add mapped local names for platform-scoped years.
                var day = ExactReleaseDay(release, releaseYear);
                releases.Add(new(releaseYear, platform) { ReleaseDay = day });
                if (release.TryGetProperty("platform", out var releasePlatform) && releasePlatform.ValueKind != JsonValueKind.Null)
                    foreach (var key in MappedPlatformKeys(releasePlatform, platformMap))
                        releases.Add(new(releaseYear, key) { ReleaseDay = day });
            }
        }
        return new(number.ToString(System.Globalization.CultureInfo.InvariantCulture), title,
            $"https://www.igdb.com/games/{path}", thumbnail, year, platforms.Distinct(StringComparer.OrdinalIgnoreCase).ToArray(), aliases, releases.Distinct().ToArray())
        {
            GameType = game.TryGetProperty("game_type", out var type) && type.ValueKind == JsonValueKind.Object &&
                type.TryGetProperty("type", out var label) && label.ValueKind == JsonValueKind.String ? label.GetString() : null,
            GameStatus = game.TryGetProperty("game_status", out var status) && status.ValueKind == JsonValueKind.Object &&
                status.TryGetProperty("status", out var statusName) && statusName.ValueKind == JsonValueKind.String ? statusName.GetString() : null,
            ParentGameId = game.TryGetProperty("parent_game", out var parent) && parent.ValueKind == JsonValueKind.Number &&
                parent.TryGetInt64(out var parentId) && parentId > 0 ? parentId.ToString(System.Globalization.CultureInfo.InvariantCulture) : null
        };
    }

    private static DateOnly? ExactReleaseDay(JsonElement release, int? year)
    {
        if (!release.TryGetProperty("date_format", out var format) || format.ValueKind != JsonValueKind.Object ||
            !format.TryGetProperty("format", out var precision) || precision.ValueKind != JsonValueKind.String || !precision.ValueEquals("YYYYMMDD") ||
            !release.TryGetProperty("date", out var date) || date.ValueKind != JsonValueKind.Number || !date.TryGetInt64(out var unix))
            return null;
        var day = DateOnly.FromDateTime(DateTimeOffset.FromUnixTimeSeconds(unix).UtcDateTime);
        return day.Year == year ? day : null;
    }

    // Provider display labels can differ from the local name (e.g. Mega Drive/Genesis).
    // Only explicit numeric mappings corroborate identity; never split or fuzzy-match names.
    private static IEnumerable<string> MappedPlatformKeys(JsonElement platform, IReadOnlyDictionary<string, int> platformMap)
    {
        if (!platform.TryGetProperty("id", out var id))
            return [];
        if (!id.TryGetInt32(out var value) || value <= 0)
            throw new JsonException("Invalid provider platform ID.");
        return platformMap.Where(mapping => mapping.Value == value).Select(mapping => mapping.Key);
    }

    private static string[] Names(JsonElement game, string property)
    {
        if (!game.TryGetProperty(property, out var values) || values.ValueKind == JsonValueKind.Null)
            return [];
        if (values.ValueKind != JsonValueKind.Array)
            throw new JsonException("Invalid provider identity names.");
        return values.EnumerateArray().Select(Name).ToArray();
    }

    private static string Name(JsonElement value)
    {
        if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty("name", out var name) ||
            name.GetString() is not { Length: > 0 and <= 500 } raw)
            throw new JsonException("Invalid provider identity name.");
        // Expanded records can contain layout whitespace at the edges of a display name.
        var text = raw.Trim(' ', '\t', '\r', '\n');
        if (string.IsNullOrWhiteSpace(text) || text.Any(char.IsControl))
            throw new JsonException("Invalid provider identity name.");
        return text;
    }
}
