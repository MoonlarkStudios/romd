using System.Net;
using Polly.CircuitBreaker;

namespace Romd.Infrastructure.Providers.Igdb;

public sealed partial class IgdbMetadataProvider
{
    /// <summary>
    /// Replays one rejected authorization with current credentials. Each attempt owns a new
    /// request/body and uses the configured client, deadlines and provider rate admission.
    /// The caller owns the final response; a second 401 is never replayed here.
    /// </summary>
    private async Task<HttpResponseMessage> SendAuthorizedAsync(string endpoint, string query,
        HttpCompletionOption completion, CancellationToken ct)
    {
        var (response, token) = await SendAttemptAsync();
        if (response.StatusCode != HttpStatusCode.Unauthorized)
            return response;

        // A late rejection only invalidates the token attached to this request, never
        // a replacement that another scope has already refreshed.
        _accessTokens.Invalidate(token);
        response.Dispose();
        ct.ThrowIfCancellationRequested();

        // A long-running provider may have initialized before a curator rotated or
        // disabled its credentials. Recheck that source before issuing the one replay.
        if (_settingsService is not null)
        {
            var settings = await _settingsService.GetRuntimeAsync(ct);
            _options = new IgdbProviderOptions { ClientId = settings.ClientId, ClientSecret = settings.ClientSecret };
            _enabled = settings.Enabled && settings.HasCredentials;
        }
        if (!IsConfigured)
            throw new HttpRequestException("IGDB authentication is unavailable.", null, HttpStatusCode.Unauthorized);

        (response, token) = await SendAttemptAsync();
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            _accessTokens.Invalidate(token);
        return response;

        async Task<(HttpResponseMessage Response, IgdbAccessTokenCache.AccessToken Token)> SendAttemptAsync()
        {
            // A known provider wait takes precedence over fetching a token or consulting the HTTP circuit.
            _cooldown.ThrowIfWaiting(ct);
            try
            {
                var authorization = await GetAccessTokenAsync(ct);
                using var request = new HttpRequestMessage(HttpMethod.Post, $"{IgdbApiUrl}/{endpoint}")
                {
                    Content = new StringContent(query)
                };
                request.Headers.Add("Client-ID", authorization.ClientId);
                request.Headers.Add("Authorization", $"Bearer {authorization.Token.Token}");
                return (await _httpClient.SendAsync(request, completion, ct), authorization.Token);
            }
            catch (BrokenCircuitException)
            {
                _cooldown.ThrowIfWaiting(ct);
                throw;
            }
        }
    }
}
