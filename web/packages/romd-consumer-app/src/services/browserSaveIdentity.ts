/** Stable local save identity. Account names, tokens and credentials never enter the player. */
export async function createBrowserSaveId(
  serverInstanceId: string,
  userId: string,
  contentSha256: string,
): Promise<string> {
  if (!serverInstanceId.trim() || !userId.trim() || !/^[a-f0-9]{64}$/.test(contentSha256)) {
    throw new Error('A signed-in account and verified game are required for browser saves.');
  }
  return digestIdentity([
    'romd.browser-saves.v2',
    serverInstanceId,
    userId,
    contentSha256,
  ]);
}

/** A BIOS preference belongs to a system across games, scoped to the same account and installation. */
export async function createBrowserBiosPreferenceKey(
  serverInstanceId: string,
  userId: string,
  systemKey: string,
): Promise<string> {
  const scope = await digestIdentity([
    'romd.browser-bios.v1',
    serverInstanceId,
    userId,
    systemKey,
  ]);
  return `romd.player.bios.${scope}`;
}

// CUE text alone can be identical across games (for example, "Track 01.bin").
export function discContentIdentity(system: string, layout: string, trackHashes: string[]) {
  return digestIdentity([
    'romd.browser-disc.v1',
    system,
    layout,
    ...trackHashes,
  ]);
}

async function digestIdentity(parts: string[]): Promise<string> {
  const input = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
