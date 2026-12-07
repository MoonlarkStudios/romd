function trustedDownloadUrl(downloadUrl: string, base: string): URL {
  const url = new URL(downloadUrl, base);
  if (
    ![
      'http:',
      'https:',
    ].includes(url.protocol) ||
    url.origin !== new URL(base).origin ||
    url.username ||
    url.password
  ) {
    throw new Error('Download URL must use the configured server origin.');
  }
  return url;
}

/** Hands a fresh ticket to the browser, restricted to the explicitly selected server. */
export function startBrowserDownload(
  downloadUrl: string,
  filename?: string,
  base = window.location.href,
): void {
  const url = trustedDownloadUrl(downloadUrl, base);
  const link = document.createElement('a');
  link.href = url.href;
  link.download = filename ?? '';
  link.rel = 'noopener noreferrer';
  // Keep a failed/expired download from replacing the SPA. The browser handles
  // Content-Disposition attachments; error responses open in a separate tab.
  link.target = '_blank';
  link.referrerPolicy = 'no-referrer';
  document.body.append(link);
  link.click();
  link.remove();
}

/** Byte-fetching transport for playback/verification. Never sends application credentials. */
export function fetchDownloadContent(
  downloadUrl: string,
  signal?: AbortSignal,
  serverOrigin?: string,
): Promise<Response> {
  return fetch(serverOrigin ? trustedDownloadUrl(downloadUrl, serverOrigin).href : downloadUrl, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'omit',
    signal,
  });
}
