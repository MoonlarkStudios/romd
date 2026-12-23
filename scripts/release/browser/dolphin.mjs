import pin from '../../../web/tools/emulatorjs/pin.json' with { type: 'json' };
import { requireDolphinReleasePin, requiredReleaseAssets } from '../../../web/tools/emulatorjs/release.mjs';
import { requiredDolphinAssets } from '../../../web/tools/emulatorjs/dolphin.mjs';

// Run in a fresh, top-level player document with the browser's actual TLS,
// proxy and CSP settings. No grant, game, account or GPU is needed.
export async function verifyDeliveredAssets({ origin, playingUrl, entrySha256, version, manifestSha256, required }) {
  if (location.origin !== origin || !crossOriginIsolated) throw new Error('Player isolation is unavailable');
  const digest = async bytes => {
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  };
  if (typeof entrySha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entrySha256))
    throw new Error('Missing player entry digest');
  const path = '/?v=' + entrySha256;
  if (playingUrl !== origin + path) throw new Error('The playing frame used a different player entry');
  const entry = await fetch(path, {
    credentials: 'omit', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  if (entry.status !== 200 || entry.headers.get('content-type')?.split(';')[0].trim() !== 'text/html'
      || !entry.headers.get('cache-control')?.split(',').some(token => token.trim().toLowerCase() === 'no-store')
      || await digest(await entry.arrayBuffer()) !== entrySha256)
    throw new Error('Player entry document is stale or cacheable');
  const read = async (name, expected) => {
    const response = await fetch('/dolphin/' + version + '/' + name, {
      credentials: 'omit', mode: 'same-origin', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status !== 200 || response.headers.get('cross-origin-resource-policy') !== 'same-origin')
      throw new Error('Dolphin asset is unavailable or lacks player isolation');
    const type = response.headers.get('content-type')?.split(';')[0].trim();
    if ((name.endsWith('.wasm') && type !== 'application/wasm')
        || (name.endsWith('.js') && !['application/javascript', 'text/javascript'].includes(type)))
      throw new Error('Incorrect Dolphin module MIME type');
    const bytes = await response.arrayBuffer();
    if (await digest(bytes) !== expected) throw new Error('Unexpected Dolphin asset digest');
    return bytes;
  };
  const bytes = await read('manifest.json', manifestSha256);
  const manifest = JSON.parse(new TextDecoder().decode(bytes));
  if (manifest.version !== version || !manifest.files || required.some(name => !Object.hasOwn(manifest.files, name)))
    throw new Error('Incomplete Dolphin package');
  // Paths come solely from the pinned, byte-verified manifest.
  const entries = Object.entries(manifest.files);
  for (let i = 0; i < entries.length; i += 8)
    await Promise.all(entries.slice(i, i + 8).map(([name, expected]) => read(name, expected)));
  return entries.length;
}

export async function verifyPlayerPackage(context, origin, parent, playingUrl) {
  requireDolphinReleasePin(pin);
  const page = await context.newPage();
  try {
    const url = origin + '/player-config.json';
    const response = await page.goto(url);
    if (response?.status() !== 200 || response.url() !== url || response.request().redirectedFrom()
        || !response.headers()['cache-control']?.split(',').some(token => token.trim().toLowerCase() === 'no-store'))
      throw new Error('Player configuration unavailable');
    const config = await response.json();
    if (config.dolphinRustEnabled !== true || config.discMedia !== true ||
        config.emulatorJs?.version !== pin.version || !config.allowedParents?.includes(parent) ||
        !Array.isArray(config.cores) || config.cores.length !== pin.cores.length ||
        pin.cores.some(core => !config.cores.includes(core)))
      throw new Error('Expected every default player core and the Rust compiler');
    return await page.evaluate(verifyDeliveredAssets, {
      origin, playingUrl, entrySha256: config.entrySha256,
      version: pin.dolphin.version, manifestSha256: pin.dolphin.manifestSha256,
      required: [...requiredDolphinAssets, ...requiredReleaseAssets],
    });
  } finally {
    await page.close();
  }
}
