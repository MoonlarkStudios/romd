import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { loadDolphinPackage } from '../../web/tools/emulatorjs/dolphin.mjs';

const [pinPath, outputPath, dist, imagePinPath] = process.argv.slice(2);

if (!pinPath || !outputPath || !dist || !imagePinPath) {
  throw new Error('usage: write-defaults.mjs <pin.json> <output.env> <player-dist> <image-pin.json>');
}

const pin = JSON.parse(await readFile(pinPath, 'utf8'));

if (pin.schemaVersion !== 2) {
  throw new Error(`unsupported EmulatorJS pin schema: ${pin.schemaVersion}`);
}

if (typeof pin.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(pin.version) || /(?:latest|stable)/i.test(pin.version)) {
  throw new Error(`invalid pinned EmulatorJS version: ${pin.version}`);
}

if (
  !Array.isArray(pin.cores) ||
  pin.cores.length === 0 ||
  pin.cores.some((core) => typeof core !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(core)) ||
  new Set(pin.cores).size !== pin.cores.length
) {
  throw new Error('the EmulatorJS pin must contain a non-empty, unique core list');
}

// Inspect the exact files copied into nginx. The image pin drives both the
// entrypoint's allowed core set and the image's dependency inventory.
async function installedDolphin() {
  const root = (await readdir(dist, { withFileTypes: true })).find((entry) => entry.name === 'dolphin');
  if (!root) return undefined;
  if (!root.isDirectory() || !pin.cores.includes('dolphin')) {
    throw new Error('Unexpected Dolphin installation.');
  }
  const directory = join(dist, root.name);
  const versions = await readdir(directory, { withFileTypes: true });
  if (versions.length !== 1 || !versions[0].isDirectory() || versions[0].name !== pin.dolphin?.version) {
    throw new Error('Expected only the pinned Dolphin package.');
  }
  const version = versions[0].name;
  const packagePath = join(directory, version);
  const { assets, manifestSha256 } = loadDolphinPackage(packagePath, pin);
  // nginx serves every file in this directory, including unlisted leftovers.
  for (const entry of await readdir(packagePath, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    if (!entry.isFile() || (path !== join(packagePath, 'manifest.json') && !assets.has(relative(dist, path)))) {
      throw new Error('Unexpected asset in the Dolphin installation.');
    }
  }
  return { version, manifestSha256 };
}

const dolphin = await installedDolphin();
const cores = pin.cores.filter((core) => core !== 'dolphin' || dolphin !== undefined);
if (!cores.length) throw new Error('The player image has no installed cores.');

await writeFile(imagePinPath, JSON.stringify({ schemaVersion: pin.schemaVersion, version: pin.version, cores, dolphin }) + '\n');
await writeFile(
  outputPath,
  `ROMD_PLAYER_PIN_VERSION='${pin.version}'\nROMD_PLAYER_PIN_CORES='${cores.join(',')}'\n`,
  'utf8',
);
